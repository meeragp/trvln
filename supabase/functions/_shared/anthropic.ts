// Shared settings for Claude Haiku calls, and reading the text out of a
// Messages API response.
//
// Self-contained on purpose (no remote imports): staySafety.ts imports it and
// its tests run anywhere.

export const HAIKU_MODEL = "claude-haiku-5-5";

// Claude Haiku 5.5 thinks before answering unless told not to (Haiku 4.5 did
// not). Every Haiku call here is a short, latency-bound helper pass, sized
// for an answer without reasoning: the stay safety check has a 15s timeout,
// the critique and destination passes sit inside generation's time budget.
// So thinking stays off, as it was on Haiku 4.5, and effort is set
// explicitly rather than left to the model's default. `temperature` is not
// sent: Haiku 5.5 rejects any value but the default with a 400.
export const HAIKU_REQUEST = {
  model: HAIKU_MODEL,
  thinking: { type: "disabled" },
  output_config: { effort: "medium" },
} as const;

type ContentBlock = { type?: string; text?: unknown };

/** The response's text, joined from its text blocks. Reads blocks by what
 *  they carry, not by position: a response can start with a thinking block,
 *  and a refused request has no text at all. Returns "" when there is none,
 *  which every caller already treats as an unreadable answer. */
export function responseText(data: unknown): string {
  const d = data as { content?: unknown; stop_reason?: string; stop_details?: { category?: string } } | null;
  if (d?.stop_reason === "refusal") {
    console.warn(`[anthropic] request declined (category: ${d.stop_details?.category ?? "none"})`);
  }
  if (!Array.isArray(d?.content)) return "";
  return (d!.content as ContentBlock[])
    .filter((b) => typeof b?.text === "string")
    .map((b) => b.text as string)
    .join("");
}
