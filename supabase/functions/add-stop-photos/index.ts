import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { findStopPhotos } from "../_shared/stopPhotos.ts";

// Photos for one day's stops (see _shared/stopPhotos.ts), asked for when the
// day is first opened, so days nobody opens cost nothing. The app saves the
// answer with the trip and asks about each place once.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const RequestSchema = z.object({
  stops: z.array(z.object({
    placeId: z.string().regex(/^[A-Za-z0-9_-]{1,300}$/),
    label: z.string().min(1).max(200),
    names: z.array(z.string().min(1).max(200)).min(1).max(2),
    placeName: z.string().max(200).optional(),
  })).min(1).max(12),
  avoid: z.array(z.string().max(1200)).max(60).optional(),
});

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

  const costs = new CostTracker();
  try {
    const photos = await findStopPhotos(parsed.data.stops, {
      placesKey: Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim(),
      geminiKey: Deno.env.get("GOOGLE_API_KEY"),
      avoid: parsed.data.avoid,
      costs,
    });
    if (!photos) return json({ error: "Not configured" }, 503);
    return json({ photos });
  } catch (error) {
    console.error("Error in add-stop-photos:", error);
    return json({ error: "Failed" }, 500);
  } finally {
    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: "add-stop-photos" });
  }
});
