import { postThemeRule, savedPostsSection } from "../_shared/savedPosts.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { adventureLabelFor } from "../_shared/activityLevel.ts";
import { GROUP_SIZE_MAX, travelersLabelFor } from "../_shared/party.ts";
import { departureOf, isBudgetSet, originsOf } from "../_shared/tripPreferences.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { callGeminiWithFallback, fetchGeminiChat, GEMINI_FAST, GEMINI_GENERAL } from "../_shared/gemini.ts";
import { type DestinationRow, waitForResolvedDestination } from "../_shared/research.ts";
import { destinationInstructions, elsewhereInstructions, finalizeThemes, moreInstructions, passedOnSection, responseFormat, shapeInstructions, type Theme } from "../_shared/themes.ts";
import { advisoryCountries } from "../_shared/travelAdvisory.ts";
import { locatePlace } from "../_shared/geocode.ts";
import { distanceFrom, farthestAllowed, flightReach, type Placed, placeQueries, reachLine, tooFarNote } from "../_shared/flightReach.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Themes are the first thing the app writes for the traveler, so the general
// model writes them; Flash-Lite has separate quota and capacity and keeps the
// step working when the first is out of quota, rate limited or down. Low
// effort: three short themes need little reasoning, and the traveler waits.
const THEME_MODELS = [GEMINI_GENERAL, GEMINI_FAST];

// An option as the traveler saw it: its name, where, and its tagline.
const OptionSchema = z.object({
  name: z.string().max(200),
  destination: z.array(z.string().max(200)).max(3).optional(),
  tagline: z.string().max(400).optional(),
  shape: z.string().max(500).optional(),
});

// Input validation schema
const PreferencesSchema = z.object({
  media: z.array(z.object({
    type: z.enum(['image', 'video']),
    preview: z.string().max(10000).optional(),
    url: z.string().max(1000).optional(),
    name: z.string().max(200).optional(),
    caption: z.string().max(5000).optional(), // An imported post's (see savedPosts.ts)
  })).max(10).default([]),
  cities: z.array(z.string().max(100)).max(20).default([]),
  // An event's place, when the rest of the trip is open (_shared/eventPlace.ts)
  eventPlace: z.string().max(100).optional(),
  budgetAccommodation: z.number().min(0).max(100).default(50),
  budgetFlight: z.number().min(0).max(100).default(50),
  // false when the traveler never gave that budget (see _shared/tripPreferences.ts)
  stayBudgetSet: z.boolean().optional(),
  flightBudgetSet: z.boolean().optional(),
  dateFlexibility: z.enum(['anytime', 'month', 'strict', 'flexible-days']).default('anytime'),
  startDate: z.string().max(50).optional(),
  endDate: z.string().max(50).optional(),
  targetMonth: z.string().max(50).default(''),
  durationFlexibility: z.enum(['weekend', 'long-weekend', '1-week', '2-weeks', 'strict', 'flexible-days', 'flexible']).default('1-week'),
  durationDays: z.number().min(1).max(90).default(7),
  noFlight: z.boolean().default(false),
  departureCity: z.string().max(100).default('').transform(departureOf),
  // Where the rest of the party flies from, when not all from departureCity
  extraDepartures: z.array(z.string().max(100).transform(departureOf)).max(8).default([]),
  flightDirectness: z.enum(['nonstop', 'short-layover', 'long-layover']).default('short-layover'),
  atmosphere: z.array(z.string().max(50)).max(10).default([]),
  adventureLevel: z.enum(['none', 'family', 'active', 'adrenaline']).default('active'),
  activityLevel: z.string().max(50).optional(),
  guidedPreference: z.enum(['self-guided', 'some-guided', 'fully-guided']).default('some-guided'),
  foodDrink: z.array(z.string().max(50)).max(10).default([]),
  interests: z.array(z.string().max(50)).max(20).default([]),
  additionalNotes: z.string().max(5000).default(''),
  // Who is travelling: 'solo' | 'couple' | 'friends' | 'family', or '' when not said
  travelers: z.string().max(50).default(''),
  // Head count for friends and family; ignored for solo and couple
  groupSize: z.number().int().min(1).max(GROUP_SIZE_MAX).optional(),
  // Options the traveler set aside on the results screen, and why when they
  // said: every later suggestion for this trip steers away from them.
  passedOptions: z.array(OptionSchema.extend({ reason: z.string().max(500).optional() })).max(20).default([]),
});

