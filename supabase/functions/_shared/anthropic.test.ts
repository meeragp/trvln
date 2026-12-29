import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { HAIKU_REQUEST, responseText, scaleTokens, SONNET_DEFAULT, sonnetModel, sonnetProfile } from "./anthropic.ts";

Deno.test("responseText reads text blocks wherever they are, skipping thinking blocks", () => {
  assertEquals(responseText({ content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: '{"a":1}' }] }), '{"a":1}');
  assertEquals(responseText({ content: [{ type: "text", text: "one " }, { type: "text", text: "two" }] }), "one two");
  // Test fixtures elsewhere leave out `type`; a block carrying text still counts.
  assertEquals(responseText({ content: [{ text: "x" }] }), "x");
});

Deno.test("responseText is empty for a refusal or a response without content", () => {
  assertEquals(responseText({ stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] }), "");
  assertEquals(responseText({}), "");
  assertEquals(responseText(null), "");
});

Deno.test("Haiku requests send no sampling parameters and keep thinking off", () => {
  const body = { ...HAIKU_REQUEST, max_tokens: 10, messages: [] } as Record<string, unknown>;
  assertEquals(body.model, "claude-haiku-5-5");
  assertEquals(body.thinking, { type: "disabled" });
  assertEquals("temperature" in body || "top_p" in body || "top_k" in body, false);
});

Deno.test("Sonnet model comes from SONNET_MODEL, defaulting to Sonnet 5.5", () => {
  assertEquals(SONNET_DEFAULT, "claude-sonnet-5-5");
  assertEquals(sonnetModel(() => undefined), "claude-sonnet-5-5");
  assertEquals(sonnetModel(() => "  "), "claude-sonnet-5-5");
  assertEquals(sonnetModel(() => " claude-sonnet-4-6 "), "claude-sonnet-4-6");
});

Deno.test("Sonnet 4.6 sends exactly what it sent before: forced tool, no thinking, no extra fields", () => {
  const p = sonnetProfile("claude-sonnet-4-6");
  assertEquals(p.canForceTool, true);
  assertEquals(p.thinksOnEdit, false);
  assertEquals(p.writeFields, {});
  assertEquals(p.judgeFields, {});
  assertEquals(p.editFields, {});
  assertEquals(p.headers, {});
  assertEquals(scaleTokens(p, 9000), 9000);
});

Deno.test("Sonnet 5.5 never forces a tool or sends disabled thinking or sampling parameters", () => {
  const p = sonnetProfile("claude-sonnet-5-5");
  assertEquals(p.canForceTool, false);
  assertEquals(p.writeFields.thinking, { type: "between_tools" });
  // between_tools is a 400 above effort high.
  assertEquals((p.writeFields.output_config as { effort: string }).effort, "high");
  assertEquals(p.editFields.thinking, { type: "adaptive" });
  assertEquals(p.judgeFields.thinking, { type: "adaptive" });
  assertEquals(p.quickJudgeFields.thinking, { type: "adaptive" });
  for (const f of [p.writeFields, p.judgeFields, p.quickJudgeFields, p.editFields]) {
    for (const k of ["temperature", "top_p", "top_k"]) assertEquals(k in f, false);
  }
  assertEquals(p.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assertEquals(scaleTokens(p, 9000), 11700);
  assertEquals(scaleTokens(p, 2000 * 3 + 1500), 9750);
});

Deno.test("Sonnet 5 may force a tool and turns thinking off with disabled", () => {
  const p = sonnetProfile("claude-sonnet-5");
  assertEquals(p.canForceTool, true);
  assertEquals(p.writeFields.thinking, { type: "disabled" });
  assertEquals("fallbacks" in p.writeFields, false);
});
