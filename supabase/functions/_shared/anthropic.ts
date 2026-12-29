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

// ── Sonnet: itinerary generation and edits ──────────────────────────────────
// The model is a setting, not a constant, so production can move between
// Sonnet versions (or back) with `supabase secrets set SONNET_MODEL=...` and no
// redeploy. The versions differ in more than the name, so each one carries its
// own request settings below; an unrecognised id is treated as Sonnet 5.5.

export const SONNET_DEFAULT = "claude-sonnet-5-5";

export function sonnetModel(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): string {
  return env("SONNET_MODEL")?.trim() || SONNET_DEFAULT;
}

export type SonnetProfile = {
  model: string;
  /** Whether tool_choice may name the tool. Sonnet 5.5 rejects that with a
   *  400, so there the prompt names the tool and the caller checks it. */
  canForceTool: boolean;
  /** Whether the model thinks on the edit pass, so the prompt need not ask
   *  it to plan in writing. */
  thinksOnEdit: boolean;
  /** Extra body fields for the generation calls (thinking off) and for the
   *  edit pass. */
  writeFields: Record<string, unknown>;
  /** For the one generation call that weighs a decision (the route pass):
   *  the model thinks privately first, where it can. Asking for that thinking
   *  in the answer instead gets the request declined. */
  judgeFields: Record<string, unknown>;
  /** The same call when little time is left: a shorter look, back in seconds. */
  quickJudgeFields: Record<string, unknown>;
  editFields: Record<string, unknown>;
  headers: Record<string, string>;
  /** Sonnet 5 and later count ~30% more tokens for the same text: every
   *  max_tokens sized on Sonnet 4.6 is multiplied by this. */
  tokenScale: number;
};

export function sonnetProfile(model: string): SonnetProfile {
  if (model.startsWith("claude-sonnet-4")) {
    // Exactly what production sent before the move: no thinking, forced tool.
    return {
      model, canForceTool: true, thinksOnEdit: false,
      writeFields: {}, judgeFields: {}, quickJudgeFields: {}, editFields: {}, headers: {}, tokenScale: 1,
    };
  }
  if (model === "claude-sonnet-5" || /^claude-sonnet-5-\d{8}/.test(model)) {
    return {
      model, canForceTool: true, thinksOnEdit: true,
      writeFields: { thinking: { type: "disabled" }, output_config: { effort: "high" } },
      // A forced tool call has no thinking, so nothing is gained by asking.
      judgeFields: { thinking: { type: "disabled" }, output_config: { effort: "high" } },
      quickJudgeFields: { thinking: { type: "disabled" }, output_config: { effort: "low" } },
      editFields: { thinking: { type: "adaptive" }, output_config: { effort: "low" } },
      headers: {}, tokenScale: 1.3,
    };
  }
  // Sonnet 5.5 (and anything newer). Thinking is on unless turned off, and
  // `disabled` is a 400: `between_tools` is its "off" for a single-call
  // request, accepted at effort high or below and with no other thinking
  // field. That matches Sonnet 4.6, which ran these calls without thinking,
  // and keeps the plan and day calls inside generation's 150s budget.
  // The edit pass instead thinks (adaptive, effort low): it replaces the
  // written <edit_planning> section, and asking a 5.5 model to write its
  // reasoning out invites a `reasoning_extraction` decline.
  // `fallbacks: "default"` has Anthropic retry a `cyber` or `frontier_llm`
  // decline on Sonnet 5 inside the same request (a fallback runs with thinking
  // disabled); other declines come back as stop_reason "refusal".
  return {
    model, canForceTool: false, thinksOnEdit: true,
    writeFields: { thinking: { type: "between_tools" }, output_config: { effort: "high" }, fallbacks: "default" },
    // Medium: at high, route checks took 7 to 43s. At medium most take 2 to
    // 8s, and the hardest routes 20 to 34s, which is where the better orders
    // come from, so effort is not lowered to save time. The quick one (2 to
    // 10s) is what the route pass falls back on.
    judgeFields: { thinking: { type: "adaptive" }, output_config: { effort: "medium" }, fallbacks: "default" },
    quickJudgeFields: { thinking: { type: "adaptive" }, output_config: { effort: "low" }, fallbacks: "default" },
    editFields: { thinking: { type: "adaptive" }, output_config: { effort: "low" }, fallbacks: "default" },
    headers: { "anthropic-beta": "server-side-fallback-2026-07-01" },
    tokenScale: 1.3,
  };
}

/** max_tokens sized for Sonnet 4.6, scaled for the model's tokenizer. */
export function scaleTokens(profile: SonnetProfile, tokens: number): number {
  return Math.ceil(tokens * profile.tokenScale);
}
