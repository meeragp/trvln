// Grounded research for an itinerary: reading the request, resolving where
// the trip goes, and the Perplexity and Google Places searches the itinerary
// is built from.
//
// Shared by generate-itinerary and research-trip. A batch fans out one
// itinerary per theme, and only the activities query depends on the theme,
// so research-trip runs everything else once per batch and stores it; each
// generate-itinerary call then asks only its own activities question. When
// there is no stored research (an old client, a reload, a failed
// research-trip), generate-itinerary runs the whole pipeline itself through
// these same functions, so both paths build the research from one definition.

import { diningTowns } from "./savedPosts.ts";
import { eventPlaceRule, withEventPlace } from "./eventPlace.ts";
import type { CostTracker } from "./costs.ts";
import type { TripContext, TripPreferences } from "./tripPreferences.ts";
import { activityLevelClause } from "./activityLevel.ts";
import { partyFor } from "./party.ts";
import { ADVISORY_RULE, advisoryCountries } from "./travelAdvisory.ts";
import { HAIKU_REQUEST, responseText } from "./anthropic.ts";
import { type Commitment, parseCommitments } from "./commitments.ts";

export type TimePhase = <T>(name: string, fn: () => Promise<T>) => Promise<T>;

export type ResearchResult = { content: string; citations: string[] };

export type SourcePlan = {
  tripCharacter?: string;
  interpretations?: string[];
  avoid?: string[];
  // Dated events the traveler is attending (a wedding, a welcome dinner).
  // Absent on readings stored before this existed.
  commitments?: Commitment[];
};

// What the trip is and where it goes — decided once, before any search runs.
export type TripReading = {
  resolvedCities: string[];
  destinationWasResolved: boolean;
  sourcePlan: SourcePlan | null;
};

export type QuerySpec = { key: string; query: string };

// The only query whose wording depends on the itinerary's theme.
export const THEME_SPECIFIC_KEY = "activities";

// Everything except the theme's own activities query, as research-trip
// stores it for the batch.
export type SharedResearch = {
  research: Record<string, ResearchResult>;
  placesDining: CityDining[];
};

const PERPLEXITY_STAGGER_MS = 1500;

// Grounded web search through Perplexity's Agent API (see runPerplexityQuery).
//
// Every query is retried on 429. All six searches fire at once, and Perplexity
// rate-limits the burst: production logs showed one query succeeding and five
// returning `429 request_rate_limit_exceeded` within milliseconds. Because a
// failed search returned empty rather than raising, that surfaced not as an
// error but as an itinerary with no named restaurants — the model had nothing
// to name. `label` identifies which search is retrying in the logs.
export async function searchWithPerplexity(
  query: string,
  apiKey: string,
  label = "search",
  // A single-stop swap asks a narrower question while the traveler waits: its
  // own instructions, a time limit, and fewer retries.
  opts: { instructions?: string; timeoutMs?: number; maxAttempts?: number } = {},
): Promise<{ content: string; citations: string[]; usage?: Record<string, unknown>; model?: string }> {
  const maxAttempts = opts.maxAttempts ?? 4;
  let retryAfterMs = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      // Prefer the server's own retry-after. Otherwise back off steeply and
      // jittered — the first fix used ~1s and production still showed the same
      // query 429ing on its retry, so the delay has to clear the window rather
      // than land just after it.
      const backoffMs = retryAfterMs || 1500 * (attempt - 1) + Math.floor(Math.random() * 1200);
      console.log(`[research] ${label} retrying in ${backoffMs}ms (attempt ${attempt})`);
      await new Promise(r => setTimeout(r, backoffMs));
    }

    const result = await runPerplexityQuery(query, apiKey, label, opts);
    if (result.ok) return result.value;
    if (!result.retryable) return { content: '', citations: [] };
    retryAfterMs = result.retryAfterMs ?? 0;
  }

  console.error(`[research] ${label} exhausted ${maxAttempts} attempts — returning empty`);
  return { content: '', citations: [] };
}

// Perplexity's Agent API. Sonar chat completions (`model: "sonar"`) was
// retired on 2026-09-27; Perplexity kept old requests running by converting
// them behind the scenes, which left the model, the citations and the price
// outside our control. `effort` names a configuration Perplexity updates over
// time; every response reports the version that ran (e.g. "low@2026-11-11.0"),
// and that is logged.
//
// Why `low` and not `fast`, Perplexity's stated replacement for Sonar: `fast`
// runs one search and answers from whatever came back. In a blind comparison
// against Sonar on real trip queries (Dec 2026, judged in both orders), `fast`
// lost 14 of 16 — thin, generic answers that leaned on tour listings and said
// "the results did not include" where Sonar named places. `low` searches again
// when the first results are thin; it won 12 of 16, scoring higher on
// specificity, fit and reliability, at about Sonar's price (~$0.009 a query).
// It is slower: 19-28s a query against Sonar's ~12s.
const PERPLEXITY_AGENT_URL = 'https://api.perplexity.ai/v1/agent';
const PERPLEXITY_EFFORT = 'low';

// Our instructions replace the effort level's own system prompt, so the parts
// of it the research depends on are restated at the end: search first, and
// number the citations, because the itinerary prompt lists the sources by
// number and the markers have to point at the right one. The last paragraph
// asks for breadth: without it, answers named three to five places to stay
// where Sonar named eight or more, and left out rental prices no source
// stated, and lost accommodation to Sonar in 8 of 12 blind comparisons.
export const RESEARCH_INSTRUCTIONS = `You are a travel research assistant. Provide specific, detailed recommendations with exact names of restaurants, hotels, tours, and activities. When researching places to stay, cover both hotels and vacation rentals (whole apartments and houses of the kind listed on Airbnb and VRBO), prioritize options within the specified price range, and include nightly rates. Recommend places to stay only in neighborhoods that are safe for visitors, including walking back after dark, and say plainly which areas have a reputation for crime or are best avoided as a base. If most options exceed the budget, explicitly note this and suggest alternatives. Include price ranges when available. Be comprehensive but concise.\n\nWhen a query carries a SOURCING instruction, treat it as part of the question rather than as advice. It asks you to attribute, not to search anywhere in particular — search as you normally would, then say where each answer came from. Where it asks you to check a published schedule, fee or rule against first-hand accounts, report both and say plainly when they disagree — a discrepancy is a finding, not something to average away. Never present a fact you found in one place as though it were corroborated, and say when you could not find something at all rather than substituting the nearest thing you could find.

Search the web before answering. Each web search call can carry several short keyword queries. When the first results are thin on what the question asks for (named places, prices, hours, booking), search again with more specific queries before you answer. Do not answer from memory when the search can tell you.

Cite sources inline: after each sentence that uses information from the search results, put the number of the result it came from in square brackets, like [1] or [1][2], with no space before the bracket. Cite only a result that supports the statement. Do not add a separate references section.

The answer feeds a trip planner that needs more options than it will use. For each kind of place the question asks for (places to stay, restaurants, things to do), name at least eight distinct, specific options that fit the question, across its price range and areas, not just the top few; when the first results name only a handful, search again for more. Where the question asks for a price and the results give none, give the typical range for that kind of place and area, marked as an estimate, rather than leaving it out.`;

