// Calling Gemini with a model fallback, and telling apart why a call failed.

export type GeminiFailureKind =
  | "quota"        // daily/plan quota used up or not available (e.g. no billing): won't clear in a minute
  | "rate_limit"   // per-minute limit: clears on its own shortly
  | "unavailable"  // Google-side overload or outage (5xx)
  | "other";       // bad request, auth, etc.: retrying another model won't help

export interface GeminiFailure {
  kind: GeminiFailureKind;
  status: number;
  model: string;
  message: string; // Google's own message, for logs
}

// Google's 429 body names the quota that was hit. Per-minute quotas clear on
// their own; per-day ones, "limit: 0" and free-tier ones mean the plan itself
// is the problem (as when billing isn't set up).
export function classifyGeminiError(status: number, body: string, model: string): GeminiFailure {
  let message = body.slice(0, 500);
  try {
    const parsed = JSON.parse(body);
    const err = (Array.isArray(parsed) ? parsed[0] : parsed)?.error;
    if (typeof err?.message === "string") message = err.message;
  } catch { /* not JSON: keep the raw text */ }

  let kind: GeminiFailureKind = "other";
  if (status === 429) {
    kind = /PerDay|free_tier|billing|limit: 0\b/i.test(body) ? "quota" : "rate_limit";
  } else if (status >= 500) {
    kind = "unavailable";
  }
  return { kind, status, model, message };
}

// Worth trying the next model: its quota and capacity are separate.
const FALLBACK_KINDS: GeminiFailureKind[] = ["quota", "rate_limit", "unavailable"];

export type GeminiResult =
  | { ok: true; model: string; data: any; failures: GeminiFailure[] }
  | { ok: false; failures: GeminiFailure[] };

/** Try each model in order, moving on when one is out of quota, rate
 *  limited or down. `call` sends the request for one model. */
export async function callGeminiWithFallback(
  models: string[],
  call: (model: string) => Promise<Response>,
): Promise<GeminiResult> {
  const failures: GeminiFailure[] = [];
  for (const model of models) {
    let response: Response;
    try {
      response = await call(model);
    } catch (e) {
      failures.push({ kind: "unavailable", status: 0, model, message: String(e) });
      continue;
    }
    if (response.ok) return { ok: true, model, data: await response.json(), failures };

    const failure = classifyGeminiError(response.status, await response.text(), model);
    failures.push(failure);
    if (!FALLBACK_KINDS.includes(failure.kind)) break;
  }
  return { ok: false, failures };
}

const CHAT_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

// Google's current models (checked 2026-12-10 against its model guide).
// Gemini 2.5 Flash and Pro were shut down on 2026-12-01: requests naming them
// are silently rerouted (Flash to 3.5 Flash-Lite, Pro to 3.8 Flash) and billed
// at the new model's rates, so the ids are named here explicitly instead.
/** Google's default general-purpose model: reads images and reasons well. */
export const GEMINI_GENERAL = "gemini-4-hydrogen";
/** Google's fastest, cheapest model, for short extraction and lookups. */
export const GEMINI_FAST = "gemini-3.5-flash-lite";

/** How much the model thinks first, as the OpenAI-compatible endpoint's
 *  `reasoning_effort`. Thinking can't be turned off on Gemini 3 or 4 models.
 *  "minimal" is the least either model allows: Flash-Lite's `minimal`
 *  (its default) and Hydrogen's `low` (Hydrogen's default is `high`). */
export type GeminiEffort = "minimal" | "low" | "medium" | "high";

/** One chat call to Gemini's OpenAI-compatible endpoint.
 *
 *  `effort` sets how much the model thinks before answering; left out, each
 *  model uses its own default. Should the API ever refuse the setting, the
 *  call is simply made again without it, so a tuned call is never a failed
 *  one. */
export async function fetchGeminiChat(
  apiKey: string,
  model: string,
  body: Record<string, unknown>,
  options: { effort?: GeminiEffort } = {},
): Promise<Response> {
  const send = (extra: Record<string, unknown>) =>
    fetch(CHAT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, ...body, ...extra }),
    });
  if (options.effort) {
    const response = await send({ reasoning_effort: options.effort });
    if (response.status !== 400) return response;
    console.warn(`${model} refused reasoning_effort "${options.effort}" (${(await response.text()).slice(0, 200)}); asking again with its default`);
  }
  return send({});
}
