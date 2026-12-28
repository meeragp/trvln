import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { callGeminiWithFallback, fetchGeminiChat, GEMINI_FAST, GEMINI_GENERAL } from "../_shared/gemini.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { sanitizeVibe, VIBE_OPTIONS } from "../_shared/vibe.ts";
import { splitEventPlace } from "../_shared/eventPlace.ts";
import { advisoryCountries } from "../_shared/travelAdvisory.ts";
import { PLACE_FORMAT_RULE } from "../_shared/savedPosts.ts";
import { LOGISTICS_PROMPT_SHAPE, resolveToday, sanitizeLogistics } from "../_shared/logistics.ts";

// Reads what the traveler typed on the Inspiration step (and the captions of
// any videos they imported) for everything the later steps ask: the places,
// when and how long, budget, who's going and the style of trip. The answers
// pre-fill the Logistics and Vibe steps so the traveler confirms a reading
// instead of saying it all twice.
//
// Like destination-hints this is decoration: the form works without it, so
// every failure answers with an empty reading rather than an error.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Flash-Lite first: a short text read that has to land while the traveler is
// still on the first step.
const MODELS = [GEMINI_FAST, GEMINI_GENERAL];

const RequestSchema = z.object({
  notes: z.string().max(5000).default(""),
  // Captions of imported videos. Creators put the useful parts there: "10
  // days in Japan", "go in April for the blossoms".
  captions: z.array(z.string().max(2000)).max(10).default([]),
  // The traveler's local date, so "next month" and "over Christmas" resolve
  today: z.string().max(10).optional(),
});