type AgentSearchResult = { id?: unknown; url?: unknown };
type AgentOutputItem = {
  type?: string;
  results?: AgentSearchResult[];
  content?: { type?: string; text?: unknown }[];
};

/** The answer, its sources and usage from an Agent API response. Citations
 *  are the search results' URLs ordered by result id, and the answer's [n]
 *  markers are renumbered to match, so [n] is always citations[n - 1]; a
 *  marker that points at no result is dropped. */
export function readAgentResponse(data: unknown): {
  content: string;
  citations: string[];
  usage?: Record<string, unknown>;
  model: string;
  effort?: string;
} {
  const d = (data ?? {}) as {
    output?: unknown; output_text?: unknown; usage?: Record<string, unknown> | null;
    model?: unknown; effort?: unknown;
  };
  const output: AgentOutputItem[] = Array.isArray(d.output) ? d.output : [];

  const urlById = new Map<number, string>();
  for (const item of output) {
    if (item?.type !== 'search_results' || !Array.isArray(item.results)) continue;
    for (const r of item.results) {
      if (typeof r?.id === 'number' && Number.isInteger(r.id) && typeof r.url === 'string' && r.url && !urlById.has(r.id)) {
        urlById.set(r.id, r.url);
      }
    }
  }
  const ids = [...urlById.keys()].sort((a, b) => a - b);
  const numberFor = new Map(ids.map((id, i) => [id, i + 1]));

  let text = output
    .filter(item => item?.type === 'message' && Array.isArray(item.content))
    .flatMap(item => item.content!)
    .filter(part => typeof part?.text === 'string' && (part.type === undefined || part.type === 'output_text'))
    .map(part => part.text as string)
    .join('');
  if (!text && typeof d.output_text === 'string') text = d.output_text;

  // [12] but not a markdown link's [12](...)
  const content = text.replace(/\[(\d+)\](?!\()/g, (_m, n: string) => {
    const to = numberFor.get(Number(n));
    return to ? `[${to}]` : '';
  });

  return {
    content,
    citations: ids.map(id => urlById.get(id)!),
    usage: d.usage ?? undefined,
    model: typeof d.model === 'string' && d.model ? d.model : PERPLEXITY_EFFORT,
    effort: typeof d.effort === 'string' ? d.effort : undefined,
  };
}

async function runPerplexityQuery(
  query: string,
  apiKey: string,
  label: string,
  opts: { instructions?: string; timeoutMs?: number } = {},
): Promise<
  | { ok: true; value: { content: string; citations: string[]; usage?: Record<string, unknown>; model: string } }
  | { ok: false; retryable: boolean; retryAfterMs?: number }
> {
  try {
    console.log("Perplexity search query:", query);

    const response = await fetch(PERPLEXITY_AGENT_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        effort: PERPLEXITY_EFFORT,
        instructions: opts.instructions ?? RESEARCH_INSTRUCTIONS,
        input: query,
        // Merges into the effort level's own web_search settings (Fast Search
        // stays on): 20 results instead of its default 10, for the breadth above.
        tools: [{ type: 'web_search', max_results: 20 }],
        // Nothing reads a response back later; don't keep it on Perplexity's side.
        store: false,
      }),
      ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
    });

    if (!response.ok) {
      // Include the body: a bare status can't distinguish a revoked key from an
      // exhausted balance from a malformed header, and this failure is silent
      // enough already.
      const errorBody = await response.text().catch(() => '');
      console.error(`Perplexity API error (${label}):`, response.status, errorBody.slice(0, 500));
      // Perplexity does not always send retry-after; when it does, it beats guessing.
      const retryAfter = Number(response.headers.get("retry-after"));
      // A rate limit clears on its own; a 401/400 will not.
      return {
        ok: false,
        retryable: response.status === 429 || response.status >= 500,
        retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 8000)
          : undefined,
      };
    }

    const data = await response.json();
    // A run can fail after the HTTP response started (status "failed", with
    // an error object); an "incomplete" run still carries a usable answer.
    if (data?.status === 'failed' || (data?.error && !Array.isArray(data?.output))) {
      console.error(`Perplexity run failed (${label}):`, JSON.stringify(data?.error ?? data?.status).slice(0, 300));
      return { ok: false, retryable: true };
    }
    if (data?.status && data.status !== 'completed') {
      console.warn(`[research] ${label} ended ${data.status}; using what it wrote`);
    }
    const read = readAgentResponse(data);
    console.log(`[research] ${label}: ${read.effort ?? read.model}, ${read.citations.length} source(s), ${read.content.length} chars`);
    return { ok: true, value: read };
  } catch (error) {
    console.error(`Perplexity search error (${label}):`, error);
    return { ok: false, retryable: true };
  }
}

// ============================================================================
// GOOGLE PLACES DINING BACKBONE
//
// Web research reads editorial coverage, and editorial food coverage is
// dinner-shaped: "where to eat in X" articles rarely name a breakfast café,
// so for destinations whose blogs cover only dinner (Whistler, most resort
// towns) the morning and midday slots went out empty — the roster rules
// correctly refuse to invent names, but the research never supplied any.
// Google Maps has no such bias: it lists every operating café with its live
// rating and review history. So dining names are grounded on Places data
// first, and the web research supplies texture (what to order, whether to
// book, what the room is like) on top.
//
// Fail-soft throughout: a missing key or a failed request returns nothing and
// generation proceeds on web research alone, exactly as before.
// ============================================================================

export type DiningPlace = {
  name: string;
  rating: number;
  ratingCount: number;
  price: string; // "$".."$$$$", or "" when Maps has no price level
  address: string;
  mapsUrl: string;
  wellKnown?: boolean; // set at selection: heavily-trafficked pick vs quieter find
  // Location bills below the tier this mask already pays for, so it is free:
  // it lets the day map pin a meal assigned from this list without a second
  // lookup.
  coords?: { lat: number; lng: number; placeId?: string };
};
export type CityDining = { city: string; meals: Record<string, DiningPlace[]> };

// The form's food & drink ids, as words a Maps text search understands. An id
// with no mapping passes through as-is so free-form values still steer.
const FOOD_PREF_PHRASE: Record<string, string> = {
  local: "serving regional specialties",
  casual: "casual",
  romantic: "romantic",
  family: "family-friendly",
  party: "lively",
};

// One search per meal period plus one that hunts what the traveler could not
// pull up themselves: Maps text relevance matches review language, so asking
// for "underrated" and "hidden gem" surfaces the places reviewers describe
// that way — loved rather than famous. The traveler's food preferences steer
// the dinner search, where they express a kind of evening; breakfast and
// lunch stay broad because a café is a café whatever the trip's vibe.
export const MEAL_GROUPS = ["Breakfast", "Lunch", "Dinner", "Local favorites"] as const;

function buildMealSearches(foodPrefs: string[]): { meal: string; query: (city: string) => string }[] {
  const prefWords = foodPrefs
    .map(p => FOOD_PREF_PHRASE[p.trim().toLowerCase()] ?? p.trim())
    .filter(Boolean)
    .slice(0, 2); // two qualifiers keep the query a phrase, not a word salad
  const dinnerQualifier = prefWords.length ? `${prefWords.join(" and ")} ` : "";
  return [
    { meal: "Breakfast", query: c => `best breakfast cafes and bakeries in ${c}` },
    { meal: "Lunch", query: c => `best casual lunch restaurants in ${c}` },
    { meal: "Dinner", query: c => `best ${dinnerQualifier}dinner restaurants in ${c}` },
    { meal: "Local favorites", query: c => `underrated hidden gem restaurants local favorites in ${c}` },
  ];
}

