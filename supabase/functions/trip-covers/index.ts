import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { callGeminiWithFallback, fetchGeminiChat, GEMINI_FAST, GEMINI_GENERAL } from "../_shared/gemini.ts";
import { findPlacePhotos } from "../_shared/placePhotos.ts";
import { buildCoverPrompt, MAX_OPTIONS, shapeCovers } from "../_shared/tripCovers.ts";

// A photo for each trip option's card before its itinerary exists (see
// _shared/tripCovers.ts). The app asks once per option and keeps the answer
// on the option, so its card keeps the same photo once the trip is written.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const RequestSchema = z.object({
  options: z.array(z.object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    tagline: z.string().max(400).optional(),
    place: z.string().min(1).max(200),
    when: z.string().max(80).optional(),
  })).min(1).max(MAX_OPTIONS),
  near: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
});

// Naming a famous sight needs no deep model; the general one is the fallback.
const MODELS = [GEMINI_FAST, GEMINI_GENERAL];
const PHOTO_BUDGET_MS = 8_000;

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
  const { options, near } = parsed.data;

  const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");
  if (!GOOGLE_API_KEY) return json({ error: "Not configured" }, 503);

  const costs = new CostTracker();
  try {
    let sights = new Map<string, string>();
    const result = await callGeminiWithFallback(MODELS, (model) =>
      fetchGeminiChat(GOOGLE_API_KEY, model, {
        messages: [
          { role: "system", content: buildCoverPrompt(options) },
          { role: "user", content: "Return the JSON object." },
        ],
        response_format: { type: "json_object" },
      }, { effort: "low" }));
    for (const f of result.failures) {
      console.error(`Google AI error from ${f.model}: HTTP ${f.status} (${f.kind}): ${f.message}`);
    }
    if (result.ok) {
      costs.addGeminiOpenAI("trip_covers", result.model, result.data.usage);
      try {
        sights = shapeCovers(JSON.parse(result.data.choices?.[0]?.message?.content || "{}"), options);
      } catch {
        console.error("trip-covers: model did not return JSON");
      }
    }

    // Without a sight from the model, the option's place itself is searched.
    const queryFor = (o: typeof options[number]) => sights.get(o.id) ?? o.place;
    const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
    const deadline = Date.now() + PHOTO_BUDGET_MS;
    const photos = await findPlacePhotos(options.map(queryFor), { apiKey, near, deadline, costs, phase: "trip_covers" });
    // A named sight with no usable photo falls back to the place.
    const missed = options.filter(o => sights.has(o.id) && !photos.get(queryFor(o).trim()));
    const fallback = missed.length
      ? await findPlacePhotos(missed.map(o => o.place), { apiKey, near, deadline, costs, phase: "trip_covers" })
      : new Map();

    return json({
      covers: options.map(o => ({
        id: o.id,
        photo: photos.get(queryFor(o).trim()) ?? fallback.get(o.place.trim()) ?? null,
      })),
    });
  } catch (error) {
    console.error("Error in trip-covers:", error);
    return json({ error: "Failed" }, 500);
  } finally {
    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: "trip-covers" });
  }
});