const RequestSchema = z.object({
  preferences: PreferencesSchema,
  // The batch's research-trip pass. With no destination in the preferences,
  // the themes wait for the one it picks so they describe the same trip.
  researchId: z.string().uuid().optional(),
  // More options for a trip already on screen: to add one, or to replace one
  // the traveler passed on. `taken` are the ids already in use.
  more: z.object({
    count: z.number().int().min(1).max(3).default(1),
    current: z.array(OptionSchema).max(12).default([]),
    taken: z.array(z.string().max(100)).max(40).default([]),
    // What they want from the new option, in their words.
    ask: z.string().max(300).default(""),
    // Replacing an option they passed on (the last of passedOptions), rather
    // than adding one beside the others.
    swap: z.boolean().default(false),
  }).optional(),
});

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

// undefined: no row yet. null: the lookup failed.
async function lookupDestination(researchId: string): Promise<DestinationRow | null | undefined> {
  const { data, error } = await supabaseAdmin
    .from("trip_research")
    .select("status, created_at, destinations")
    .eq("id", researchId)
    .maybeSingle();
  if (error) {
    console.error("[themes] reading trip_research failed:", error.message);
    return null;
  }
  return (data as DestinationRow | null) ?? undefined;
}


serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {

    // Parse and validate input
    const body = await req.json();
    const validationResult = RequestSchema.safeParse(body);
    
    if (!validationResult.success) {
      console.error("Validation error:", validationResult.error.errors);
      return new Response(
        JSON.stringify({ 
          error: 'Invalid input', 
          details: validationResult.error.errors.map(e => ({
            field: e.path.join('.'),
            message: e.message
          }))
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { preferences, researchId, more } = validationResult.data;
    console.log("Suggesting themes for preferences:", JSON.stringify(preferences, null, 2));

    const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");
    if (!GOOGLE_API_KEY) {
      throw new Error("GOOGLE_API_KEY is not configured");
    }

    const {
      media,
      cities,
      eventPlace,
      budgetAccommodation,
      budgetFlight,
      dateFlexibility,
      startDate,
      endDate,
      targetMonth,
      durationFlexibility,
      durationDays,
      noFlight,
      departureCity,
      flightDirectness,
      atmosphere,
      adventureLevel,
      activityLevel,
      guidedPreference,
      foodDrink,
      interests,
      additionalNotes,
      travelers,
      groupSize,
      passedOptions,
      stayBudgetSet,
      flightBudgetSet,
      extraDepartures,
    } = preferences;
    const origins = originsOf(departureCity, extraDepartures);

    // With no destination from the traveler, each theme is its own trip to
    // its own place, and says where (see _shared/themes.ts). The first is set
    // where research-trip resolved, so the variant generated up front keeps
    // reusing the batch's research; waiting for that is one Haiku call.
    const pickDestinations = cities.length === 0;
    // More options are a different place from the batch's by design, so they
    // don't wait for it.
    const chosenDestination = pickDestinations && researchId && !more
      ? await waitForResolvedDestination(() => lookupDestination(researchId))
      : null;
    if (chosenDestination) console.log("First theme set in the batch's destination:", chosenDestination);

    // How far from home a destination may be (see _shared/flightReach.ts).
    // Only when the app picks the destinations: a place the traveler named is
    // theirs to choose. Lookups start now, while the model writes.
    // A party flying in from several places is measured from none of them: the
    // place that suits them all can be far from any one airport.
    // Nor is one going to an event: how far they travel is settled by where it
    // is, and the rest of the trip should be near that, not near home.
    const oneOrigin = origins.length <= 1 && !eventPlace;
    const reach = pickDestinations && oneOrigin ? flightReach(preferences) : null;
    const PLACES_KEY = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
    const measuring = pickDestinations && oneOrigin && !!PLACES_KEY && !noFlight && !!departureCity.trim();
    let placesLocated = 0;
    const locate = (q: string) => locatePlace(q, PLACES_KEY!, () => { placesLocated++; });
    const home = measuring ? locate(departureCity) : Promise.resolve(null);
    // The first query that finds the place (see placeQueries).
    const locateDestination = async (destination: string) => {
      for (const q of placeQueries(destination)) {
        const found = await locate(q);
        if (found) return found;
      }
      return null;
    };
    const kmTo = async (destination?: string[]) =>
      measuring && destination?.length ? distanceFrom(await home, await locateDestination(destination[0])) : null;
    const seenPlaced: Promise<Placed[]> = measuring && more
      ? Promise.all(more.current.map(async c => ({ name: c.name, km: await kmTo(c.destination) })))
      : Promise.resolve([]);
    const passedPlaced: Promise<Placed[]> = measuring && more
      ? Promise.all(passedOptions.map(async p => ({ name: p.name, km: await kmTo(p.destination), reason: p.reason })))
      : Promise.resolve([]);

    // Build budget labels
    const getBudgetLabel = (value: number) => {
      if (value <= 25) return "Budget";
      if (value <= 50) return "Moderate";
      if (value <= 75) return "Comfortable";
      return "Luxury";
    };

    // Build duration context
    let durationContext = "";
    switch (durationFlexibility) {
      case "weekend": durationContext = "a Friday-to-Sunday weekend (3 days, 2 nights)"; break;
      case "long-weekend": durationContext = "a long weekend (4 days, 3 nights)"; break;
      case "1-week": durationContext = "7 days"; break;
      case "2-weeks": durationContext = "14 days"; break;
      case "strict": durationContext = `exactly ${durationDays} days`; break;
      case "flexible-days":
      case "flexible": durationContext = `approximately ${durationDays} days (flexible)`; break;
      default: durationContext = `approximately ${durationDays} days`;
    }

    // Adventure level labels
    // Build date context
    let dateContext = "";
    if (dateFlexibility === "strict" && startDate && endDate) {
      dateContext = `Fixed dates: ${startDate} to ${endDate}`;
    } else if (dateFlexibility === "month" && targetMonth) {
      dateContext = `Target month: ${targetMonth}`;
    } else {
      dateContext = "Flexible dates";
    }

    // Build flight context
    let flightContext = "";
    if (noFlight) {
      flightContext = "No flight needed (local/road trip)";
    } else {
      const flightPref = flightDirectness === "nonstop" ? "Nonstop preferred" : flightDirectness === "short-layover" ? "Short layovers OK" : "Long layovers OK";
      flightContext = `${origins.length > 1
        ? `The party flies in from several places: ${origins.join("; ")}. Every theme's destination must be reasonable to reach from all of them. `
        : departureCity ? `From ${departureCity}, ` : ""}${flightPref}`;
    }

    // Build context for theme suggestion with ALL user inputs
    const context = `
## INSPIRATION (Must-visit destinations)
Destinations: ${cities?.length > 0 ? cities.join(", ") : "Not specified - suggest destinations"}${eventPlace ? `\nEvent they must be at: in ${eventPlace} (see the notes)` : ""}
Media/screenshots uploaded: ${media?.length > 0 ? `${media.length} inspiration images/videos` : "None"}

## LOGISTICS
Budget (Accommodation): ${isBudgetSet(stayBudgetSet) ? getBudgetLabel(budgetAccommodation || 50) : "Not set (mid-range; never mention a budget)"}
Budget (Flights): ${isBudgetSet(flightBudgetSet) ? getBudgetLabel(budgetFlight || 50) : "Not set (never mention a budget)"}
Duration: ${durationContext}
Dates: ${dateContext}
${noFlight ? "No flight needed" : flightContext}
${reachLine(reach, departureCity)}

## VIBE
Traveling as: ${travelersLabelFor(travelers, groupSize)}
Atmosphere: ${atmosphere?.length > 0 ? atmosphere.join(", ") : "Not specified"}
Adventure level: ${adventureLabelFor(adventureLevel, activityLevel) || "Not specified"}
Guided preference: ${guidedPreference || "some-guided"}
Food & drink preferences: ${foodDrink?.length > 0 ? foodDrink.join(", ") : "Not specified"}
Interests (ranked): ${interests?.length > 0 ? interests.join(" > ") : "Not specified"}

## ADDITIONAL NOTES
${additionalNotes || "None provided"}

${savedPostsSection(media)}

${passedOnSection(passedOptions)}
`.trim();

    const count = more?.count ?? 3;
    // What they said about the new option itself. On a trip that names its
    // places, this can still send the option somewhere else.
    const theirWords = more
      ? [more.ask.trim(), more.swap ? passedOptions[passedOptions.length - 1]?.reason?.trim() ?? "" : ""].filter(Boolean)
      : [];
    const elsewhere = !pickDestinations && theirWords.length > 0 ? cities : undefined;
    const intro = more
      ? `You are a travel expert. The traveler is choosing between itinerary themes for this trip. Based on their inputs, suggest ${count === 1 ? "1 NEW itinerary theme" : `${count} NEW, DISTINCT itinerary themes`} that would appeal to them.`
      : `You are a travel expert. Based on the traveler's inputs, suggest 3 DISTINCT itinerary themes that would appeal to them.`;
    const systemPrompt = `${intro}

Each theme should:
1. Be meaningfully different from the other options (not just variations of the same thing)
2. Be relevant to what they've expressed interest in
3. Have a clear, evocative name (2-4 words max)
4. Include an appropriate emoji
5. Have a short tagline (one sentence, 12-18 words) that captures the angle and pace of the theme

Examples of good theme variety:
- For "Tokyo, food lover": "🍜 Ramen Pilgrimage", "🌸 Traditional Kyoto Side Trip", "🎮 Otaku & Gaming Culture"
- For "Italy honeymoon": "💕 Romantic Classics", "🍷 Wine Country Escape", "🏖️ Amalfi Coast Bliss"
- For "Peru adventure": "🏔️ Inca Trail Trek", "🌿 Amazon Jungle Immersion", "🍽️ Culinary Lima"

Example tagline: "Water, walls, and waterfront villages — the classic Boka Bay loop at an easy pace."

The themes should feel tailored to THIS specific traveler, not generic.${passedOptions.length > 0 && !more ? `
Never suggest an option they already passed on (see OPTIONS THEY ALREADY PASSED ON), nor one that the reason they gave would rule out just the same.` : ""}
${more ? moreInstructions(count, more.current, passedOptions, more.ask.trim()) : ""}
${destinationInstructions(pickDestinations, chosenDestination, count, eventPlace)}
${shapeInstructions(pickDestinations, count, media.length > 0)}
${!more && !pickDestinations ? postThemeRule(media) : ""}
${elsewhere ? elsewhereInstructions(elsewhere) : ""}
${responseFormat(pickDestinations, count, !!elsewhere)}`;

    const costs = new CostTracker();
    // One ask of the model, parsed. A Response is an error to return as is.
    const askForThemes = async (extraNote: string): Promise<unknown[] | null | Response> => {
      const result = await callGeminiWithFallback(THEME_MODELS, (model) =>
        fetchGeminiChat(GOOGLE_API_KEY, model, {
          messages: [
            { role: "system", content: systemPrompt + extraNote },
            { role: "user", content: context },
          ],
        }, { effort: "low" }));

      for (const f of result.failures) {
        console.error(`Google AI error from ${f.model}: HTTP ${f.status} (${f.kind}): ${f.message}`);
      }
      if (!result.ok) {
        // The last model tried decides what the traveler is told
        const lastStatus = result.failures[result.failures.length - 1]?.status;
        if (lastStatus === 429) {
          return new Response(
            JSON.stringify({ error: "Rate limit exceeded. Please try again in a moment." }),
            { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        if (lastStatus === 402) {
          return new Response(
            JSON.stringify({ error: "AI credits exhausted. Please add more credits to continue." }),
            { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        throw new Error("Failed to suggest themes");
      }

      if (result.failures.length > 0) console.warn(`Fell back to ${result.model}`);

      const data = result.data;
      // OpenAI-compat endpoint, so usage arrives in OpenAI shape. Priced
      // against the model that actually answered.
      costs.addGeminiOpenAI("suggest_themes", result.model, data.usage);
      const content = data.choices?.[0]?.message?.content || "";
      console.log("Raw theme response:", content);

      // Parse JSON from response (handle markdown code blocks)
      try {
        const jsonMatch = content.match(/\[[\s\S]*\]/);
        if (!jsonMatch) throw new Error("No JSON array found in response");
        const parsed = JSON.parse(jsonMatch[0]);
        return Array.isArray(parsed) ? parsed : null;
      } catch (parseError) {
        console.error("Failed to parse themes:", parseError);
        return null;
      }
    };

    // A country they asked for by name is theirs to choose, as one named for
    // the trip is. Only on a trip with named places: elsewhere the app picks.
    const askedFor = new Set(elsewhere ? advisoryCountries([...theirWords, ...elsewhere]) : []);
    const blockedIn = (themes: Theme[]) =>
      advisoryCountries(themes.flatMap(t => t.destination ?? [])).filter(c => !askedFor.has(c));

    // The farthest a new destination may be: the reach, and for more options
    // also no farther than what they've seen (see farthestAllowed).
    // In a swap, the option it replaces is the last one they passed on.
    const limit = measuring
      ? (more
        ? await (async () => {
          const passed = await passedPlaced;
          return farthestAllowed(reach, await seenPlaced, passed, more.swap ? passed[passed.length - 1] ?? null : null);
        })()
        : reach)
      : null;
    // Themes set too far from home. The one set where the batch's research
    // resolved can't move, so it isn't asked about.
    const tooFarIn = async (themes: Theme[]) => {
      if (!limit) return [];
      const measured = await Promise.all(themes.map(async t =>
        t.sharesResearch || !t.destination?.length ? null : { destination: t.destination[0], km: await kmTo(t.destination) }));
      return measured.filter((m): m is { destination: string; km: number } => !!m && m.km !== null && m.km > limit.maxKm);
    };
    // Lower is better: a do-not-travel theme outweighs everything, then a
    // missing theme, then how far past the limit the rest land.
    const badness = (themes: Theme[], far: { km: number }[]) =>
      blockedIn(themes).length * 1e9 + Math.max(0, count - themes.length) * 1e7 +
      far.reduce((sum, f) => sum + f.km - (limit?.maxKm ?? 0), 0);

    // Exactly 3 themes with every field, falling back to generic ones; more
    // options get no fallback (see finalizeThemes).
    const shape = { pickDestinations, chosen: chosenDestination, count, ...(more ? { taken: new Set(more.taken) } : {}), elsewhere, eventPlace };
    const first = await askForThemes("");
    if (first instanceof Response) return first;
    let validThemes = finalizeThemes(first, shape);

    // A theme set in a do-not-travel country, or too far from home, is asked
    // about once more, naming it; whichever answer is better is kept.
    const refused = blockedIn(validThemes);
    const far = await tooFarIn(validThemes);
    if (far.length > 0) console.warn("[reach] themes too far from", departureCity, JSON.stringify(far), "limit", JSON.stringify(limit));
    if (refused.length > 0 || far.length > 0) {
      if (refused.length > 0) console.warn("[advisory] themes set in do-not-travel countries:", refused);
      const note = (refused.length > 0 ? `

IMPORTANT: Do not set any theme in ${refused.join(", ")} — under a government do-not-travel advisory.` : "")
        + (far.length > 0 && limit ? tooFarNote(far, limit, departureCity) : "");
      const second = await askForThemes(note);
      if (!(second instanceof Response)) {
        const retried = finalizeThemes(second, shape);
        const retriedFar = await tooFarIn(retried);
        if (badness(retried, retriedFar) < badness(validThemes, far)) validThemes = retried;
        if (retriedFar.length > 0) console.warn("[reach] still too far after asking again:", JSON.stringify(retriedFar));
      }
    }
    costs.addGooglePlaceLocations("theme_distance", placesLocated);
    // Whatever is still set in one is dropped rather than offered.
    validThemes = validThemes.filter(t => blockedIn([t]).length === 0);
    if (validThemes.length === 0 && !more) validThemes = finalizeThemes(null, shape);
    if (validThemes.length === 0) {
      return new Response(
        JSON.stringify({ error: "Couldn't come up with another option. Please try again." }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: "suggest-themes" });

    console.log("Suggested themes:", validThemes);

    return new Response(JSON.stringify({ themes: validThemes }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error in suggest-themes function:", error);
    return new Response(
      JSON.stringify({ error: "Unable to process request. Please try again." }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