const PRICE_LEVEL_LABEL: Record<string, string> = {
  PRICE_LEVEL_INEXPENSIVE: "$",
  PRICE_LEVEL_MODERATE: "$$",
  PRICE_LEVEL_EXPENSIVE: "$$$",
  PRICE_LEVEL_VERY_EXPENSIVE: "$$$$",
};

async function placesTextSearch(textQuery: string, apiKey: string): Promise<DiningPlace[]> {
  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.rating,places.userRatingCount,places.priceLevel,places.businessStatus,places.shortFormattedAddress,places.googleMapsUri,places.location",
      },
      // The API's maximum page: the quieter-find pool selects from below the
      // top of the ranking, so the deeper the page, the more there is to find.
      body: JSON.stringify({ textQuery, pageSize: 20 }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.error(`[places] ${response.status} for "${textQuery}": ${body.slice(0, 300)}`);
      return [];
    }
    const data = await response.json();
    type RawPlace = {
      id?: unknown;
      location?: { latitude?: unknown; longitude?: unknown };
      displayName?: { text?: unknown };
      rating?: unknown;
      userRatingCount?: unknown;
      priceLevel?: unknown;
      businessStatus?: unknown;
      shortFormattedAddress?: unknown;
      googleMapsUri?: unknown;
    };
    const places: RawPlace[] = Array.isArray(data.places) ? data.places : [];
    return places
      .filter(p => (p.businessStatus ?? "OPERATIONAL") === "OPERATIONAL")
      .map(p => ({
        name: typeof p.displayName?.text === "string" ? p.displayName.text : "",
        rating: typeof p.rating === "number" ? p.rating : 0,
        ratingCount: typeof p.userRatingCount === "number" ? p.userRatingCount : 0,
        price: PRICE_LEVEL_LABEL[String(p.priceLevel ?? "")] ?? "",
        address: typeof p.shortFormattedAddress === "string" ? p.shortFormattedAddress : "",
        mapsUrl: typeof p.googleMapsUri === "string" ? p.googleMapsUri : "",
        ...(typeof p.location?.latitude === "number" && typeof p.location?.longitude === "number"
          ? {
            coords: {
              lat: p.location.latitude,
              lng: p.location.longitude,
              ...(typeof p.id === "string" ? { placeId: p.id } : {}),
            },
          }
          : {}),
      }))
      .filter(p => p.name);
  } catch (error) {
    console.error(`[places] search failed for "${textQuery}":`, error);
    return [];
  }
}

// The floor keeps out places nobody has vouched for — a 5.0★ with 12 reviews
// is unverified, and a mountain town's real café clears 25 reviews easily.
const MIN_PLACE_RATING = 4.0;
const MIN_PLACE_REVIEWS = 25;

// Selection deliberately does NOT rank by popularity alone. Review volume
// measures how trafficked a place is, not how good it is, and a list sorted
// by it is exactly the result the traveler gets from a two-second Maps
// search — the opposite of a recommendation. Each meal gets two pools: a few
// heavily-trafficked picks as the reliable floor, and as many equally-rated
// quieter finds — the highest-rated places the crowd hasn't got to, least
// reviewed first among equals. The labels travel into the prompt so the model
// can choose the quieter one on purpose when it fits the traveler better.
const WELL_KNOWN_PER_MEAL = 4;
const QUIETER_PER_MEAL = 4;
const QUIETER_MIN_RATING = 4.4;

function pickMealOptions(candidates: DiningPlace[]): DiningPlace[] {
  const eligible = candidates.filter(
    p => p.rating >= MIN_PLACE_RATING && p.ratingCount >= MIN_PLACE_REVIEWS,
  );
  const traffic = (p: DiningPlace) => p.rating * Math.log10(p.ratingCount + 1);
  const wellKnown = [...eligible]
    .sort((a, b) => traffic(b) - traffic(a))
    .slice(0, WELL_KNOWN_PER_MEAL)
    .map(p => ({ ...p, wellKnown: true }));
  const taken = new Set(wellKnown.map(p => p.name));
  const quieter = eligible
    .filter(p => !taken.has(p.name) && p.rating >= QUIETER_MIN_RATING)
    .sort((a, b) => b.rating - a.rating || a.ratingCount - b.ratingCount)
    .slice(0, QUIETER_PER_MEAL)
    .map(p => ({ ...p, wellKnown: false }));
  return [...wellKnown, ...quieter];
}

// Four requests per city; the cap bounds cost on multi-stop trips. Cities
// come ordered as the trip visits them, so the ones cut are the tail stops.
const MAX_PLACES_CITIES = 4;

export async function fetchDiningPlaces(
  cities: string[],
  apiKey: string | undefined,
  foodPrefs: string[],
): Promise<{ dining: CityDining[]; requests: number }> {
  if (!apiKey) {
    console.warn("[places] GOOGLE_PLACES_API_KEY not configured — dining grounds on web research only");
    return { dining: [], requests: 0 };
  }
  if (cities.length === 0) return { dining: [], requests: 0 };

  const searches = buildMealSearches(foodPrefs);
  let requests = 0;
  const dining = await Promise.all(cities.slice(0, MAX_PLACES_CITIES).map(async city => {
    const found: Record<string, DiningPlace[]> = {};
    await Promise.all(searches.map(async ({ meal, query }) => {
      requests++;
      found[meal] = await placesTextSearch(query(city), apiKey);
    }));
    // Groups are selected in MEAL_GROUPS order and a name keeps its first
    // slot: "Local favorites" overlaps the meal searches, and a place listed
    // twice would read as two options where the traveler has one.
    const meals: Record<string, DiningPlace[]> = {};
    const seen = new Set<string>();
    for (const meal of MEAL_GROUPS) {
      const picked = pickMealOptions((found[meal] ?? []).filter(p => !seen.has(p.name)));
      for (const p of picked) seen.add(p.name);
      meals[meal] = picked;
    }
    return { city, meals };
  }));

  return {
    dining: dining.filter(d => Object.values(d.meals).some(m => m.length > 0)),
    requests,
  };
}

