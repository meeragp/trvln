import { deepStrictEqual as assertEquals, strictEqual, rejects } from "node:assert/strict";
import { readAnthropicStream } from "./anthropicStream.ts";

// Split across chunk boundaries on purpose, including mid-line.
const streamOf = (text: string, chunk = 37) => {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunk) controller.enqueue(bytes.slice(i, i + chunk));
      controller.close();
    },
  });
};
const sse = (events: unknown[]) =>
  events.map(e => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

Deno.test("readAnthropicStream rebuilds a tool call, usage and stop reason", async () => {
  let clock = 1000;
  const out = await readAnthropicStream(streamOf(sse([
    { type: "message_start", message: { usage: { input_tokens: 12, cache_read_input_tokens: 30000, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", name: "emit_trip_plan", input: {} } },
    { type: "ping" },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"dayPlan":[{"day' } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 'Number":1}],"stays":[]}' } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2100 } },
    { type: "message_stop" },
  ])), () => clock++);
  assertEquals(out.content, [{ type: "tool_use", name: "emit_trip_plan", input: { dayPlan: [{ dayNumber: 1 }], stays: [] } }]);
  strictEqual(out.stop_reason, "tool_use");
  assertEquals(out.usage, { input_tokens: 12, cache_read_input_tokens: 30000, output_tokens: 2100 });
  strictEqual(out.firstTokenAt, 1000);
});

Deno.test("readAnthropicStream hands back a truncated tool call as text to repair", async () => {
  const out = await readAnthropicStream(streamOf(sse([
    { type: "message_start", message: { usage: {} } },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", name: "emit_trip_plan", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"dayPlan":[{"dayNumber":1' } },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 9000 } },
  ])));
  assertEquals(out.content, [{ type: "text", text: '{"dayPlan":[{"dayNumber":1' }]);
  strictEqual(out.stop_reason, "max_tokens");
});

Deno.test("readAnthropicStream throws on a mid-stream error event", async () => {
  await rejects(readAnthropicStream(streamOf(sse([
    { type: "message_start", message: { usage: {} } },
    { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
  ]))), /overloaded/);
});

Deno.test("readAnthropicStream reports the answering model and a refusal's category", async () => {
  const out = await readAnthropicStream(streamOf(sse([
    { type: "message_start", message: { model: "claude-sonnet-5", usage: { input_tokens: 5 } } },
    { type: "message_delta", delta: { stop_reason: "refusal", stop_details: { category: "cyber" } }, usage: { output_tokens: 0 } },
    { type: "message_stop" },
  ])));
  strictEqual(out.model, "claude-sonnet-5");
  strictEqual(out.stop_reason, "refusal");
  assertEquals(out.stop_details, { category: "cyber" });
  assertEquals(out.content, []);
});
