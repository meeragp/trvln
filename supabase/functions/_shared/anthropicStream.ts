// Reads a streamed Anthropic Messages response (stream: true) back into the
// same shape a non-streamed call returns, and records when the first token
// arrived. Used where the split between waiting and writing matters: the time
// before the first token is the model reading its input (plus any queueing),
// the time after it is the model writing.

export type StreamedMessage = {
  content: { type: string; name?: string; input?: unknown; text?: string }[];
  stop_reason: string | null;
  /** Why a declined request was declined, when stop_reason is "refusal". */
  stop_details?: { category?: string } | null;
  /** The model that answered (a server-side fallback can differ from the one asked for). */
  model?: string;
  usage: Record<string, number>;
  /** Epoch ms when the first content delta arrived; null if none did. */
  firstTokenAt: number | null;
};

type Block = { type: string; name?: string; input?: unknown; text?: string; json: string };

export async function readAnthropicStream(
  body: ReadableStream<Uint8Array>,
  now: () => number = Date.now,
): Promise<StreamedMessage> {
  const blocks: Block[] = [];
  const usage: Record<string, number> = {};
  let stopReason: string | null = null;
  let stopDetails: { category?: string } | null = null;
  let model: string | undefined;
  let firstTokenAt: number | null = null;

  const handle = (data: string) => {
    let event: Record<string, any>;
    try { event = JSON.parse(data); } catch { return; }
    switch (event.type) {
      case "message_start":
        model = event.message?.model ?? model;
        Object.assign(usage, event.message?.usage ?? {});
        break;
      case "content_block_start":
        blocks[event.index] = { ...(event.content_block ?? { type: "text" }), json: "" };
        break;
      case "content_block_delta": {
        firstTokenAt ??= now();
        const block = blocks[event.index];
        if (!block) break;
        if (event.delta?.type === "input_json_delta") block.json += event.delta.partial_json ?? "";
        else if (event.delta?.type === "text_delta") block.text = (block.text ?? "") + (event.delta.text ?? "");
        break;
      }
      case "message_delta":
        stopReason = event.delta?.stop_reason ?? stopReason;
        stopDetails = event.delta?.stop_details ?? stopDetails;
        Object.assign(usage, event.usage ?? {});
        break;
      case "error":
        // Mid-stream failures (overloaded, etc.) arrive as an event, not a status.
        throw new Error(`stream error: ${JSON.stringify(event.error ?? event).slice(0, 300)}`);
    }
  };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, cut).trimEnd();
      buffer = buffer.slice(cut + 1);
      if (line.startsWith("data:")) handle(line.slice(5).trim());
    }
  }
  if (buffer.trim().startsWith("data:")) handle(buffer.trim().slice(5).trim());

  const content = blocks.filter(Boolean).map(({ json, ...block }) => {
    if (block.type !== "tool_use") return block;
    // A tool call cut off by max_tokens leaves unparseable JSON; hand back the
    // raw text so the caller can repair it as it would a text answer.
    try {
      return { ...block, input: json ? JSON.parse(json) : (block.input ?? {}) };
    } catch {
      return { type: "text", text: json };
    }
  });
  return { content, stop_reason: stopReason, stop_details: stopDetails, model, usage, firstTokenAt };
}
