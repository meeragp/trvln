import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { HAIKU_REQUEST, responseText } from "./anthropic.ts";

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
