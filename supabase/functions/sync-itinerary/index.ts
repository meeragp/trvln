import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { askPlanPatch } from "../_shared/planSyncCall.ts";

// After a stop is swapped: corrections to the text that was written around the
// old one (day titles, highlights, notes, bookings). Returns a patch the app
// applies; see _shared/planSync.ts.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const RequestSchema = z.object({
  destination: z.string().max(200),
  changes: z.array(z.object({
    type: z.enum(["swap", "cut", "add", "move"]),
    dayNumber: z.number().int(),
    fromDay: z.number().int().optional(),
    slot: z.string().max(50),
    kind: z.enum(["activity", "dining"]),
    old: z.string().max(500).optional(),
    new: z.string().max(500).optional(),
    about: z.string().max(400).optional(),
  })).min(1).max(20),
  vibeSummary: z.string().max(600),
  highlights: z.array(z.string().max(400)).max(12),
  notes: z.array(z.string().max(800)).max(40),
  bookings: z.array(z.string().max(300)).max(40),
  days: z.array(z.object({
    dayNumber: z.number().int(),
    title: z.string().max(300),
    location: z.string().max(200),
    overview: z.string().max(1000),
    transitNote: z.string().max(500),
    stops: z.array(z.string().max(300)).max(30),
  })).min(1).max(60),
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid input" }, 400);

  const costs = new CostTracker();
  const patch = await askPlanPatch(parsed.data, costs);
  if (costs.entries.length) void persistCost(costs, { function_name: "sync-itinerary" });
  return patch ? json({ patch }) : json({ error: "Unavailable" }, 502);
});
