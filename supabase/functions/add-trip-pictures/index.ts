import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { callGeminiWithFallback, fetchGeminiChat, GEMINI_FAST, GEMINI_GENERAL } from "../_shared/gemini.ts";
import { assignPhotos, findPlacePhotoSets, type PlaceSearchTrace } from "../_shared/placePhotos.ts";
import { pickBestPhotos } from "../_shared/photoJudge.ts";
import { buildPrompt, MAX_MOMENTS, shapeAnswer } from "../_shared/tripPictures.ts";

// The pictures and effort lines the trip chooser shows (see
// _shared/tripPictures.ts), added to a finished trip after it is on screen, so
// the plan never waits for them. The app asks once per trip and saves the
// answer with it, marked with the day titles and highlights it was made for,
// so it is asked again only after an edit changes those.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const Point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

const RequestSchema = z.object({
  destination: z.string().min(1).max(200),
  highlights: z.array(z.string().max(300)).max(12),
  days: z.array(z.object({
    dayNumber: z.number().int().min(1).max(60),
    title: z.string().min(1).max(200),
    location: z.string().max(200),
    transitNote: z.string().max(400).optional(),
    overview: z.string().max(800).optional(),
    stops: z.array(z.string().max(200)).max(15),
    meals: z.array(z.string().max(200)).max(15).optional(),
    // The middle of the day's stops.
    near: Point.optional(),
  })).min(1).max(30),
  near: Point.optional(),
  // Also answer with the place each moment and day was searched as, and what
  // each search found and why each result was or was not used.
  debug: z.boolean().optional(),
});

// General knowledge first (altitudes, distances), then the fast model if it is
// out of quota or down.
const MODELS = [GEMINI_GENERAL, GEMINI_FAST];

// The photo lookups run in parallel and normally answer in a second or two.
const PHOTO_BUDGET_MS = 9_000;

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
  const { destination, highlights, days, near, debug } = parsed.data;

  const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");
  if (!GOOGLE_API_KEY) return json({ error: "Not configured" }, 503);

  const costs = new CostTracker();
  try {
    const result = await callGeminiWithFallback(MODELS, (model) =>
      fetchGeminiChat(GOOGLE_API_KEY, model, {
        messages: [
          { role: "system", content: buildPrompt(destination, highlights.slice(0, MAX_MOMENTS), days) },
          { role: "user", content: "Return the JSON object." },
        ],
        response_format: { type: "json_object" },
      }, { effort: "low" }));
    for (const f of result.failures) {
      console.error(`Google AI error from ${f.model}: HTTP ${f.status} (${f.kind}): ${f.message}`);
    }
    // No answer is a failure the app retries another time, not an empty trip.
    if (!result.ok) return json({ error: "Model unavailable" }, 502);
    costs.addGeminiOpenAI("trip_pictures", result.model, result.data.usage);

    let answer: unknown = {};
    try {
      answer = JSON.parse(result.data.choices?.[0]?.message?.content || "{}");
    } catch {
      console.error("add-trip-pictures: model did not return JSON");
      return json({ error: "Unreadable answer" }, 502);
    }
    const plan = shapeAnswer(answer, highlights, days);

    // Each place is looked for around its own day: the middle of a trip from
    // Huaraz to La Paz is near neither.
    const dayPoint = new Map(days.flatMap(d => d.near ? [[d.dayNumber, d.near] as const] : []));
    const nearFor = new Map([...plan.days, ...plan.moments].flatMap(x => {
      const point = x.dayNumber !== null ? dayPoint.get(x.dayNumber) : undefined;
      return x.place && point ? [[x.place.trim(), point] as const] : [];
    }));

    const searches: PlaceSearchTrace[] = [];
    const sets = await findPlacePhotoSets(
      [...plan.moments.map(m => m.place), ...plan.days.map(d => d.place)].filter((p): p is string => !!p),
      {
        apiKey: Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim(),
        near,
        nearFor,
        tripPoints: [...dayPoint.values()],
        deadline: Date.now() + PHOTO_BUDGET_MS,
        costs,
        ...(debug ? { trace: (t: PlaceSearchTrace) => searches.push(t) } : {}),
      },
    );
    // The best-looking of each place's photos, leaving out the poor ones. When
    // they can't be judged, Google's order stands.
    const found = [...sets];
    const slots = [...plan.moments, ...plan.days].map(x => x.place?.trim());
    const judged = await pickBestPhotos(found.map(([label, photos]) => ({
      label, photos, need: slots.filter(p => p === label).length,
    })), {
      placesKey: Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim(),
      geminiKey: GOOGLE_API_KEY,
      costs,
      phase: "trip_photos_judge",
    });
    found.forEach(([query, photos], i) => sets.set(query, judged[i] ?? photos));
    // Moments first, then days, each a different photo where its place has
    // more than one: a day at a moment's place shows another view of it.
    const assigned = assignPhotos([...plan.moments.map(m => m.place), ...plan.days.map(d => d.place)], sets);
    const momentPhotos = assigned.slice(0, plan.moments.length);
    const dayPhotos = assigned.slice(plan.moments.length);

    return json({
      moments: plan.moments.map((m, i) => ({
        title: m.title,
        effort: m.effort,
        photo: momentPhotos[i],
        ...(m.dayNumber !== null ? { dayNumber: m.dayNumber } : {}),
        ...(m.stop ? { stop: m.stop } : {}),
      })),
      days: plan.days.map((d, i) => ({ dayNumber: d.dayNumber, effort: d.effort, photo: dayPhotos[i], travel: d.travel })),
      ...(debug
        ? {
          debug: {
            places: [
              ...plan.moments.map(m => ({ for: m.title, place: m.place })),
              ...plan.days.map(d => ({ for: `Day ${d.dayNumber}`, place: d.place })),
            ],
            searches,
          },
        }
        : {}),
    });
  } catch (error) {
    console.error("Error in add-trip-pictures:", error);
    return json({ error: "Failed" }, 500);
  } finally {
    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: "add-trip-pictures" });
  }
});
