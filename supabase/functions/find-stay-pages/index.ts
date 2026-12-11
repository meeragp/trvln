import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { findStayPages, type StayPages } from "../_shared/stayPages.ts";

// Each hotel's own Booking.com, Expedia and website pages (see
// _shared/stayPages.ts), looked up after the trip is already on screen so the
// plan never waits for them. The app asks once per hotel and saves the answer
// with the trip — including "looked, not listed" — so a hotel is not looked
// up twice.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// A trip has at most a few stops of three options each; anything bigger is
// not this app asking.
const MAX_STAYS = 12;

const RequestSchema = z.object({
  stays: z.array(z.object({
    name: z.string().min(1).max(200),
    location: z.string().max(200),
    type: z.string().max(60).optional(),
  })).min(1).max(MAX_STAYS),
});

// The lookups run in parallel and normally answer in a second or two; this
// bounds the slowest.
const BUDGET_MS = 8_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let parsed;
  try {
    parsed = RequestSchema.safeParse(await req.json());
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (!parsed.success) return json({ error: "Invalid input" }, 400);

  const { stays } = parsed.data;
  // findStayPages reads the itinerary's own shape: stops holding options.
  const options = stays.map(s => ({ name: s.name.trim(), type: s.type } as { name: string; type?: string; pages?: StayPages }));
  const accommodation = stays.map((s, i) => ({ location: s.location, options: [options[i]] }));

  const costs = new CostTracker();
  await findStayPages(accommodation, {
    perplexityKey: Deno.env.get("PERPLEXITY_API_KEY")?.trim(),
    placesKey: Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim(),
    costs,
    deadline: Date.now() + BUDGET_MS,
    concurrency: MAX_STAYS,
  });
  console.log("[cost] summary " + JSON.stringify(costs.summary()));
  void persistCost(costs, { function_name: "find-stay-pages" });

  // Each hotel the lookup answered for: its pages, or { for: name } alone when
  // every search answered and none listed it. A hotel whose lookup failed or
  // ran late is left out, so the app tries it again another time.
  return json({
    stays: stays.flatMap((s, i) => options[i].pages
      ? [{ name: options[i].name, location: s.location, pages: options[i].pages }]
      : []),
  });
});