const empty = { places: [], eventPlace: null, vibe: null, logistics: null };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const readPlaces = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((v): v is string => typeof v === "string").map((v) => v.trim().slice(0, 100)).filter(Boolean))].slice(0, 20)
    : [];

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const validation = RequestSchema.safeParse(await req.json());
    if (!validation.success) return json({ error: "Invalid input" }, 400);
    const { notes, captions } = validation.data;
    const today = resolveToday(validation.data.today);
    if (!notes.trim() && captions.every((c) => !c.trim())) return json(empty);

    const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");
    if (!GOOGLE_API_KEY) throw new Error("GOOGLE_API_KEY is not configured");

    const systemPrompt = `You read a traveler's trip request and fill in a trip-planning form from it. Today is ${today}.

The request has two parts: what the traveler wrote themselves, and the captions of travel posts they saved. What they wrote is about their own trip. A caption describes someone else's trip, so take only the places, the season and the length from it, never budget, company or where they fly from.

Only fill a field the text states or clearly implies. The vibe fields, "guidedPreference" and the summary describe the WHOLE trip: a wish about one day or one part of it ("something chill on Sunday", "one big hike", "a fancy dinner on the last night", "a spa afternoon") belongs to that day, so it does not set them. "Something chill on Sunday" leaves adventureLevel null and keeps "chill" out of the summary; only "a chill weekend" or "a relaxing week" makes the whole trip relaxed. Leave everything else null or empty: the traveler answers whatever is left themselves, so a missing value is fine and a wrong one is not.

Return a JSON object with exactly this structure:
{
  "places": ["<each destination they want to visit, as specific as they named it, e.g. \\"Lisbon, Portugal\\", \\"Laguna 69 (near Huaraz), Peru\\" or \\"Japan\\">"],
  "eventPlace": "<where an event they are attending is, only when where the rest of the trip goes is left open; else null>",
  "logistics": ${LOGISTICS_PROMPT_SHAPE},
  "vibe": {
    "summary": "<at most 10 words, lower case, the trip they describe, e.g. \\"warm beach week, seafood and slow mornings\\">",
    "atmosphere": [<any of ${JSON.stringify(VIBE_OPTIONS.atmosphere)}>],
    "adventureLevel": <one of ${JSON.stringify(VIBE_OPTIONS.adventureLevel)} ("none" means relaxed) or null>,
    "activityLevel": <one of ${JSON.stringify(VIBE_OPTIONS.activityLevel)} or null>,
    "foodDrink": [<any of ${JSON.stringify(VIBE_OPTIONS.foodDrink)}>],
    "interests": [<any of ${JSON.stringify(VIBE_OPTIONS.interests)}> ("instagram" means photo spots, "activities" means adventures)]
  }
}

Rules:
- "places" never includes where they leave from, places they want to avoid, or vague regions like "somewhere warm".
- "places" from a caption: list EVERY place it recommends, up to 15, one entry each, in the caption's order, hashtags included when they name one. ${PLACE_FORMAT_RULE} A caption headed "Peru bucket list" that goes on to name Laguna 69, Huacachina and Lima gives those three, not "Peru". Work out the nearest town yourself when the caption leaves it out. Leave out tour companies, photographers, brands, and anywhere it only compares with or advises against. Places the traveler wrote themselves come first.
- "eventPlace": an event (a wedding, a conference, a race) fixes where they must be on its dates, not where the rest of the trip goes. When they ask for a trip before, after or around an event and don't say where, its place goes here and NOT in "places": "suggest a trip before a wedding in La Paz, Bolivia" is places [] and eventPlace "La Paz, Bolivia". When the trip itself is to the event's place, it goes in "places" and eventPlace is null: "going to Whistler for a wedding", "a week in Lisbon around a conference there", "what to do in La Paz before a wedding".
- "month" resolves relative timing against today: "next month" becomes the month name, "this winter" a month range. Use startDate and endDate only for specific days.
- "duration": "a week" is "1-week", "a weekend" or "Friday to Sunday" is "weekend", "a long weekend" is "long-weekend", "10 days" is 10.
- Tiers are per person. "stayTier" is the stay's cost per person per night: "budget" under $50, "moderate" $50–100, "comfortable" $100–200, "luxury" over $200. "flightTier" is a round-trip fare per person: "budget" under $300, "moderate" $300–600, "comfortable" $600–1,000, "luxury" over $1,000. Words count too: backpacking, hostels, a shoestring or "as cheap as possible" is "budget"; "affordable", "cheap", "on a budget", "not too expensive", "reasonable" or "good value" is "moderate", since most travelers who say that still want ordinary hotels and flights; splurging, five-star or first class is "luxury". A total like "$1,500 all in for a week" sets the tiers only when the split per person is obvious; a group's total is divided by its head count.
- Amounts: when they name a price, also give it as a number in US dollars (convert other currencies roughly). "stayPerNight" is per person per night: "$80 a night each" is 80; "$300 a night for the four of us" is 75; "$1,000 for the week's hotel for two" is about 71. "flightFare" is per person for the round trip: "flights under $500" is 500. Leave them null when no amount is given; a tier from words alone is enough.
- "noFlight": true only for a road trip, train trip, or somewhere they will drive to.
- "travelers": "couple" for a partner, honeymoon or anniversary; "family" for travelling with children; "friends" for a group of friends; "solo" for alone.
- "groupSize": only for "friends" or "family", and only when they give a number: "a family of 4" is 4; "me and 5 friends" is 6; "us and our two kids" is 4. Null when no number is given.
- "activityLevel": how hard hikes, kayaking, cycling and the like should be. Few people say it outright, so strong clues count too, and the least able person going decides. "easy": "chill hikes", "nothing strenuous", beginners, grandparents, a pregnancy, a bad knee or small children coming along. "hard": "challenging hikes", "we want big days", "we hike every weekend", backpacking or hut-to-hut. "expert": black-diamond trails, scrambling, via ferrata, mountaineering. A named route takes its real difficulty (Half Dome is "hard"). Set adventureLevel to "active" with it, "chill hikes" included, but only when the trip includes such activities. With no clue, or only a wish to hike, leave it null: the form asks them.
- "guidedPreference": "fully-guided" if they want tours or everything arranged, "self-guided" if they want to do it on their own.
- "flightDirectness": "nonstop" only if they ask for direct or nonstop flights.`;

    const parts = [
      notes.trim() && `What the traveler wrote:\n${notes.trim()}`,
      ...captions.map((c, i) => c.trim() && `Caption of saved post ${i + 1}:\n${c.trim()}`),
    ].filter(Boolean);

    const result = await callGeminiWithFallback(MODELS, (model) =>
      fetchGeminiChat(GOOGLE_API_KEY, model, {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: parts.join("\n\n") },
        ],
        response_format: { type: "json_object" },
      }, { effort: "minimal" }));

    for (const f of result.failures) {
      console.error(`Google AI error from ${f.model}: HTTP ${f.status} (${f.kind}): ${f.message}`);
    }
    if (!result.ok) return json(empty);

    const costs = new CostTracker();
    costs.addGeminiOpenAI("trip_notes_reading", result.model, result.data.usage);
    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: "read-trip-notes", mode: captions.length > 0 ? "notes_captions" : "notes" });

    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(result.data.choices?.[0]?.message?.content || "{}");
    } catch {
      console.error("read-trip-notes: model did not return JSON");
      return json(empty);
    }

    return json({
      ...splitEventPlace(readPlaces(parsed.places), parsed.eventPlace, (p) => advisoryCountries([p]).length > 0),
      vibe: sanitizeVibe(parsed.vibe),
      logistics: sanitizeLogistics(parsed.logistics, today),
    });
  } catch (error) {
    console.error("Error in read-trip-notes function:", error);
    return json(empty);
  }
});
