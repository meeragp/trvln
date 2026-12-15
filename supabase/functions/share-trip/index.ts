import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { supabaseFeedbackStore } from "../_shared/feedbackStore.ts";
import { handleShareTrip } from "../_shared/shareTrip.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";

// The organizer shares one theme of a saved trip for group feedback, or the
// whole trip (every theme, variantId null), or stops sharing it. Sharing
// snapshots each theme as v1 (first time only) and returns the link token.
// All logic is in _shared/shareTrip.ts.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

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

const RequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("share"),
    tripId: z.string().uuid(),
    // null: the whole trip, every written-out option.
    variantId: z.string().min(1).max(100).nullable(),
    organizerName: z.string().max(100).nullish(),
  }),
  z.object({
    action: z.literal("unshare"),
    tripId: z.string().uuid(),
    variantId: z.string().min(1).max(100).nullable(),
  }),
]);

// The link preview's cover: a place with photos for the destination. Only the
// place id is kept (see the share_links migration); share-cover fetches the
// photo itself when asked.
async function findCoverPlace(query: string): Promise<string | null> {
  const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
  if (!apiKey || !query) return null;
  const costs = new CostTracker();
  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.id,places.photos",
      },
      body: JSON.stringify({ textQuery: query, pageSize: 3 }),
      signal: AbortSignal.timeout(3_000),
    });
    costs.addGooglePlaces("share_cover_lookup", 1);
    if (!response.ok) {
      console.error(`[share-trip] cover lookup ${response.status}: ${(await response.text()).slice(0, 200)}`);
      return null;
    }
    const data = await response.json();
    const place = (Array.isArray(data.places) ? data.places : [])
      .find((p: { id?: unknown; photos?: unknown[] }) => typeof p.id === "string" && Array.isArray(p.photos) && p.photos.length > 0);
    return place?.id ?? null;
  } catch (e) {
    console.error("[share-trip] cover lookup failed:", e instanceof Error ? e.message : e);
    return null;
  } finally {
    if (costs.entries.length) void persistCost(costs, { function_name: "share-trip" });
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return json(400, { error: "invalid_input" });
    const userId = await resolveUserId(req);
    const result = await handleShareTrip(
      { store: supabaseFeedbackStore(supabaseAdmin), findCoverPlace },
      userId,
      parsed.data,
    );
    return json(result.status, result.body);
  } catch (e) {
    console.error("[share-trip] failed:", e instanceof Error ? e.message : e);
    return json(500, { error: "server_error" });
  }
});
