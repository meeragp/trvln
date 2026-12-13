import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { supabaseFeedbackStore } from "../_shared/feedbackStore.ts";
import { handleOrganizerFeedback, type Summarize } from "../_shared/organizerFeedback.ts";
import { SUMMARY_TOOL, SUMMARY_TOOL_NAME } from "../_shared/feedbackSummary.ts";
import { scaleTokens, sonnetModel, sonnetProfile } from "../_shared/anthropic.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";

// The organizer's view of a shared theme's feedback, and the AI summary of
// it. Owner only. All logic, and the ownership check, is in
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
]);

// Structured output through a tool call, as generate-itinerary does: forced
// where the model allows it, otherwise named in the prompt and checked here.
const summarize: Summarize = async ({ system, user }) => {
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
      tools: [SUMMARY_TOOL],
      tool_choice: SONNET.canForceTool ? { type: "tool", name: SUMMARY_TOOL_NAME } : { type: "auto" },
      max_tokens: scaleTokens(SONNET, 2000),
      ...SONNET.writeFields,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Anthropic ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const data = await response.json();
  const model = data.model ?? SONNET.model;
  const costs = new CostTracker();
  costs.addAnthropic("feedback_summary", model, data.usage);
  void persistCost(costs, { function_name: "trip-feedback" });
  if (data.stop_reason === "refusal") {
    console.warn(`[trip-feedback] summary declined (category: ${data.stop_details?.category ?? "none"})`);
    return { raw: null, model };
  }
  const call = (Array.isArray(data.content) ? data.content : [])
    .find((b: { type?: string; name?: string }) => b?.type === "tool_use" && b?.name === SUMMARY_TOOL_NAME);
  return { raw: call?.input ?? null, model };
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
    const result = await handleOrganizerFeedback(
      { store: supabaseFeedbackStore(supabaseAdmin), summarize },
      userId,
      parsed.data,
    );
    return json(result.status, result.body);
  } catch (e) {
    console.error("[trip-feedback] failed:", e instanceof Error ? e.message : e);
    return json(500, { error: "server_error" });
  }
});