// ============================================================================
// READING THE REQUEST AND RESOLVING THE DESTINATION
//
// `themeName` is passed only when one itinerary researches for itself. The
// shared, once-per-batch reading leaves it out: it describes the traveler and
// the trip, which every theme of the batch has in common.
// ============================================================================
export async function readTrip(args: {
  preferences: TripPreferences;
  trip: TripContext;
  themeName?: string;
  // The destination this itinerary's theme was written for: the traveler named
  // none, or asked for this option to go somewhere else, so it outranks the
  // places the trip names. Used as given: the theme's name and tagline describe it, so
  // resolving afresh could land somewhere the title contradicts.
  themeDestination?: string[];
  anthropicKey: string;
  costs: CostTracker;
  timePhase: TimePhase;
  // Told the destination as soon as it is settled, before the request reading
  // finishes: suggest-themes waits on it so the themes name the place the
  // research is about. Its failures are logged, never raised.
  onDestination?: (resolvedCities: string[], destinationWasResolved: boolean) => Promise<void>;
}): Promise<TripReading> {
  const {
    cities, noFlight, departureCity, atmosphere, foodDrink, interests, additionalNotes,
  } = args.preferences;
  const { budgetInfo, flightBudget, durationContext, dateContext, guidedLabel, adventureLabel, travelersLabel, stayBudgetSet, flightBudgetSet, origins } = args.trip;
  const themeVariant = args.themeName ? { name: args.themeName } : undefined;
  const ANTHROPIC_API_KEY = args.anthropicKey;
  const { costs, timePhase } = args;

    // ============================================
    // READING THE REQUEST
    // ============================================
    // What separates a planned trip from a generated one is mostly not the
    // establishment names — it is that someone read the request closely enough
    // to know what this person would find disappointing. That reading has to
    // happen before anything else, because it decides what gets left out, and
    // leaving things out is where taste lives.
    //
    // This pass does not pick sources. An earlier version did, and it was the
    // wrong lever twice over: the model already knows an alpine club beats a
    // tourism board on snowpack, and a directive naming sources competes with
    // the actual question for retrieval. What the model cannot supply on its
    // own is this traveler's standard for a vague word, so that is what is
    // asked for here.
    //
    // Kicked off before destination resolution and awaited after it: this
    // describes the shape of the trip, not the place, so it neither needs the
    // resolved destination nor should wait behind it.
    const sourcePlanPromise: Promise<SourcePlan | null> = timePhase("request_reading", async () => {
      try {
        const strategyPrompt = `Read this travel request the way an experienced human travel planner would before doing any research — not to plan the trip, but to work out what this particular person is actually asking for.

Four things:

1. **What kind of trip is this really?** One concrete sentence. "A first trip abroad with an anxious parent" and "a self-guided traverse by someone who hikes every weekend" produce completely different itineraries to the same destination.

   Judge the whole trip from what they say about the whole trip. A wish tied to one day or one part ("something chill on Sunday", "one big hike", "a fancy last dinner") is about that day, not the trip's pace or character.

2. **Restate their subjective words as tests.** "Off the beaten path", "authentic", "hidden gem", "local", "chill", "romantic", "epic" are useless as search terms — every listicle claims all of them. Say what each would have to mean for a place to qualify on THIS trip, judged relative to the destination rather than in the abstract. Empty array if they used none.

3. **What would make this itinerary feel canned to THIS person?** Name the obvious inclusions that would signal nobody read their request — the specific landmark, the kind of restaurant, the pacing mistake. Be concrete enough that a planner could check a draft against it.

4. **What are they going to no matter what?** Every dated event they mention attending — a wedding, a welcome dinner, a rehearsal, a conference, a concert, a race, a game. One entry per event, with EVERY calendar day it occupies as YYYY-MM-DD ("wedding August 20-21" is two dates; "the 19th" is a date in the trip's month). Take the year from the trip's timing below. period is Morning, Afternoon, Evening or All day, when they said or it is obvious (a dinner is Evening); place only if they named one. Empty array if they mention no dated event — never invent one.

The traveler's request:
- What they described: ${additionalNotes || "Not specified"}
- Places they want to see (never list these as ones to avoid): ${cities?.join("; ") || "none named"}
- Traveling as: ${travelersLabel}
- Atmosphere: ${atmosphere?.join(", ") || "no preference"}
- Interests (ranked): ${interests?.join(" > ") || "no preference"}
- Adventure level: ${adventureLabel || "no preference"}
- Guided vs self-serve: ${guidedLabel}
- Food & drink: ${foodDrink?.join(", ") || "no preference"}
- Budget: ${stayBudgetSet ? `${budgetInfo.label} (${budgetInfo.accommodation})` : "not set"}
- Duration: ${durationContext}
- Timing: ${dateContext}
${themeVariant?.name ? `- Itinerary theme: ${themeVariant.name}` : ""}

Respond with ONLY a JSON object in this shape:
{
  "tripCharacter": "one concrete sentence",
  "interpretations": ["each subjective word restated as a test a place must pass"],
  "avoid": ["specific things that would read as generic to this traveler"],
  "commitments": [{ "name": "a few words", "dates": ["YYYY-MM-DD"], "period": "Evening", "place": "optional" }]
}

Worked example, for "hut to hut, no driving, want to get away from the crowds" — six days, self-guided, active:
{
  "tripCharacter": "A self-guided six-day mountain traverse sleeping in huts, by someone fit enough to carry a pack who is specifically trying to get away from day-trip crowds.",
  "interpretations": ["'Away from the crowds' here means huts and valleys the cable-car day-trippers cannot reach on foot in an afternoon — not simply places less famous than the headline peak. A place qualifies if reaching it costs a half day of walking, or a connection the tour buses do not run."],
  "avoid": ["The photographed viewpoint ten minutes from a cable car station — it is the most crowded spot in the range and its presence would prove nobody read the request.", "A rest day parked in a resort town; this traveler wants the walking, not the shopping street.", "Restaurants in valley towns the route never descends into."],
  "commitments": []
}

No explanation. Just the JSON object.`;

        const strategyResponse = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": ANTHROPIC_API_KEY,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ...HAIKU_REQUEST,
            messages: [{ role: "user", content: strategyPrompt }],
            // Seven topic directives plus the interpretations run long.
            // Haiku 5.5 counts ~30% more tokens for the same text than 4.5,
            // which this cap (1200) was sized for.
            // +240 for the commitments list.
            max_tokens: 1800,
          }),
        });

        if (!strategyResponse.ok) {
          console.error("Source strategy pass failed:", strategyResponse.status);
          return null;
        }

        const strategyData = await strategyResponse.json();
        costs.addAnthropic("request_reading", HAIKU_REQUEST.model, strategyData.usage);
        const raw = responseText(strategyData).trim();
        const parsed = JSON.parse(raw.replace(/```[a-z]*\n?/gi, "").trim());

        // Clamp before this reaches a query: the directives are concatenated
        // into every Perplexity prompt, and a runaway generation here would
        // bury the actual question underneath its own sourcing advice.
        const clamp = (s: unknown, max: number) =>
          typeof s === "string" && s.trim() ? s.trim().slice(0, max) : undefined;

        const strList = (v: unknown, max: number, cap: number) =>
          Array.isArray(v) ? v.map((i: unknown) => clamp(i, max)).filter(Boolean).slice(0, cap) as string[] : [];

        const plan: SourcePlan = {
          tripCharacter: clamp(parsed?.tripCharacter, 300),
          interpretations: strList(parsed?.interpretations, 500, 4),
          avoid: strList(parsed?.avoid, 300, 5),
          commitments: parseCommitments(parsed?.commitments),
        };
        console.log("Request reading:", JSON.stringify(plan, null, 2));
        return plan;
      } catch (err) {
        console.error("Source strategy pass failed — using baseline sourcing only:", err);
        return null;
      }
    });

    // ============================================
    // DESTINATION RESOLUTION PASS
    // When no explicit city is given, ask Claude Haiku to pick the best
    // match before Perplexity runs, so all research is destination-specific.
    // ============================================
    const eventPlace = args.preferences.eventPlace;
    let resolvedCities: string[] = withEventPlace([...(cities ?? [])], eventPlace);
    let destinationWasResolved = false;

    // A theme's destination was AI-picked too: one in an advisory country
    // (from an old client, or one that slipped past suggest-themes) is
    // dropped, and the destination is resolved afresh below. On a trip that
    // names its places, the option goes elsewhere because the traveler asked,
    // and suggest-themes has already refused what they didn't.
    let themeDestination = (args.themeDestination ?? []).filter(d => d.trim());
    if (resolvedCities.length === 0 && advisoryCountries(themeDestination).length > 0) {
      console.warn("[advisory] ignoring theme destination under a do-not-travel advisory:", themeDestination);
      themeDestination = [];
    }
    if (themeDestination.length > 0) {
      resolvedCities = themeDestination;
      destinationWasResolved = true;
      console.log("Using the theme's destination:", resolvedCities);
    } else if (resolvedCities.length === 0) {
      console.log("No explicit cities — resolving destination from preferences...");
      try {
        const resolutionPrompt = `You are a travel destination expert. Based on the traveler's preferences below, choose 1-2 destinations that best fit. Be decisive and concrete — a place a traveler can actually plan around, never a continent or a vague area like "Southeast Asia".

Pick the unit that matches how the trip actually moves:
- A trip based in one place is a city: "Chiang Mai, Thailand".
- A trip that moves through an area — a road trip, a thru-hike, a hut-to-hut trek, island hopping, a wine route — is the region plus the anchor towns that bound it: "Dolomites, Italy (Cortina d'Ampezzo to Ortisei)". Naming only the gateway city would send the research to the wrong place, because the trip happens between the towns, not in one of them.

${themeVariant?.name ? `This itinerary's theme is "${themeVariant.name}". The destination must be one that theme describes — if the theme names or evokes a place, choose that place.

` : ""}Preferences:
- What they described: ${additionalNotes || "Not specified"}
- Traveling as: ${travelersLabel}
- Atmosphere: ${atmosphere?.join(", ") || "no preference"}
- Interests: ${interests?.join(", ") || "no preference"}
- Adventure level: ${adventureLabel || "Active"}
- Food preferences: ${foodDrink?.join(", ") || "no preference"}
- Accommodation budget: ${stayBudgetSet ? `${budgetInfo.label} (${budgetInfo.accommodation})` : "not set (mid-range)"}
- Flight budget: ${noFlight ? "no flight needed (local/ground trip)" : flightBudgetSet ? flightBudget + " round trip" : "not set"}
- Departing from: ${origins.length > 1 ? `${origins.join("; ")} (the party flies in from all of these, so the destination must suit every one)` : departureCity || "unknown"}
- Travel timing: ${dateContext}
- Duration: ${durationContext}

${eventPlace ? `${eventPlaceRule(eventPlace)} Answer with where the free days go; ${eventPlace} is added for you.

` : ""}${ADVISORY_RULE}

Respond with ONLY a JSON array of 1-2 destination strings. Examples:
["Lisbon, Portugal"]
["Chiang Mai, Thailand", "Bangkok, Thailand"]
["Dolomites, Italy (Cortina d'Ampezzo to Ortisei)"]
["Kii Peninsula, Japan (Kumano Kodo, Tanabe to Nachi)"]

No explanation. Just the JSON array.`;

        // At most two asks: a pick in a do-not-travel country is refused,
        // named back to the model, and asked for again.
        let refused: string[] = [];
        for (let attempt = 0; attempt < 2 && !destinationWasResolved; attempt++) {
          const prompt = refused.length === 0 ? resolutionPrompt : `${resolutionPrompt}

You already suggested ${refused.join(" and ")}, which is under a government do-not-travel advisory. Choose somewhere else.`;
          const resolutionResponse = await timePhase(attempt === 0 ? "destination_resolution" : "destination_resolution_retry", () =>
            fetch("https://api.anthropic.com/v1/messages", {
              method: "POST",
              headers: {
                "x-api-key": ANTHROPIC_API_KEY,
                "anthropic-version": "2023-06-01",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                ...HAIKU_REQUEST,
                messages: [{ role: "user", content: prompt }],
                // Region answers carry their anchor towns, so they run longer than a bare city name.
                // 260 is the old 200 plus Haiku 5.5's ~30% larger token count.
                max_tokens: 260,
              }),
            }));
          if (!resolutionResponse.ok) break;

          const resolutionData = await resolutionResponse.json();
          costs.addAnthropic("destination_resolution", HAIKU_REQUEST.model, resolutionData.usage);
          const resolutionText = responseText(resolutionData).trim();
          // The array is read out of whatever surrounds it: a sentence about
          // the places it avoided, or code fences, used to fail the parse and
          // leave the trip with no destination.
          const parsed = parseDestinationList(resolutionText);
          if (!parsed) {
            console.warn("[resolve] no destination list in the answer:", resolutionText.slice(0, 300));
            break;
          }
          const picked = parsed.filter((d: unknown): d is string => typeof d === "string");
          const blocked = picked.filter(d => advisoryCountries([d]).length > 0);
          const allowed = picked.filter(d => !blocked.includes(d));
          if (blocked.length > 0) {
            console.warn("[advisory] refused resolved destination(s):", blocked);
            refused = [...refused, ...blocked];
          }
          if (allowed.length > 0) {
            resolvedCities = withEventPlace(allowed, eventPlace);
            destinationWasResolved = true;
            console.log("Resolved destinations:", resolvedCities);
          }
        }
      } catch (err) {
        console.error("Destination resolution failed — proceeding without explicit cities:", err);
      }
    }

    if (args.onDestination) {
      try {
        await args.onDestination(resolvedCities, destinationWasResolved);
      } catch (err) {
        console.error("Reporting the resolved destination failed:", err);
      }
    }

    return { resolvedCities, destinationWasResolved, sourcePlan: await sourcePlanPromise };
}

// ============================================================================
// THE RESEARCH QUESTIONS
// ============================================================================
export function buildQuerySpecs(args: {
  preferences: TripPreferences;
  trip: TripContext;
  reading: TripReading;
  themeName?: string;
}): QuerySpec[] {
  const {
    interests, foodDrink, additionalNotes, durationDays, startDate, endDate, targetMonth, noFlight, departureCity,
  } = args.preferences;
  const { budgetInfo, origins } = args.trip;
  const { resolvedCities, sourcePlan } = args.reading;
  const themeVariant = args.themeName ? { name: args.themeName } : undefined;

    const destinationStr = resolvedCities.length > 0 ? resolvedCities.join(', ') : 'popular travel destinations';
    const interestsStr = interests?.length > 0 ? interests.join(', ') : 'general sightseeing';
    const foodStr = foodDrink?.length > 0 ? foodDrink.join(', ') : 'local cuisine';
    const themeStr = themeVariant?.name || '';
    const currentYear = new Date().getFullYear();

    // The traveler's own words are usually the most specific thing in the
    // request ("hut to hut", "no driving", "travelling with a toddler"). They
    // used to reach only the final prompt, so the research never saw the trip
    // the user actually described.
    const tripNotes = (additionalNotes ?? '').trim().slice(0, 500);
    const notesClause = tripNotes
      ? ` The traveler describes the trip as: "${tripNotes}". Prioritise recommendations that fit that description.`
      : '';

    // Determine trip length for context-aware queries
    const tripDaysNum = durationDays || 7;

    // Which sources are worth reading is something the model already knows; an
    // instruction naming them mostly competes with the question for retrieval,
    // and an earlier version of this ran longer than the questions it was
    // attached to. What the model will not volunteer is where a given number
    // came from — unasked, a departure time arrives with no way to tell the
    // operator's timetable from a blog post six years stale. That is a
    // reporting contract, not knowledge, so it is stated, kept to one sentence,
    // and attached only to the topics carrying facts that expire.
    const SOURCING_CONTRACT = ` For any schedule, fare, fee, permit or opening window, name the operator or authority it came from, and say so when recent first-hand accounts contradict it. Flag anything you found in only one place.`;
    const factualTopics = new Set(['nearbyAndTransport', 'seasonal', 'planning', 'flights']);
    const sourceClause = (key: string) => (factualTopics.has(key) ? SOURCING_CONTRACT : '');

    // Vague words the traveler used, restated as tests. Injected where taste
    // decides the answer — asking a search engine for "hidden gems" returns the
    // pages that call themselves that, which is the opposite of the request.
    const interpretationClause = sourcePlan?.interpretations?.length
      ? ` Apply the following as tests a place must pass, not as phrases to match: ${sourcePlan.interpretations.join(" ")}`
      : "";

    // A group of six needs a different answer than a couple to "where to
    // stay", "where to eat" and "how to get around", so those questions say
    // how many are going. Solo and couple need no clause.
    const party = partyFor(args.preferences.travelers, args.preferences.groupSize);
    const groupN = party && party.size > 2 ? party.size : 0;
    const groupWho = !party || !groupN ? '' : party.kind === 'family' ? `a family of ${groupN} with kids` : `a group of ${groupN} friends`;
    const groupClause = (key: string) => {
      if (!groupN || !party) return '';
      switch (key) {
        case 'activities': return ` This is for ${groupWho}: note where group or private pricing beats per-head tickets, and any group size limits.`;
        case 'restaurants': return ` This is for ${groupWho}: say which places can seat ${groupN} together and which need a group booking.`;
        case 'accommodation': return ` This is for ${groupWho}, needing about ${party.bedrooms} bedrooms: favour places that sleep all ${groupN} together — apartments, houses, villas${party.kind === 'family' ? ', family rooms and suites' : ', or several rooms in one hotel'} — and give the nightly rate for the whole group as well as per person.`;
        case 'nearbyAndTransport': return ` There are ${groupN} travelling, so say what moving ${groupN} people costs and whether they fit one taxi or car or need a van or two.`;
        default: return '';
      }
    };

    // Keyed so a conditional query can be added without shifting the indices
    // the context block reads from.
    const searchSpecs: { key: string; query: string }[] = [
      // Activities and things to do. Asked for texture rather than a ranking:
      // "best things to do in X" is the query the listicle was written to
      // answer, and it returns the listicle no matter what sources are
      // preferred. What a day is actually like is what an itinerary is built
      // from, and what is overrated is as useful as what is good.
      {
        key: 'activities',
        query: `What is genuinely worth doing in ${destinationStr} for ${interestsStr} travelers, and what is each one actually like to do? For every recommendation: the specific name, what makes it worth the time, the time of day it is best and why, how long it realistically takes including getting there, and what it costs. Then cover two more things: what is overrated here and what people who know the place do instead, and which areas reward an unstructured hour on foot and what you would actually come across in them.${themeStr ? ` Weight this toward ${themeStr}.` : ''} ${budgetInfo.label} budget.${notesClause} Judge how well-trodden something is relative to ${destinationStr} itself — what people who know this place consider the tourist trail — not by how famous it is to an outsider.${interpretationClause}${activityLevelClause(args.preferences.adventureLevel, args.preferences.activityLevel)}${groupClause('activities')}${sourceClause('activities')}`,
      },

      // Restaurants and food scene — emphasise currently operating
      {
        key: 'restaurants',
        query: `Where should someone actually eat in ${destinationStr} for ${foodStr}, confirmed still open and trading as of ${currentYear}? Exclude anything closed, temporarily closed, or of uncertain operating status. For each: the name, the neighborhood, what to order there, what a meal costs, what the room and the crowd are like and which kind of evening it suits, and whether it needs booking and how far ahead. Cover the whole range a traveler on this trip would really use across a week — the everyday place that is good every time and the one worth dressing up for — not a ranked list of the same destination restaurants. Cover ALL THREE MEALS, not only dinner: name the breakfast and coffee places — cafés, bakeries, brunch spots — and the casual lunch stops, as well as the dinner rooms. An itinerary needs somewhere real to eat every morning and midday, and dinner-only coverage cannot fill those slots. ${budgetInfo.label} budget.${tripNotes ? ` The traveler describes the trip as: "${tripNotes}" — if this trip spends nights somewhere without restaurants nearby (a mountain hut, a lodge, a remote village, a boat), say so and name where meals are actually eaten there instead.` : ''}${interpretationClause}${groupClause('restaurants')}${sourceClause('restaurants')}`,
      },

      // Where to sleep, in whatever form this trip actually needs
      {
        key: 'accommodation',
        query: `Where should someone stay in ${destinationStr} at ${budgetInfo.label} level, ${budgetInfo.accommodation}? ${startDate && endDate ? `For dates: check-in ${startDate}, check-out ${endDate}.` : targetMonth ? `For travel in ${targetMonth}.` : ''} For each hotel or guesthouse: the specific name, the nightly rate, exactly where it sits and what that means for getting around, what it is actually like to stay there, what the immediate area is like in the evening, and what a night includes. Then cover vacation rentals — whole apartments and houses of the kind listed on Airbnb and VRBO: which neighborhoods have them and suit a visitor, what a whole place there typically costs per night at this budget, how that compares with the hotels, and whether a rental is the better choice for this trip (a kitchen, more space for a group or family, a longer stay in one place) or a poor one (local short-let restrictions, one-night stops, places where rentals are scarce). Describe rentals by neighborhood and kind of place, not by individual listing — listings change too often to recommend by name. Finally, safety: is each neighborhood you named safe for a visitor, including walking back to it after dark, and which areas of ${destinationStr} have a reputation for crime, street harassment or feeling unsafe at night and should not be chosen as a base — even where they look central or cheap on a map? Say where that reputation comes from (government travel advice, local reporting, recent traveler accounts).${tripNotes ?` The traveler describes the trip as: "${tripNotes}" — include the kinds of lodging this trip actually requires (for example mountain huts or refuges, guesthouses, campsites, lodges, hostels, ryokan), not only conventional hotels, and note how each is booked and what a night includes such as half board.` : ''}${interpretationClause}${groupClause('accommodation')}${sourceClause('accommodation')}`,
      },

      // Where the trip goes and how it moves. Deliberately not branched on
      // whether the destination is one city: a region resolves to a single
      // string too, and the old branch then asked what to visit *outside* an
      // area the whole trip happens inside. One question covers both shapes.
      {
        key: 'nearbyAndTransport',
        query: `For a ${tripDaysNum}-day trip in ${destinationStr}: which places should the itinerary actually include, how do you travel between them (trains, buses, cable cars, ferries, driving — with prices and journey times), and how many days does each deserve? If this is a single city, cover what is worth leaving it for as day trips or overnight stops. If it is a region or a route, cover how to move between its towns and valleys, which city its flights, trains or roads all run through so that a trip has to pass back through it, what order of places experienced planners recommend and why, and whether it works better as a base with day trips or as a point-to-point traverse. For each move, say what it actually costs in usable hours once you count getting to the station and waiting for the connection, and whether it is worth doing at all for a stay that short.${notesClause}${groupClause('nearbyAndTransport')}${sourceClause('nearbyAndTransport')}`,
      },

      // Seasonal & practical information
      {
        key: 'seasonal',
        query: `${destinationStr} travel in ${targetMonth || 'the travel season'}. Include weather, peak vs off-season pricing, festivals or events, crowd levels, and any seasonal closures.${notesClause}${sourceClause('seasonal')}`,
      },

      // Planning, booking windows, access rules, conditions and required skill.
      // These are the details that decide whether a trip is possible at all,
      // and none of the queries above ask about them.
      {
        key: 'planning',
        query: `Practical planning for a ${tripDaysNum}-day trip in ${destinationStr}${targetMonth ? ` in ${targetMonth}` : ''}${tripNotes ? `, described by the traveler as: "${tripNotes}"` : ''}. Answer each of these specifically for ${currentYear}: (1) How far in advance do the places to stay need to be booked, and how is each one booked — online, by email, deposit required, cash only? (2) What permits, reservations, entry fees, timed-entry slots, or vehicle and access restrictions apply, and how are they obtained? (3) What conditions, closures, or seasonal limits affect this trip, and what is the usable window? (4) What fitness or skill level, equipment, and guiding does it require, and where locally can equipment be rented or a guide hired, at what price? (5) What do first-time visitors not know that decides whether the plan works? Give the altitude in metres of each town people sleep in and of the highest outings, if any are above 2,000 m, and where people sleep first to adjust; vaccines or malaria tablets advised, and by whom; any current government travel warning for places on the route; and which boats, trains, markets or sites only run at certain hours or on certain days.${sourceClause('planning')}`,
      },
    ];

    // Flight estimates (conditional)
    if (!noFlight && departureCity) {
      // A party flying in from several places asks about each origin
      const from = origins.length > 1 ? `each of ${origins.join('; ')} (answer for every one of them)` : departureCity;
      searchSpecs.push({
        key: 'flights',
        query: `Flights from ${from} to ${destinationStr} in ${targetMonth || 'upcoming months'}. Which airports actually serve this destination — if it is a region rather than a city, name the realistic gateway airports and how far each is from it by road or rail. Include typical price ranges, best airlines, flight duration, and whether nonstop options exist.${sourceClause('flights')}`,
      });
    }

    return searchSpecs;
}

// ============================================================================
// RUNNING THE SEARCHES
// ============================================================================
  // Run the searches in parallel, but stagger the launches. Firing all six at
  // the same instant is what tripped Perplexity's rate limit — five came back
  // 429 in milliseconds, so the itinerary was built on one search out of six.
  // The ramp has to be wide enough that the FIRST attempt lands. 180ms apart
  // put all seven inside ~1.3s and everything 429'd; 700ms got every search
  // through, but only by retrying — the phase went from 11.9s to 34.7s, and
  // all of that was backoff. Retrying past a rate limit is far more expensive
  // than simply not tripping it, so the ramp is wider than feels necessary.
  // Watch for `[research] ... retrying` in the logs: none means this is right.
//
// `staggerSlot` shifts this call's ramp later. research-trip starts at slot 1
// because slot 0 belongs to the activities query each generate-itinerary call
// fires against the same Perplexity key at about the same moment.
export async function runResearch(args: {
  specs: QuerySpec[];
  resolvedCities: string[];
  foodPrefs: string[];
  perplexityKey: string;
  // Places dining is batch-wide, so only the call that owns the shared
  // research fetches it.
  includePlaces: boolean;
  placesKey: string | undefined;
  costs: CostTracker;
  timePhase: TimePhase;
  staggerSlot?: number;
}): Promise<{ research: Record<string, ResearchResult>; placesDining: CityDining[] }> {
  const { specs, costs, timePhase } = args;
  const slot = args.staggerSlot ?? 0;
  console.log(`Executing ${specs.length} Perplexity research queries...`);
  // Places runs alongside the web research: it answers from a different
  // corpus (the live Maps database) and shares no rate limit with
  // Perplexity, so the two phases overlap instead of stacking.
  const placesPromise = args.includePlaces
    ? timePhase("places_dining", () => fetchDiningPlaces(diningTowns(args.resolvedCities), args.placesKey, args.foodPrefs))
    : Promise.resolve({ dining: [] as CityDining[], requests: 0 });
  const results = await timePhase("perplexity_research", () =>
    Promise.all(specs.map(async (spec, i) => {
      const delay = (i + slot) * PERPLEXITY_STAGGER_MS;
      if (delay > 0) await new Promise(r => setTimeout(r, delay));
      return searchWithPerplexity(spec.query, args.perplexityKey, spec.key).then(r => {
        if (r.usage) costs.addPerplexity(`research_${spec.key}`, r.model ?? "openai/gpt-6-luna", r.usage);
        return r;
      });
    })));
  const { dining: placesDining, requests: placesRequests } = await placesPromise;
  costs.addGooglePlaces("places_dining", placesRequests);
  if (args.includePlaces) {
    console.log("[research] places dining: " + JSON.stringify(
      placesDining.map(d => ({
        city: d.city,
        ...Object.fromEntries(Object.entries(d.meals).map(([meal, ps]) => [meal, ps.length])),
      }))));
  }

  const research: Record<string, ResearchResult> = {};
  specs.forEach((spec, i) => { research[spec.key] = { content: results[i].content, citations: results[i].citations }; });
  return { research, placesDining };
}

// ============================================================================
// READING STORED RESEARCH BACK
//
// trip_research rows are written only by research-trip with the service role,
// but they are still checked for shape before the prompt treats them as
// ground truth: a malformed row falls back to researching from scratch.
// ============================================================================
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

export function parseTripReading(v: unknown): TripReading | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.resolvedCities) || typeof o.destinationWasResolved !== "boolean") return null;
  const p = o.sourcePlan as Record<string, unknown> | null | undefined;
  const sourcePlan: SourcePlan | null = p && typeof p === "object"
    ? {
      tripCharacter: typeof p.tripCharacter === "string" ? p.tripCharacter : undefined,
      interpretations: strings(p.interpretations),
      avoid: strings(p.avoid),
      ...(Array.isArray(p.commitments) ? { commitments: parseCommitments(p.commitments) } : {}),
    }
    : null;
  return {
    resolvedCities: strings(o.resolvedCities),
    destinationWasResolved: o.destinationWasResolved,
    sourcePlan,
  };
}

export function parseSharedResearch(v: unknown): SharedResearch | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!o.research || typeof o.research !== "object" || !Array.isArray(o.placesDining)) return null;
  const research: Record<string, ResearchResult> = {};
  for (const [key, r] of Object.entries(o.research as Record<string, unknown>)) {
    if (key === THEME_SPECIFIC_KEY || !r || typeof r !== "object") continue;
    const rr = r as Record<string, unknown>;
    research[key] = {
      content: typeof rr.content === "string" ? rr.content : "",
      citations: strings(rr.citations),
    };
  }
  const placesDining = (o.placesDining as unknown[]).filter((d): d is CityDining =>
    !!d && typeof d === "object" && typeof (d as CityDining).city === "string" &&
    !!(d as CityDining).meals && typeof (d as CityDining).meals === "object");
  return { research, placesDining };
}

// ============================================================================
// WAITING FOR A BATCH'S SHARED RESEARCH
//
// research-trip writes its row in stages: `pending` the moment it starts,
// `reading` once the destination is resolved, `ready` once every batch-wide
// search is back, or `error`. A variant needs the reading before it can ask
// its own activities question, and the rest only when it builds the prompt,
// so it waits for the two separately and runs its own query in between.
//
// Every wait has a way out that ends in the variant researching the trip
// itself, so a slow or broken research-trip costs time, never the itinerary.
// The limits are sized to the shared pass (~20s measured for the same
// searches when one variant ran them all), with headroom for rate-limit
// retries.
// ============================================================================
export type TripResearchRow = {
  status: string;
  batch_id: string | null;
  created_at: string;
  reading: unknown;
  research: unknown;
};

// undefined: no row yet. null: the row is unusable or the lookup failed.
export type TripResearchLookup = () => Promise<TripResearchRow | null | undefined>;

export const RESEARCH_WAIT = {
  pollMs: 500,
  // research-trip inserts its row before doing anything else, so a row that
  // still does not exist after this long belongs to a call that never started.
  startGraceMs: 5_000,
  readingTimeoutMs: 20_000,
  // research-trip's searches take up to ~40s (six queries started 1.5s apart,
  // each up to ~28s), more with a rate-limit retry. Giving up here makes the
  // variant run every search again, which is slower than waiting; a failed
  // research-trip marks its row as an error, which ends the wait at once.
  // Not longer: a research-trip that dies without saying so costs this whole
  // wait, then a full re-run, inside the same 150s request.
  readyTimeoutMs: 60_000,
  // Variants opened much later still reuse the batch's research; past this
  // it is stale enough (closures, prices) to research again.
  maxAgeMs: 12 * 60 * 60 * 1000,
};
export type ResearchWaitLimits = typeof RESEARCH_WAIT;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// A row worth waiting on, or null when the variant should stop waiting.
function usableRow(row: TripResearchRow, limits: ResearchWaitLimits): TripResearchRow | null {
  if (row.status === "error") return null;
  if (Date.now() - new Date(row.created_at).getTime() > limits.maxAgeMs) {
    console.warn("[research] shared research is stale — researching afresh");
    return null;
  }
  return row;
}

export async function waitForTripReading(
  lookup: TripResearchLookup,
  batchId: string | null,
  limits: ResearchWaitLimits = RESEARCH_WAIT,
): Promise<TripReading | null> {
  const start = Date.now();
  while (Date.now() - start < limits.readingTimeoutMs) {
    const found = await lookup();
    if (found === null) break;
    if (found === undefined) {
      if (Date.now() - start > limits.startGraceMs) {
        console.warn("[research] no shared research row — researching this variant directly");
        return null;
      }
    } else {
      const row = usableRow(found, limits);
      if (!row) break;
      // The id comes from the client; it should only ever name its own batch.
      if (batchId && row.batch_id && row.batch_id !== batchId) {
        console.warn("[research] shared research belongs to another batch — ignoring it");
        return null;
      }
      if (row.status === "reading" || row.status === "ready") {
        const reading = parseTripReading(row.reading);
        if (reading) return reading;
        break;
      }
    }
    await sleep(limits.pollMs);
  }
  console.warn("[research] shared reading unavailable — researching this variant directly");
  return null;
}

export async function waitForTripResearch(
  lookup: TripResearchLookup,
  limits: ResearchWaitLimits = RESEARCH_WAIT,
): Promise<SharedResearch | null> {
  const start = Date.now();
  while (Date.now() - start < limits.readyTimeoutMs) {
    const found = await lookup();
    const row = found ? usableRow(found, limits) : null;
    if (!row) return null;
    if (row.status === "ready") return parseSharedResearch(row.research);
    await sleep(limits.pollMs);
  }
  console.warn(`[research] shared research not ready after ${limits.readyTimeoutMs}ms`);
  return null;
}

// ============================================================================
// WAITING FOR THE BATCH'S DESTINATION (suggest-themes)
//
// When the traveler names no destination, each theme is set in its own place
// (see _shared/themes.ts). suggest-themes runs alongside research-trip and
// waits for the destination it resolves, so the first theme can be set there
// and its itinerary, generated up front, reuses the batch's research. Before
// this, themes were invented with no idea where the research was going, and
// a "Patagonian Wilderness Hike" came out as an itinerary of Oaxaca.
//
// research-trip stores `destinations` the moment the destination is resolved,
// while the row is still `pending`, so this waits on one Haiku call rather
// than the whole request reading. Every way out returns null and the themes
// are suggested without a destination, as before.
// ============================================================================
export type DestinationRow = {
  status: string;
  created_at: string;
  destinations: string[] | null;
};

export type DestinationLookup = () => Promise<DestinationRow | null | undefined>;

export const DESTINATION_WAIT = {
  pollMs: 300,
  startGraceMs: 5_000,
  timeoutMs: 15_000,
  maxAgeMs: RESEARCH_WAIT.maxAgeMs,
};
export type DestinationWaitLimits = typeof DESTINATION_WAIT;

export async function waitForResolvedDestination(
  lookup: DestinationLookup,
  limits: DestinationWaitLimits = DESTINATION_WAIT,
): Promise<string[] | null> {
  const start = Date.now();
  while (Date.now() - start < limits.timeoutMs) {
    const row = await lookup();
    if (row === null) return null;
    if (row === undefined) {
      if (Date.now() - start > limits.startGraceMs) return null;
    } else {
      if (row.status === "error") return null;
      if (Date.now() - new Date(row.created_at).getTime() > limits.maxAgeMs) return null;
      const destinations = (row.destinations ?? []).filter(d => typeof d === "string" && d.trim());
      if (destinations.length > 0) return destinations;
      // Past `pending` with nothing stored: resolution failed, and the
      // variants will resolve their own destinations from their themes.
      if (row.status === "reading" || row.status === "ready") return null;
    }
    await sleep(limits.pollMs);
  }
  console.warn(`[research] no destination after ${limits.timeoutMs}ms — suggesting themes without one`);
  return null;
}

// Whether two destination lists name the same trip. suggest-themes copies the
// batch's resolved destination into the theme set there verbatim, so this is
// a guard against mismatches rather than fuzzy matching.
export function sameDestination(a: string[], b: string[]): boolean {
  const norm = (xs: string[]) => xs.map(x => x.trim().toLowerCase()).filter(Boolean).join("|");
  return norm(a) === norm(b);
}

// The first JSON array of strings in a model's answer, or null.
export function parseDestinationList(text: string): string[] | null {
  for (const match of text.matchAll(/\[[^\[\]]*\]/g)) {
    try {
      const parsed = JSON.parse(match[0]);
      if (Array.isArray(parsed)) {
        const list = parsed.filter((d: unknown): d is string => typeof d === "string" && d.trim().length > 0);
        if (list.length > 0) return list;
      }
    } catch { /* not this one */ }
  }
  return null;
}
