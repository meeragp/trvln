import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { supabaseFeedbackStore } from "../_shared/feedbackStore.ts";
import { handleOrganizerFeedback, type Summarize } from "../_shared/organizerFeedback.ts";
import { SUMMARY_TOOL } from "../_shared/feedbackSummary.ts";
import { REVISION_TOOL } from "../_shared/revision.ts";
import type { LookupPlace, OpeningPeriod } from "../_shared/revisionChecks.ts";
import { scaleTokens, sonnetModel, sonnetProfile } from "../_shared/anthropic.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";

// The organizer's view of a shared theme's feedback, the AI summary of it,
// and "Revise with feedback" (propose, decide, publish). Owner only. All logic, and the ownership check, is in
// _shared/organizerFeedback.ts; this file is the request shape and the model
// call.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

const SONNET = sonnetProfile(sonnetModel());

async function resolveUserId(req: Request): Promise<string | null> {
  const auth = req.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ")) return null;
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(auth.slice(7));
    if (error) return null;
    return data.user?.id ?? null;
  } catch {
    return null;
  }
}

const Target = {
  tripId: z.string().uuid(),
  variantId: z.string().min(1).max(100),
  version: z.number().int().min(1).max(10_000).optional(),
};
const RequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("get"), ...Target }),
  z.object({ action: z.literal("summary"), ...Target }),
  z.object({ action: z.literal("revise"), tripId: Target.tripId, variantId: Target.variantId }),
  z.object({
    action: z.literal("decide"), tripId: Target.tripId, variantId: Target.variantId,
    proposalId: z.string().min(1).max(100),
    changeId: z.string().max(10).optional(),
    all: z.boolean().optional(),
    decision: z.enum(["accepted", "rejected"]).nullable(),
  }),
  z.object({ action: z.literal("publish"), tripId: Target.tripId, variantId: Target.variantId, proposalId: z.string().min(1).max(100) }),
]);

// Structured output through a tool call, as generate-itinerary does: forced
// where the model allows it, otherwise named in the prompt and checked here.
function toolCall(
  tool: { name: string },
  opts: { phase: string; maxTokens: number; timeoutMs: number },
): Summarize {
  return async ({ system, user }) => {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY not set");
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
        ...SONNET.headers,
      },
      body: JSON.stringify({
        model: SONNET.model,
        system,
        messages: [{ role: "user", content: user }],
        tools: [tool],
        tool_choice: SONNET.canForceTool ? { type: "tool", name: tool.name } : { type: "auto" },
        max_tokens: scaleTokens(SONNET, opts.maxTokens),
        ...SONNET.writeFields,
      }),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!response.ok) throw new Error(`Anthropic ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const data = await response.json();
    const model = data.model ?? SONNET.model;
    const costs = new CostTracker();
    costs.addAnthropic(opts.phase, model, data.usage);
    void persistCost(costs, { function_name: "trip-feedback" });
    if (data.stop_reason === "refusal") {
      console.warn(`[trip-feedback] ${opts.phase} declined (category: ${data.stop_details?.category ?? "none"})`);
      return { raw: null, model };
    }
    const call = (Array.isArray(data.content) ? data.content : [])
      .find((b: { type?: string; name?: string }) => b?.type === "tool_use" && b?.name === tool.name);
    return { raw: call?.input ?? null, model };
  };
}

const summarize = toolCall(SUMMARY_TOOL, { phase: "feedback_summary", maxTokens: 2000, timeoutMs: 60_000 });
// Two tries must fit inside the function's wall clock.
const revise = toolCall(REVISION_TOOL, { phase: "feedback_revision", maxTokens: 6000, timeoutMs: 65_000 });

// Where a new or moved stop is, and when it's open: one Places text search
// per stop, counted on the request's cost tracker.
const placesLookup = (costs: CostTracker): LookupPlace => async (query) => {
  const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
  if (!apiKey) return null;
  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.id,places.location,places.regularOpeningHours.periods",
      },
      body: JSON.stringify({ textQuery: query, pageSize: 1 }),
      signal: AbortSignal.timeout(5_000),
    });
    costs.addGooglePlaces("revision_places", 1);
    if (!response.ok) {
      console.error(`[trip-feedback] places ${response.status} for "${query}"`);
      return null;
    }
    const data = await response.json();
    const place = Array.isArray(data.places) ? data.places[0] : null;
    if (!place) return null;
    const lat = place.location?.latitude;
    const lng = place.location?.longitude;
    const periods = place.regularOpeningHours?.periods;
    return {
      location: typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null,
      ...(typeof place.id === "string" ? { placeId: place.id } : {}),
      hours: Array.isArray(periods) && periods.length ? periods as OpeningPeriod[] : null,
    };
  } catch (e) {
    console.error(`[trip-feedback] places lookup failed for "${query}":`, e instanceof Error ? e.message : e);
    return null;
  }
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  try {
    const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return json(400, { error: "invalid_input" });
    const userId = await resolveUserId(req);
    const places = new CostTracker();
    const result = await handleOrganizerFeedback(
      { store: supabaseFeedbackStore(supabaseAdmin), summarize, revise, lookupPlace: placesLookup(places) },
      userId,
      parsed.data,
    );
    if (parsed.data.action === "revise") void persistCost(places, { function_name: "trip-feedback" });
    return json(result.status, result.body);
  } catch (e) {
    console.error("[trip-feedback] failed:", e instanceof Error ? e.message : e);
    return json(500, { error: "server_error" });
  }
});
