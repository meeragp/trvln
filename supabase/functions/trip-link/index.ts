import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { supabaseFeedbackStore } from "../_shared/feedbackStore.ts";
import { liveIdeaDeps } from "../_shared/ideaServices.ts";
import { IDEA_NOTE_MAX, IDEA_TEXT_MAX } from "../_shared/inspiration.ts";
import { hashDeviceToken, isDeviceToken } from "../_shared/shareLink.ts";
import { handleTripLink } from "../_shared/tripLink.ts";

// The invitee's side of a feedback link: open it, enter a first name, and give
// feedback. No account: the invitee is the device token their browser
// sends in x-device-token, stored only as a hash. All logic, and every privacy
// rule, is in _shared/tripLink.ts.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-device-token",
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

const Token = z.string().regex(/^[0-9a-f]{32}$/);

// Which option a call is about: whole-trip links carry several (see tripLink.ts).
const VariantId = z.string().min(1).max(100);
const On = { token: Token, variantId: VariantId.optional() };

const RequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("view"), ...On, version: z.number().int().min(1).max(10_000).optional() }),
  z.object({ action: z.literal("join"), ...On, name: z.string().max(200) }),
  z.object({ action: z.literal("preview"), token: Token }),
  // Feedback: values are checked against the plan in the handler; here only shape and size.
  z.object({ action: z.literal("overall"), ...On, sentiment: z.string().max(40), note: z.string().max(2000).nullable().optional() }),
  z.object({ action: z.literal("vibes"), ...On, vibes: z.record(z.string().max(40), z.string().max(40)) }),
  z.object({
    action: z.literal("react"), ...On, stopId: z.string().max(40), reaction: z.string().max(40).nullable(),
    reasons: z.array(z.string().max(40)).max(10).optional(), note: z.string().max(2000).nullable().optional(),
  }),
  // Ideas: anything pasted (a link, a sentence with a link, a place's name); read in the handler.
  z.object({
    action: z.literal("idea"), ...On, text: z.string().max(IDEA_TEXT_MAX * 4),
    note: z.string().max(IDEA_NOTE_MAX * 4).nullable().optional(), stopId: z.string().max(40).nullable().optional(),
  }),
  z.object({ action: z.literal("idea_remove"), ...On, ideaId: z.string().uuid() }),
  z.object({ action: z.literal("ideas"), ...On }),
  // Which option this friend would pick (whole-trip links); null takes it back.
  z.object({ action: z.literal("pick"), token: Token, variantId: VariantId.nullable() }),
]);

// Reading an idea (a video, a page, a model call) outlives the response: the
// page shows it as pending and polls.
const waitUntil = (p: Promise<unknown>) =>
  (globalThis as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } }).EdgeRuntime?.waitUntil(p);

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
    const device = req.headers.get("x-device-token");
    const deviceHash = isDeviceToken(device) ? await hashDeviceToken(device) : null;
    const costs = new CostTracker();
    const work: Promise<unknown>[] = [];
    const result = await handleTripLink({
      store: supabaseFeedbackStore(supabaseAdmin),
      ideas: liveIdeaDeps(costs),
      background: p => { work.push(p.catch(e => console.error("[trip-link] idea run failed:", e instanceof Error ? e.message : e))); },
    }, deviceHash, parsed.data);
    if (work.length) {
      const done = Promise.all(work).then(() => persistCost(costs, { function_name: "trip-link", mode: "idea" }));
      // Without EdgeRuntime (local serve), finish before answering.
      if (!(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime) await done;
      else waitUntil(done);
    }
    return json(result.status, result.body);
  } catch (e) {
    console.error("[trip-link] failed:", e instanceof Error ? e.message : e);
    return json(500, { error: "server_error" });
  }
});
