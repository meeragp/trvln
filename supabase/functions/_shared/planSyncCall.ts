// The model call behind planSync.ts, shared by the sync-itinerary function (a
// stop swapped in the app) and trip-feedback (a revision being published).
import { HAIKU_REQUEST, responseText } from "./anthropic.ts";
import type { CostTracker } from "./costs.ts";
import { type PlanPatch, planSyncPrompt, type PlanSyncRequest, readPlanPatch } from "./planSync.ts";
import { TRAVELER_VOICE_RULE } from "./planningTalk.ts";

/** The text corrections for a changed plan, or null on any failure: the plan is right without them. */
export async function askPlanPatch(request: PlanSyncRequest, costs: CostTracker): Promise<PlanPatch | null> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return null;
  const { system, user } = planSyncPrompt(request, TRAVELER_VOICE_RULE);
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify({ ...HAIKU_REQUEST, system, messages: [{ role: "user", content: user }], max_tokens: 2000 }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      console.error(`[plan_sync] ${response.status}: ${(await response.text()).slice(0, 300)}`);
      return null;
    }
    const data = await response.json();
    costs.addAnthropic("plan_sync", data.model ?? HAIKU_REQUEST.model, data.usage);
    const patch = readPlanPatch(responseText(data), request);
    if (!patch) console.warn("[plan_sync] unreadable answer; text left as it was");
    return patch;
  } catch (e) {
    console.error("[plan_sync] failed:", e instanceof Error ? e.message : e);
    return null;
  }
}
