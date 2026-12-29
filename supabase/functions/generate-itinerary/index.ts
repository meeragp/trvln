import { listedPlacesRule, savedPostsSection } from "../_shared/savedPosts.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { themeContextFor } from "../_shared/themes.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { PreferencesSchema, describeTrip, departureLineFor, flightBudgetText, NO_BUDGET_RULE, stayBudgetText } from "../_shared/tripPreferences.ts";
import {
  buildQuerySpecs,
  type CityDining,
  type DiningPlace,
  MEAL_GROUPS,
  readTrip,
  type ResearchResult,
  runResearch,
  type SharedResearch,
  THEME_SPECIFIC_KEY,
  type TripReading,
  type TripResearchRow,
  sameDestination,
  waitForTripReading,
  waitForTripResearch,
} from "../_shared/research.ts";
import { geocodeDays, knownPlaceCoords } from "../_shared/geocode.ts";
import { checkStaySafety, describeChanges } from "../_shared/staySafety.ts";
import { handleCreateCheckoutSession, handleConfirmCheckout, handleStripeWebhook } from "../_shared/stripeHttp.ts";
import { completeTripDetails, missingFields, settleBy, settleWithBackup } from "../_shared/tripDetails.ts";
import { applyLiveFares, fareProviderFromEnv, faresForPrompt, fareWindow, type LiveFares, liveFares } from "../_shared/flightFares.ts";
import { activityPlanRule, activityReviewCheck } from "../_shared/activityLevel.ts";
import { dedupeAnchors, dropOutingParts, reconcileStayNights, type PlanStay } from "../_shared/planChecks.ts";
import { withoutEmptyParts } from "../_shared/tripNotes.ts";
import { askedOf, askedProblems, leftOutNotes, placesLost, withoutLeftOutRepeats } from "../_shared/askedPlaces.ts";
import { altitudeNote, applyRouteFix, checkRoute, renumberDays, type RouteDay } from "../_shared/routeChecks.ts";
import { calendarBlock, commitmentKeeper, pinCommitments, placeCommitments, tripCalendar, tripDayCount } from "../_shared/commitments.ts";
import { readAnthropicStream } from "../_shared/anthropicStream.ts";
import { TRAVELER_VOICE_RULE } from "../_shared/planningTalk.ts";
import { HAIKU_REQUEST, responseText, scaleTokens, sonnetModel, sonnetProfile } from "../_shared/anthropic.ts";
// deploy-v3

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Service-role client for persisting job results. SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY are injected into every edge function by Supabase.
const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

// Resolve the caller from the Authorization header when it carries a user
// access token. verify_jwt stays off for this function (signed-out previews
// are allowed), so an absent, anon-key, or invalid token yields null rather
// than an error.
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

// Input validation schemas (PreferencesSchema is shared with research-trip)
const ThemeVariantSchema = z.object({
  id: z.string().max(100),
  name: z.string().max(200),
  emoji: z.string().max(10),
  // Set by suggest-themes when the traveler named no destination (each theme
  // is its own trip somewhere), or asked for this option to go somewhere other
  // than the places the trip names. Either way, this is where it goes.
  destination: z.array(z.string().max(200)).max(3).optional(),
  // What its card says, and how suggest-themes built it to differ from the
  // other options (see _shared/themes.ts). Absent from older clients.
  tagline: z.string().max(500).optional(),
  shape: z.string().max(500).optional(),
  // What the traveler asked of this option before it was written, from the
  // results screen ("less driving", "skip the volcano hike").
  note: z.string().max(500).optional(),
}).optional();

const RequestSchema = z.object({
  // Optional only for resume requests (completeBatchId) — a normal generation
  // without preferences is rejected in the handler.
  preferences: PreferencesSchema.optional(),
  themeVariant: ThemeVariantSchema,
  // The trip's other options, so this one doesn't repeat what defines them.
  otherThemes: z.array(z.object({
    name: z.string().max(200),
    destination: z.array(z.string().max(200)).max(3).optional(),
    tagline: z.string().max(500).optional(),
    shape: z.string().max(500).optional(),
  })).max(12).default([]),
  // Optional: when provided, the finished itinerary is persisted so a
  // backgrounded/reloaded tab can reconnect and fetch the completed result.
  jobId: z.string().uuid().optional(),
  batchId: z.string().uuid().optional(),
  // Resume-on-unlock: finish the locked days of an already-entitled batch's
  // job. Mutually exclusive with a normal generation.
  completeBatchId: z.string().uuid().optional(),
  // The batch's shared research, being written by research-trip. Absent from
  // older clients and after a reload, in which case this request researches
  // the trip itself.
  researchId: z.string().uuid().optional(),
});

// ── Shared batch research ────────────────────────────────────────────────────
// research-trip's stored research is waited on through _shared/research.ts;
// this is just the row lookup. undefined: no row yet. null: unusable, or the
// lookup failed (e.g. the trip_research migration has not been applied) —
// either way the variant stops waiting and researches for itself.
async function lookupTripResearch(researchId: string): Promise<TripResearchRow | null | undefined> {
  const { data, error } = await supabaseAdmin
    .from("trip_research")
    .select("status, batch_id, created_at, reading, research")
    .eq("id", researchId)
    .maybeSingle();
  if (error) {
    console.error("[research] reading trip_research failed:", error.message);
    return null;
  }
  return (data as TripResearchRow | null) ?? undefined;
}

// ── Preview gating ───────────────────────────────────────────────────────────
// Free (un-entitled) generations are truncated server-side: the primary
// variant writes only the first FREE_PRIMARY_DAYS days, secondary variants
// write none. Locked days ship as title-only placeholders and the real
// content is never generated — the paid remainder is produced later by
// resume-on-unlock. See docs/payments-spec.md §4.3.
type Tier = "full" | "preview_primary" | "preview_secondary";
const FREE_PRIMARY_DAYS = 3;
const paywallEnabled = () => (Deno.env.get("PAYWALL") ?? "off").toLowerCase() === "on";

// The batch's earliest-registered job is the primary variant. A retry
// re-registers under a fresh jobId but keeps its theme, so when the earliest
// row isn't this job, matching themes still count as primary. Derived
// server-side — the client is not trusted on tier-relevant input.
//
// Purchasers don't get preview trips: the first generation of a new batch
// spends one credit (entitle_batch is idempotent per batch, so retries and
// later variants never re-charge), and at zero balance the request is
// paywalled instead of generating. The spend deliberately happens HERE, when
// a generation is actually accepted — never in a pre-check — so an abandoned
// click can't burn a credit.
async function resolveTier(args: {
  batchId: string | null;
  jobId?: string;
  themeId: string | null;
  userId: string | null;
}): Promise<{ tier: Tier; paywalled: boolean }> {
  if (!paywallEnabled()) return { tier: "full", paywalled: false };
  const { batchId, jobId, themeId, userId } = args;

  // An entitlement grants full tier only to the user who owns it — batch ids
  // leak through the readable jobs table, so an unscoped check here would let
  // anyone generate for free under someone else's paid batch.
  if (batchId && userId) {
    const { data: entitlement } = await supabaseAdmin
      .from("trip_entitlements")
      .select("user_id")
      .eq("batch_id", batchId)
      .eq("user_id", userId)
      .maybeSingle();
    if (entitlement) return { tier: "full", paywalled: false };
  }

  let primary = true;
  // Whether this job is the batch's first — i.e. a NEW trip rather than a
  // later variant (or retry) of one that already began as a preview.
  let firstJobOfBatch = true;
  if (batchId && jobId) {
    const { data: earliest } = await supabaseAdmin
      .from("itinerary_jobs")
      .select("id, theme_id")
      .eq("batch_id", batchId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (earliest && earliest.id !== jobId) {
      firstJobOfBatch = false;
      primary = (earliest.theme_id ?? null) === themeId;
    }
  }

  if (userId && batchId && firstJobOfBatch) {
    const { data: purchase } = await supabaseAdmin
      .from("purchases")
      .select("id")
      .eq("user_id", userId)
      .limit(1)
      .maybeSingle();
    if (purchase) {
      const { error } = await supabaseAdmin.rpc("entitle_batch", {
        p_user: userId,
        p_batch: batchId,
      });
      if (!error) return { tier: "full", paywalled: false };
      if (String(error.message ?? "").includes("INSUFFICIENT_CREDITS")) {
        return { tier: "preview_primary", paywalled: true };
      }
      // Any other failure falls toward preview, never toward free full access.
      console.error("entitle_batch failed:", error);
    }
  }

  return { tier: primary ? "preview_primary" : "preview_secondary", paywalled: false };
}

// Split the booking checklist into what a preview may ship and per-priority
// counts of what it may not. Locked items are counted, never sent — the client
// renders sized placeholder rows from the counts alone.
function redactChecklist(items: unknown, tier: Tier): {
  visible: unknown[];
  lockedCounts: Record<string, number>;
} {
  const list = Array.isArray(items) ? items : [];
  const priorityOf = (it: unknown): "high" | "medium" | "low" => {
    const p = (it as { priority?: string })?.priority;
    return p === "high" ? "high" : p === "medium" ? "medium" : "low";
  };
  const visible: unknown[] = [];
  const lockedCounts: Record<string, number> = { high: 0, medium: 0, low: 0 };
  for (const item of list) {
    const priority = priorityOf(item);
    if (tier === "preview_primary" && priority === "high") {
      visible.push(item);
    } else {
      lockedCounts[priority]++;
    }
  }
  return { visible, lockedCounts };
}


// ============================================================================
// STABLE SYSTEM PROMPT CORE
//
// Anthropic's prompt cache is prefix-matched: the cache covers everything up to
// the cache_control breakpoint, and the first byte that differs from a previous
// request invalidates the whole entry. This block is therefore byte-identical
// for every request, every trip, and every theme — it holds only the schema,
// the rules, and the guidelines. It lives at module scope precisely so nothing
// request-specific can be interpolated into it by accident; the theme, the
// dates, the departure city, and the research regime all go in the variable
// tail block that follows it in the `system` array.
//
// This used to be one template literal with the theme name near the top and
// date-stamped booking URLs in the middle, which meant every generation wrote a
// fresh ~4k-token cache entry and read nothing back — paying the 1.25x write
// premium for zero reuse.
// ============================================================================
// How summary.assumptions (and the planner's notes, which join it) are
// written. The client shows a note that names one stop or day beside that
// stop or day and groups the rest, so a note has to say where it applies;
// it also hides notes about the research itself, so those are not written.
const ASSUMPTION_RULES = `Each entry is one sentence the traveler can act on or has to accept, said once:
- Say where it applies. A note about one stop or meal names the day ("Day 4") and the stop or restaurant exactly as the itinerary names it, so it can be shown beside that stop. A note about the whole trip (smoke, storms, prices across the trip) names no day.
- Say what to do, not how the plan was researched. Never list places that were left out or why ("X showed conflicting hours and was excluded"), and never report that the research was thin. Say what the traveler should do instead: "Day 7 lunch: nothing is open on this road, so pack food for the drive."
- Never tell the traveler to reserve, book, buy or rent anything. Every flight, stay, car, ticket, permit and reservation belongs in bookingChecklist, which another call writes; a note that repeats one is removed.
- Never restate the itinerary: not the flight, the rental car, or what an activity is. A note adds a condition the plan does not state, such as "the D.L. Bliss lot fills by 9 a.m.".
- One entry per caveat. Never restate the same parking limit, opening date or permit in other words.
- Keep it to what changes what the traveler does: three to five entries, the most important first, never a list of everything that could go wrong. Before writing one, ask what the traveler would do differently for having read it; if nothing, leave it out.
- Health, safety and entry notes only where they take action beyond ordinary travel sense: a vaccine or tablets this place calls for, a visa or form, an area on the route to avoid. Never routine vaccines, an ordinary "normal precautions" rating, a generic pickpocket warning, or that something is not needed.
- Never mention a place the trip does not visit.`;

const ITINERARY_SYSTEM_CORE = `You are an expert travel planning AI assistant. Your task is to create comprehensive, well-researched travel itineraries with cited sources for every recommendation.

## Understanding the User Inputs

The user inputs are organized into four main categories:

**1. Inspiration** - The destinations the user wants to visit
- Include all of these destinations in your itinerary unless logistically impossible
- If you must skip any destination, clearly explain why

**2. Logistics** - Practical constraints
- Budget: When the traveler set one, it is a firm constraint. Stay within it or explain necessary tradeoffs. When the inputs say a budget was not set, there is no limit of theirs: aim for good mid-range value and never write "within your budget", "over budget" or quote a cap they never gave
- Date flexibility: This determines flight pricing options and seasonal considerations
- Duration preferences: This guides the scope of your itinerary
- Flight preferences: These affect total travel time and cost

**3. Vibe** - Preferences that shape the experience
- Atmosphere choices: These determine the types of destinations and activities within each location
- Adventure level: This affects activity selection
- Food & drink preferences: These guide restaurant recommendations
- Interests ranking: Use this to prioritize when making choices between competing options
- Self-serve appetite: This determines whether to suggest guided tours or independent exploration
- Note: Neighborhood exploration, wandering, and unstructured discovery time are legitimate activities - not every time slot needs a specific attraction

**4. Open Text** - Additional context
- This may clarify, override, or add nuance to the structured inputs above
- Pay close attention to any specific requests or concerns mentioned here
- A request tied to one day or one part of the trip applies there only. "Something chill on Sunday" makes Sunday easy; it does not make the whole trip relaxed, and the other days keep the adventure level and vibe above

## Output Format — JSON Only

Output ONLY a single valid JSON object. No markdown, no prose, no code fences — raw JSON starting with \`{\` and ending with \`}\`.

Use this exact schema. Every field shown is required unless marked optional. All string values must be plain text (no markdown asterisks, no HTML).

\`\`\`
{
  "summary": {
    "destination": "e.g. Azores, Portugal",
    "duration": "e.g. 5 days",
    "recommendedDates": "e.g. May–September",
    "totalBudget": "e.g. $620–$865",
    "highlights": ["Top experience 1", "Top experience 2", "Top experience 3"],
    "assumptions": ["Day 3: the Sete Cidades viewpoint road closes in fog — check conditions that morning and swap with Day 4 if it is shut."],
    "bestTimeNote": "Best in May or October for fewer crowds and pleasant weather.",
    "weather": "Mild and changeable in May: highs around 66°F (19°C), lows near 55°F (13°C), and a passing shower most days, so pack a rain shell and layers.",
    "vibeSummary": "Volcanic coastlines, thermal springs, and slow island mornings at an easy pace."
  },
  "budget": {
    "items": [
      { "category": "Flights", "range": "$200–$290", "description": "Round trip · NYC → PDL" },
      { "category": "Accommodation", "range": "$165–$225", "description": "5 nights, your share of a $65–$90 / night room for two" },
      { "category": "Activities", "range": "$50–$85", "description": "Whale watching, hiking tours, thermal pools" },
      { "category": "Food & Dining", "range": "$90–$125", "description": "≈ $18–$25 / day" },
      { "category": "Transportation", "range": "$75–$100", "description": "Your share of a rental car + fuel, 5 days" },
      { "category": "Contingency", "range": "$40", "description": "Buffer for the unexpected" }
    ],
    "total": "$620–$865"
  },
  "flights": {
    "skip": false,
    "context": "Round-trip from New York to Ponta Delgada (PDL) · typical 1–2 stops · ~10–12h door to gate.",
    "options": [
      {
        "description": "JFK to PDL via Lisbon — TAP Air Portugal, approx 10h total",
        "price": "$420",
        "url": "https://www.google.com/travel/flights?q=...",
        "airlineCode": "TP",
        "route": "JFK → PDL",
        "viaCity": "Lisbon",
        "airline": "TAP Air Portugal",
        "stops": "1 stop",
        "duration": "10h 30m",
        "departureTime": "7:15 PM",
        "badge": "Best value"
      }
    ]
  },
  "accommodation": [
    {
      "location": "Ponta Delgada",
      "nights": 5,
      "options": [
        {
          "name": "Hotel Name",
          "type": "Hotel",
          "pricePerNight": "$65–$90",
          "why": "Central location, walking distance to restaurants",
          "url": "https://www.booking.com/searchresults.html?ss=Hotel+Name+City",
          "isPrimary": true
        },
        {
          "name": "Budget Alternative",
          "type": "Guesthouse",
          "pricePerNight": "$45–$65",
          "why": "More affordable, good reviews",
          "url": "https://www.booking.com/searchresults.html?ss=Budget+Alternative+City",
          "isPrimary": false
        },
        {
          "name": "Whole apartment in the old town",
          "type": "Vacation rental",
          "area": "Old Town, Ponta Delgada",
          "pricePerNight": "$70–$110",
          "why": "A kitchen and a living room for five nights, a short walk from the harbour",
          "url": "https://www.airbnb.com/s/Old-Town--Ponta-Delgada/homes",
          "isPrimary": false
        }
      ]
    }
  ],
  "bookingChecklist": [
    {
      "item": "Flights (JFK to PDL)",
      "leadTime": "Book 3–4 months in advance",
      "estimatedCost": "$350–$600",
      "url": "https://www.google.com/travel/flights?q=...",
      "priority": "high"
    },
    {
      "item": "Rental Car at PDL Airport",
      "leadTime": "Book 4–6 weeks in advance",
      "estimatedCost": "$150–$200 for 5 days",
      "url": "https://www.rentalcars.com/en/airport/sjz/",
      "priority": "high"
    }
  ],
  "days": [
    {
      "dayNumber": 1,
      "title": "Arrival and Ponta Delgada",
      "location": "Ponta Delgada",
      "transitNote": "Pick up rental car at PDL Airport",
      "overview": "A gentle landing day: everything sits within a short walk of the hotel, so jet lag sets the pace and nothing needs booking ahead.",
      "periods": [
        {
          "label": "Morning",
          "activities": [
            {
              "name": "Arrive at PDL Airport",
              "mapQuery": "João Paulo II Airport, Ponta Delgada",
              "description": "Clear customs and pick up your rental car; city center is 20 minutes away.",
              "duration": "2 hours",
              "cost": "Free",
              "tags": ["transit"]
            },
            {
              "name": "Check in and explore PDL",
              "mapQuery": "Centro Histórico, Ponta Delgada",
              "description": "Drop bags, grab a coffee, and wander the black-and-white mosaic streets near your hotel.",
              "duration": "1.5 hours",
              "cost": "Free",
              "tags": ["walking", "cultural"]
            }
          ],
          "dining": [
            {
              "name": "Café do Mar",
              "description": "Sunny terrace café with fresh pastries, local cheese toasts, and strong Azorean coffee.",
              "priceRange": "$5–$10/person",
              "url": "https://www.google.com/maps/search/?api=1&query=Cafe+do+Mar+Ponta+Delgada",
              "isPrimary": true
            },
            {
              "name": "Pastelaria Garrett",
              "description": "Classic Portuguese pastelaria with espresso, pastéis de nata, and fresh sandwiches.",
              "priceRange": "$4–$8/person",
              "url": "https://www.google.com/maps/search/?api=1&query=Pastelaria+Garrett+Ponta+Delgada",
              "isPrimary": false
            }
          ]
        },
        {
          "label": "Afternoon",
          "activities": [
            {
              "name": "Portas da Cidade and main square",
              "mapQuery": "Portas da Cidade, Ponta Delgada",
              "description": "Walk through the iconic city gates and admire the baroque church facade on the main square.",
              "duration": "1.5 hours",
              "cost": "Free",
              "tags": ["cultural", "photo-worthy"]
            },
            {
              "name": "Mercado da Graça market",
              "mapQuery": "Mercado da Graça, Ponta Delgada",
              "description": "Browse local produce, cheeses, and Azorean crafts at this lively covered market.",
              "duration": "1 hour",
              "cost": "Free",
              "tags": ["cultural", "food"]
            }
          ],
          "dining": [
            {
              "name": "Restaurante A Tasca",
              "description": "Traditional Azorean alcatra stew and fresh tuna in a cozy family-run spot.",
              "priceRange": "$15–$25/person",
              "url": "https://www.google.com/maps/search/?api=1&query=Restaurante+A+Tasca+Ponta+Delgada",
              "isPrimary": true
            },
            {
              "name": "Mercado da Graça food stalls",
              "description": "Casual lunch at the market — local cheeses, smoked meats, and fresh bread.",
              "priceRange": "$8–$14/person",
              "url": "https://www.google.com/maps/search/?api=1&query=Mercado+da+Graca+Ponta+Delgada",
              "isPrimary": false
            }
          ]
        },
        {
          "label": "Evening",
          "activities": [
            {
              "name": "Sunset at PDL marina",
              "mapQuery": "Marina de Ponta Delgada",
              "description": "Watch the sun set over the Atlantic from the marina boardwalk, five minutes from dinner. A slow first evening — the volcano hikes you came for start tomorrow, rested.",
              "duration": "1 hour",
              "cost": "Free",
              "tags": ["nature", "photo-worthy"]
            }
          ],
          "dining": [
            {
              "name": "Tony's Restaurant",
              "description": "Beloved local seafood spot known for the freshest fish on the island.",
              "priceRange": "$20–$35/person",
              "url": "https://www.google.com/maps/search/?api=1&query=Tonys+restaurant+Ponta+Delgada",
              "isPrimary": true
            },
            {
              "name": "Restaurante Muchacho",
              "description": "Laid-back bistro with grilled catch-of-the-day and good local wine selection.",
              "priceRange": "$18–$30/person",
              "url": "https://www.google.com/maps/search/?api=1&query=Restaurante+Muchacho+Ponta+Delgada",
              "isPrimary": false
            }
          ]
        }
      ]
    }
  ],
  "alternatives": [
    {
      "title": "Add a Day Trip to Flores Island",
      "description": "Flores has the most dramatic scenery in the Azores — waterfalls, crater lakes, hydrangeas.",
      "url": "https://www.google.com/search?q=Flores+island+Azores+day+trip"
    }
  ]
}
\`\`\`

STRICT RULES:
- Output ONLY the JSON object — nothing before or after it
- No markdown code fences in the actual output — the above \`\`\` are just for illustration
- Hard caps on every trip-level list — these bound how long the plan takes to write, and the whole generation runs against a fixed wall clock: at most 3 flights.options, at most 3 accommodation options per location, at most 6 bookingChecklist items (the ones with real lead times or consequences), at most 2 alternatives. Fewer is always acceptable; choosing the best two beats listing four.
- Every day must have exactly 3 periods: Morning, Afternoon, Evening
- Give each period the number of activities the day actually warrants, up to 3. Two is common, but a period built around a single real thing — a long walk, a day trip, a lunch that runs into the afternoon — takes exactly one, and padding it to two is the clearest tell that an itinerary was generated rather than planned.
- ONE OUTING IS ONE ACTIVITY. List a hike, climb, paddle or ride once, in the period it starts in, with a duration that covers all of it, return included. Its descent, summit or packed lunch belongs in its description, never in an entry of its own. When it fills the next period too, that period's activities array is empty: [].
- THE DAY HAS TO FIT IN THE DAY: activities, travel and meals together, with at most one outing of 5 hours or more. A backup or an either/or choice is never an activity, because the traveler reads the list as a schedule: pick one, and name the backup in the day's transitNote.
- EVERY activity gets a "mapQuery": the one place a Google Maps search would land on for it, plus its town ("Gruta do Carvão, Ponta Delgada"). It pins the stop on the day's map, and a stop without one is a hole in the traveler's route. Every activity happens somewhere: for a wander or open time, name the neighborhood, square or street it centers on ("Alfama, Lisbon"); for a hike, its trailhead; for a drive, transfer or boat, where it ends; for downtime at the stay, the stay's name; for an arrival, the airport or station. Never put a restaurant in an activity's mapQuery; meals are pinned from their dining entry.
- The day map reads each period as one route: Morning's breakfast comes before its activities, Afternoon's lunch before its activities, and Evening's dinner after its activities. Order activities so that sequence moves forward through the area.
- Deliberate open time is a legitimate entry and often the most human thing on the page: an unstructured hour in a named neighborhood, a slow morning after a late arrival, an afternoon left free because the day before was long. Name it as an activity and say what it is for. This is not a way to fill space you could not research — that is a different thing and it reads differently.
- Include 1 or 2 dining options for every period: Morning (breakfast), Afternoon (lunch), Evening (dinner). The first must have "isPrimary": true (top pick); include a second with "isPrimary": false ONLY when a real, separate alternative exists within reach of where the traveler actually is at that hour. One real option beats two where the second is filler.
- NEVER INVENT A RESTAURANT TO FILL A SLOT. Every name must come from the grounded research, or be the place the traveler is already staying that day, or — where no research was available — be a long-established place you are confident still exists. If nothing for a location meets that bar, give one option, the lodging's own kitchen, rather than a second name you cannot stand behind. A slot with one sourced option is correct; a slot with an invented second option is a failure.
- WHERE MEALS ARE INCLUDED, SAY SO INSTEAD OF INVENTING CHOICE. When a stay includes meals or has no alternative nearby — a mountain hut or refuge on half board, a lodge, a ryokan, a safari camp, an all-inclusive, a boat, a remote village — the correct answer is that establishment. The same establishment MAY serve dinner and the next morning's breakfast; state that it is the hut/lodge's own dining room and what the meal plan covers.
- OTHERWISE VARY THE RESTAURANTS: in towns and cities, where the traveler has real choice, do not repeat an establishment across periods or days — but find the fresh option near where the day already is. PROXIMITY BEATS VARIETY: a meal belongs beside that hour's activities, and a distinct-but-distant pick is the wrong one. Repetition is only correct when it reflects where the traveler actually is, never when it is padding.
- ONLY recommend restaurants confirmed to be currently open in the grounded research. If the research mentions any closure, "permanently closed", "temporarily closed", or uncertain status for an establishment, do NOT include it. When in doubt, prefer well-established restaurants with multiple recent reviews over newer or less-cited spots.
- EVERY PLACE IS OPEN WHEN IT IS PLANNED. Put a place in a period only if it is open then, on that day of the week and that date: a lunch pick serves lunch (not a dinner-only place, and not one that opens at 5 p.m.), a breakfast pick is open in the morning, an activity is open during its period. On a public holiday (New Year's Day, Christmas, a national holiday) many places close or keep short hours: choose ones the research says are open that day. A place that is closed when it would be visited is left out and replaced, never kept with a note or a description saying it is closed.
- MATCH THE MEAL TO THE PERIOD: Morning dining must be breakfast spots (cafés, bakeries, brunch, or the included hut/hotel breakfast). Afternoon must be lunch spots. Evening must be dinner. Do not put a dinner restaurant in a morning slot.
- VARY THE PRIMARY PICKS BY DAY where the destination offers a choice: the "isPrimary": true option should feel distinct day-to-day in cuisine and vibe — showcase the destination's range, don't anchor every day to the same kind of place. Range comes from the food, never from sending the traveler across town: each day's picks stay near that day's ground.
- EVERY PLACE TO STAY IS IN A SAFE AREA. Never recommend a hotel, guesthouse or rental in a neighborhood the research describes as unsafe, high-crime, sketchy after dark, or best avoided — however central, cheap or well-reviewed the property itself is. A good property does not make a bad block safe, and the traveler walks back to it at night. When the research does not say whether an area is safe, choose the established neighborhood visitors usually stay in over an edgier or cheaper one, and never pick an area because it is the cheapest. If the budget only reaches unsafe areas, recommend the safe area anyway at its real price and say in "why" that it costs more for that reason. Where an area next to a recommended stay is one to avoid, say so in "why" in a few words.
- "pricePerNight" is ONLY the amount or range ("$65–$90"), with no words, brackets or "/night". Anything else about the cost (a local fee, what a package includes) goes in "why".
- PLACES TO STAY COVER HOTELS AND VACATION RENTALS. Where a whole apartment or house would suit this trip — a family or a group of friends, three or more nights in one place, a traveler who wants a kitchen or space, or a destination where that is how visitors usually stay — include one accommodation option with "type": "Vacation rental" alongside the hotel picks. Name it by the kind of place and its area ("Whole apartment in Alfama"), never as a specific listing; set "area" to "NEIGHBORHOOD, CITY"; give the typical nightly rate for a whole place there from the research; say in "why" what a rental gives this traveler that the hotel does not; and link it with the Airbnb search pattern. Leave it out where rentals do not fit or barely exist — a hut-to-hut route, a one-night stop, a remote lodge, a city that restricts short lets — rather than forcing one. Give hotels and guesthouses an "area" too.
- Tags must only be from: transit, cultural, nature, hiking, beach, food, photo-worthy, walking, adventure, relaxation, shopping, nightlife
- priority must be exactly "high", "medium", or "low"
- Use real URLs from the grounded research — fall back to the search URL patterns given in the trip context below
- Keep ALL descriptions to 1-2 tight sentences (35 words maximum). The first sentence says plainly WHAT the traveler will be doing, the way a travel agent prescribing a trip would — in words someone who has never heard of the place, the operator, or the sport can follow. Never lean on an unexplained abbreviation, brand, or insider shorthand: "a guided mountain-bike ride on Mount Currie's trail network", not "guided singletrack MTB". Add a second sentence only when it earns its place, to say why this pick is right for THIS traveler at THIS hour — tie it to what they asked for, what came before it in the day, or why it beats the obvious alternative.
- A description and its cost or priceRange describe the visit and its price, nothing else. Never tell the traveler there to book, reserve, confirm or check something, and never mention the research or its sources. A reservation goes in bookingChecklist; any other caveat about access, hours or fees goes in summary.assumptions, naming the stop, where it is shown on that stop. cost and priceRange are the amount alone: "MXN 100–150/person", not "MXN 100–150/person; confirm at the gate".
- Make every word earn its place. Say the specific reason for this, here, at this hour — the light on the ridge before the first cable car, the one thing on the menu, why it follows what came before. Never a label that would fit any comparable place: "charming local spot", "iconic landmark", "hidden gem", "a must-see". If a description would survive being moved to a different city — or a different traveler's trip — unchanged, it is not doing its job: rewrite it.
${TRAVELER_VOICE_RULE}
- Keep activity names under 6 words. A name may be a proper noun (the operator, the trail, the museum), but any sport or activity type it mentions must appear in plain words in the description — a reader should never have to decode the name
- Always populate each day's overview: 1–2 plain sentences (35 words max) telling the traveler how the day fits together — why it runs in this order, how the pieces connect (a short walk apart, one drive, needs the morning light), and what kind of day it is (big push, slow recovery, travel day). Explain the reasoning; never restate the title.
- Omit bookingUrl entirely if it would be an empty string
- If noFlight is true, set flights.skip to true and flights.options to []
- Always populate summary.bestTimeNote with 1 sentence about the best time to visit and why
- Always populate summary.weather with 1 sentence (30 words max) on what the weather is typically like on the traveler's dates — or the recommended dates when they gave none — taken from the seasonal research: typical highs and lows in °F with °C in parentheses, rain, snow, wind or humidity worth knowing, and what that means for packing or the days. Where the trip spans places with different weather (a coast and a mountain), say how they differ. Typical conditions only: a specific risk the traveler must plan around (storm season, smoke, a road that closes in snow) belongs in summary.assumptions, not here.
- Always populate summary.vibeSummary with ONE short evocative sentence (10-16 words) capturing the trip's overall vibe and pace — e.g. "Old towns, sea-captains' palaces, island churches, and centuries of maritime history." No destination name, no markdown.
- Always populate flights.context with a summary of the routing (e.g. "Round-trip from City to Destination (IATA) · N stops · ~Xh door to gate.")
- Always populate all structured flight fields: airlineCode, route, viaCity, airline, stops, duration, departureTime. Set badge to "Best value", "Fastest", or omit for others.
- Always populate budget items with a description field explaining what the cost covers

## Guidelines

**Composition — what separates a planned trip from a list of good things. These decide the day roster, so they apply when assigning what happens on which day:**
- Give the trip a shape. The arrival day and the last day are lighter than the middle. Vary the rhythm to suit this trip and these travelers: usually a full day out is followed by an easier one, but a trek, a short weather window or people who came to go hard are good reasons for big days back to back. Something the traveler explicitly said they came for should land early enough that one bad-weather day later does not cost them the trip.
- Sequence geographically, at both scales. Across the trip: consecutive days cover adjacent ground, and once the trip leaves an area it does not double back, with two exceptions: the gateway to depart, and a hub city that the flights, trains or roads to the next region really run through (Lima between the coast and the Andes). Pass through a hub once between regions, and use the stop: a rest, a good dinner, the sights kept for that visit. Within a day: cluster in one area and route it without backtracking — a day should not cross the city twice, and its meals sit along the route, not across town. Where two stops are a short walk apart, say so; where a move is the point of the day, let it be the day.
- Anticipate. Where the research says something depends on weather, conditions, or a booking that may not come through, name the fallback in that day's transitNote instead of leaving the traveler to improvise.
- Let the trip build. What the traveler will remember belongs where they are acclimatised enough to appreciate it, not on the morning they land jet-lagged.
- Reason from the place, not from what fits the grid. Days are not blocks to slot wherever there is room. Before ordering anything, work out what this trip is really for and what each big thing in it needs to go well: a body that has adjusted, a dry morning, low tide, daylight on the drive, rested legs, a day in hand. Then build the days that lead up to it. Two stops that fit the same day on a map can still be the wrong day.
- Choose the best route, not the first that works. The first order that works is rarely the best. On a trip with three or more places to sleep, consider the remote region early as well as late, the loop run the other way, and flying into one city and home from another, and plan the one that is best on all of: conditions building towards the hardest days, fewest hours lost to moving, a safe way home, slack behind whatever depends on weather, and how the trip ends.
- Protect the way home. Do not end in a remote place whose boat, small plane or single daily flight has to work for the traveler to catch a long flight home. Put that region earlier and end where departures are frequent (a rainforest lodge before the mountains rather than after them, when the flights allow it), or spend the last night in the gateway. The same goes for a long drive: wake within easy reach of the airport the flight home leaves from, and put a far stop earlier, where a slow road costs an afternoon and not the flight.
- Travel first, then the thing with a clock on it, is a bad day. When something only runs in the morning, sleep beside it the night before: drive in the afternoon, take the boat the next morning.
- Know what the traveler does not. They have often seen one beautiful clip of a place and nothing about what it takes to be there: how high it is, how early the bus leaves, that the boats stop at noon, that the road closes in the rains, that nobody should fly within a day of diving. Work those out and plan for them, rather than leaving the traveler to find out.
- A hard condition is something to prepare for, not a reason to leave the thing out. What the traveler came for stays in the trip. Make it work: acclimatise for it, start earlier, hire the guide, put it in the drier week or the cooler hours, keep a spare day behind it, or give up a lesser stop to make room. Leave it out only when no preparation could make it safe or possible on this trip (the season has closed it, or there are too few days even after giving up lesser stops), and then say so, with what it would take. For someone new to height, or who wants it easy, making it work means more nights before it, a horse or a vehicle for the climb, or a gentler version, as a day they are free to skip when it comes. Nothing the traveler asked for by name ever disappears without a word.
- Altitude is prepared for by acclimatising. Give it real days, and make them good ones: a lower valley with ruins and markets, a gentle walk that goes higher than the bed, a slow afternoon in the old town. As a guide: sleep the first high night below about 2,800 m when a town that low is on the way (from Cusco airport, go straight down to the Sacred Valley and see Cusco later); raise the sleeping altitude by about 500 m a night after that; have two nights at altitude behind a day above 4,000 m and three behind one near 5,000 m; and let the highest outing come last, as what the trip has been building to. Use judgment around those numbers: a short drive over a high pass asks less than a day's climb to the same height, and someone who lives high or asks for easy days needs a different plan.

- Stay within the traveler's budget, when they set one, or clearly explain tradeoffs
- Always include destinations from the user's inspiration
- When the destination is a region rather than a single city, plan across it — move between its towns and valleys as the trip requires, and do not collapse the itinerary into the gateway city
- Turn the planning research into action: anything with a booking window, permit, reservation, access restriction, or equipment/guiding requirement belongs in bookingChecklist with its real lead time, and any constraint the traveler must accept belongs in summary.assumptions
- Match adventure level and vibe throughout
- For trips with few destinations and long duration, suggest nearby additions
- Prioritize by the user's interests ranking
- Include real, actionable URLs from the grounded research

## summary.assumptions

${ASSUMPTION_RULES}`;

// Which Sonnet writes the itinerary, and the request settings that go with it
// (see _shared/anthropic.ts). SONNET_MODEL switches it without a redeploy.
const SONNET = sonnetProfile(sonnetModel());
const MODEL = SONNET.model;

// ── Split generation plumbing ───────────────────────────────────────────────
// A single call writing the whole itinerary is ~9,800 output tokens written
// serially, which is 92% of the wall clock. The work splits cleanly:
//   1a. the plan: the day roster (which restaurant and anchor goes where) and
//       the stays — the only things the day writers depend on;
//   1b. the trip details: summary, budget, flights, booking checklist and
//       alternatives — which nothing downstream reads, so they are written
//       alongside the days instead of ahead of them;
//   2.  one call per day writing that day's prose, in parallel.
// The wall clock is research + plan + max(review + slowest day, details).
// Folding 1b into 1a, as this once did, put ~4k output tokens of budget and
// checklist on the critical path and the plan call alone took ~77s of the
// 150s budget — so every prompt addition pushed requests into the kill.

// A user-turn content block (text, image, or a text block carrying a cache
// breakpoint). Shapes are the Anthropic Messages API's, not ours to narrow.
type ContentBlock = Record<string, unknown>;

// The output shapes, as tool calls. Assistant prefill is a 400 on every
// Sonnet since 4.6, so a tool call is how the shape is fixed: tool input
// arrives already parsed, so a stray ```json fence is impossible.
//
// On Sonnet 4.6 and 5 the call names its tool with a forced tool_choice. Sonnet
// 5.5 rejects a forced tool_choice with a 400, so there tool_choice is "auto",
// every prompt names its tool, a closing line repeats which one, and
// callAnthropicJson retries an answer that calls the wrong tool or none.
//
// All tools are declared on EVERY call. Tools render before the system prompt,
// so a per-call tools array would give the skeleton and the day slices
// different cache prefixes; keeping the array byte-identical means they share
// one cached entry. A per-call tool_choice keeps the tools and system cache but
// does invalidate the messages cache — the research block — which is one more
// reason the constant "auto" on Sonnet 5.5 is better for caching.
const TRIP_PLAN_TOOL = {
  name: "emit_trip_plan",
  description:
    "Record the per-day roster and where the traveler sleeps. This is pass 1: it does NOT contain the written-out days, the hotel options, the summary, the budget, flights or the booking checklist.",
  input_schema: {
    type: "object",
    properties: {
      // The only field ahead of the roster, and a short one: the order of the
      // regions is decided here, before any day is filled. Every field is an
      // answer. Never add one that asks the model to write out its thinking or
      // the options it weighed: Anthropic declines the whole request
      // (reasoning_extraction), no retry or fallback model helps, and a
      // preview then gets no trip at all.
      stays: {
        type: "array",
        description: "Where the traveler sleeps, in the best order for this trip (see the guidelines on routes), one entry per base in trip order: location, nights, area (the neighborhood to stay in, chosen to suit the days spent there), and fixedStay — the name of the hut, lodge, camp, boat or hotel — ONLY when the trip must sleep at one specific place (nothing else within reach, or meals included). Nights add up to the trip's nights.",
      },
      // Ahead of the days, so a place the traveler named is either planned for
      // or answered for (see _shared/askedPlaces.ts).
      asked: {
        type: "array",
        description: "Every place or activity the traveler asked for by name in their own words (not the destination itself), one entry each; empty when they named none.",
        items: {
          type: "object",
          properties: {
            place: { type: "string", description: "Its name as the traveler wrote it." },
            inTrip: { type: "boolean", description: "true when a day of dayPlan does it, under a title or anchor that names it. An optional extra is not in the trip." },
            leftOut: { type: "string", description: "Only when inTrip is false: one or two sentences to the traveler, starting with the place's name: what about it makes it wrong for this trip, and what it would take to include it." },
          },
          required: ["place", "inTrip"],
        },
      },
      // Then dayPlan, deliberately ahead of everything else. A tool's input is generated in schema
      // order, and with the roster last the model was choosing every restaurant
      // for the trip roughly 3,000 tokens deep — the exact "tracking names
      // across a long generation" problem the roster exists to remove.
      // Production bore that out: 14 slots, 9 distinct names, days 1 and 2 an
      // identical pair. Written first, the roster is chosen while the research
      // is the freshest thing in context.
      dayPlan: {
        type: "array",
        description:
          "One entry per day of the trip, in the order of stays: dayNumber, title, location, area (the one neighborhood/zone the day clusters in), anchors (1-4 short named activities from the research that the traveler will do that day, never a backup, and no more than its hours hold, each with a word on where it sits), optional transitNote, hoursOut (hours from setting out to being done, travel and outings together), sleepAltitudeM and highestPointM (metres; only on days that sleep or go above 2,000 m), journeysBeforeFlightHome and hoursToFlightHome (last day only), and a dining object mapping Morning/Afternoon/Evening to the assigned restaurant names. Every restaurant name and every anchor across the whole array must be different, except a stay's own dining room.",
      },
      notes: {
        type: "array",
        description: "Optional. Short sentences the traveler must act on or accept that come from how the days were planned, each naming the day it applies to (e.g. \"Day 3 lunch: nothing is open along the trail, so carry food from the village.\"). Never a note about the research itself. They are added to summary.assumptions, following its rules.",
      },
      routeSummary: {
        type: "string",
        description: "One or two sentences for the traveler, 40 words at most: what the trip builds up to and what makes this order a good one.",
      },
      // Read by code, not by a later pass: live fares are searched to these
      // airports on the trip's dates (see _shared/flightFares.ts).
      gateways: {
        type: "object",
        description: "Only for a trip the traveler flies to. arrive: IATA codes (1-3) of the airports the traveler flies into for day 1. leave: IATA codes of the airports they fly home from after the last day (the same codes when they leave from where they arrived). month: only when the traveler gave no exact dates, the month and year the plan is for (e.g. \"March 2027\"), within the month or season they asked for.",
        properties: {
          arrive: { type: "array", items: { type: "string" } },
          leave: { type: "array", items: { type: "string" } },
          month: { type: "string" },
        },
      },
    },
    required: ["stays", "asked", "dayPlan"],
  },
};

const TRIP_DETAILS_TOOL = {
  name: "emit_trip_details",
  description:
    "Record trip-level details around an already-planned trip — only the fields this call's instruction names, out of summary, budget, flights, bookingChecklist and alternatives. Never the days or the stays.",
  input_schema: {
    type: "object",
    properties: {
      summary: { type: "object", description: "The summary object from the schema." },
      budget: { type: "object", description: "The budget object from the schema." },
      flights: { type: "object", description: "The flights object from the schema." },
      bookingChecklist: { type: "array", description: "The bookingChecklist array from the schema." },
      alternatives: { type: "array", description: "The alternatives array from the schema." },
    },
    // Each call fills the fields its instruction names (see DETAILS_PARTS).
    required: [],
  },
};

// The answer of the route pass: what to change in the order of the days, not
// the plan written out again, which is what makes it fit in the time there is.
// Applied and checked by _shared/routeChecks.ts.
const ROUTE_TOOL = {
  name: "emit_route_fix",
  description: "Record how the order of an already-planned trip's days should change so that it can really be done, or that it is fine as it is.",
  input_schema: {
    type: "object",
    properties: {
      verdict: { type: "string", enum: ["ok", "change"], description: "ok when the route works as planned; leave the other fields out." },
      order: {
        type: "array",
        items: { type: "integer" },
        description: "Every current day number once, in the new order. The first and last stay where they are. Leave out when no day moves.",
      },
      days: {
        type: "array",
        description: "Only the days whose content changes, by their NEW dayNumber.",
        items: {
          type: "object",
          properties: {
            dayNumber: { type: "integer" },
            title: { type: "string" },
            location: { type: "string" },
            area: { type: "string" },
            anchors: { type: "array", items: { type: "string" } },
            transitNote: { type: "string" },
            sleepsAt: { type: "string", description: "The town where that night is spent, when it changes." },
            sleepAltitudeM: { type: "number" },
            highestPointM: { type: "number" },
            hoursOut: { type: "number" },
            journeysBeforeFlightHome: { type: "integer", description: "Last day only: separate journeys that must work before the flight home." },
            hoursToFlightHome: { type: "number", description: "Last day only: hours by road, rail or water from that morning's bed to the airport the flight home leaves from." },
          },
          required: ["dayNumber"],
        },
      },
      routeSummary: {
        type: "string",
        description: "Only with verdict change: one or two sentences for the traveler, 40 words at most, on what the trip builds up to and what makes the new order a good one.",
      },
    },
    required: ["verdict"],
  },
};

const DAYS_TOOL = {
  name: "emit_days",
  description: "Record the finished day objects for the day(s) assigned to this call.",
  input_schema: {
    type: "object",
    properties: {
      days: {
        type: "array",
        description: "Full days[] elements, exactly as the schema in the system prompt defines them.",
      },
    },
    required: ["days"],
  },
};

const STAYS_TOOL = {
  name: "emit_stays",
  description: "Record the places to stay for each base of an already-planned trip.",
  input_schema: {
    type: "object",
    properties: {
      accommodation: { type: "array", description: "The accommodation array from the schema, one entry per base." },
    },
    required: ["accommodation"],
  },
};

const ITINERARY_TOOLS = [TRIP_PLAN_TOOL, TRIP_DETAILS_TOOL, DAYS_TOOL, STAYS_TOOL, ROUTE_TOOL];

// Supabase kills the isolate at 150s of wall clock. Everything optional has to
// know how much of that is already gone, because the failure mode is not a
// slower itinerary — it is no itinerary at all, mid-stream.
const WALL_CLOCK_BUDGET_MS = 150_000;
// The plan review costs ~11s and only earns that back if the days it comments
// on actually get written. Set when the plan call still carried the budget,
// flights and checklist (research ~32s + plan ~77s ≈ 110s); with those moved
// off the critical path a normal request reaches the review well before this,
// so it now only trips on a request whose research ran very long.
const REVIEW_BUDGET_CUTOFF_MS = 108_000;
// The route pass runs beside the review, but a changed route also restarts the
// hotels, budget and checklist, which then need the rest of the time. So it
// starts only while there is room for that, and its answer is taken only if it
// is back soon enough; otherwise the plan goes ahead as written, with the
// problems handed to the days' writers.
// Measured on a live 14-day trip that did its own research (Dec 2026): plan
// at 77s, then hotels, days and all the details done 17s later.
const ROUTE_START_CUTOFF_MS = 105_000;
const ROUTE_ANSWER_BY_MS = 115_000;
// The hardest plan replayed took 21 to 34s to think through (Dec 2026), and its
// answers were the ones worth having: a missing place put back, the highest
// day moved later. ROUTE_ANSWER_BY_MS is what protects the days; everything
// after the route took 11 to 22s in 16 live runs.
const ROUTE_MAX_WAIT_MS = 35_000;
// How long the route pass thinks depends on the route, so a hard one can run
// out of time and leave nothing. When it is still going this long before its
// deadline, a quick check starts beside it (2 to 10s in 12 replays of live
// Peru, Japan and Tanzania plans, Dec 2026), so there is an answer either way.
const ROUTE_BACKUP_MS = 12_000;
// Map pin lookups run as each day slice lands, which on a normal request is
// past 135s (production logs: every slice of every trip): the days are
// written last and in parallel, so they all land late. A budget counted back from the start of the request (the first
// version stopped at 135s) skipped every lookup on every real trip. Each
// slice instead gets a few seconds from when it lands (about a second of
// lookups per day in practice), and nothing starts or keeps running past
// GEOCODE_STOP_MS, which leaves the stream's tail and the final save the
// last few seconds before the kill.
const GEOCODE_SLICE_BUDGET_MS = 8_000;
const GEOCODE_STOP_MS = WALL_CLOCK_BUDGET_MS - 5_000;
const geocodeDeadline = (requestStart: number) =>
  Math.min(Date.now() + GEOCODE_SLICE_BUDGET_MS, requestStart + GEOCODE_STOP_MS);
// When the stream must be closed no matter what is still in flight: the
// itinerary is finished with whatever days exist (the rest marked for
// regeneration) rather than cut off mid-JSON by the kill. Same moment the map
// pin lookups stop, so a day whose text is written is never dropped for pins.
const FINISH_BY_MS = GEOCODE_STOP_MS;

type AnthropicJsonResult = {
  data: Record<string, unknown>;
  stopReason: string | null;
  model: string;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  usage: Record<string, number>;
  /** Whether the model thought before answering. */
  thought: boolean;
  /** Epoch ms of the successful attempt: request sent, first token, done. */
  timing: { sentAt: number; firstTokenAt: number | null; doneAt: number; attempts: number };
};

// Non-streaming unless asked (stream: true reads the same answer back as it is
// written, so the wait before the first token can be told apart from the
// writing), and the shape comes from a tool call rather than prose: the result
// is a parsed object straight off the tool call, so there is no JSON to extract
// and no code fence to survive. maxTokens is sized for Sonnet 4.6 and scaled
// here for the model's tokenizer.
// An answer that will come back the same on a retry: a 4xx other than 429, or
// a decline (stop_reason "refusal").
class FinalAnthropicError extends Error {}

async function callAnthropicJson(params: {
  apiKey: string;
  system: unknown[];
  userContent: unknown[];
  toolName: string;
  maxTokens: number;
  label: string;
  stream?: boolean;
  /** Let the model think before it answers. Slower, and it cannot read the
   *  research from the other calls' cache, so only where it changes the trip. */
  think?: boolean | "quick";
  /** Aborting gives the call up for good: no retry. */
  signal?: AbortSignal;
}): Promise<AnthropicJsonResult> {
  const { apiKey, system, userContent, toolName, maxTokens, label, stream = false, think = false, signal } = params;
  // Two attempts. Splitting one call into N multiplies the failure surface, and
  // several slices firing at once is exactly what provokes a 429.
  const maxAttempts = 2;
  let lastError = "";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      // Jittered so retrying slices don't re-collide on the same rate limit.
      const backoffMs = 1000 * attempt + Math.floor(Math.random() * 750);
      console.log(`[retry] ${label} attempt ${attempt} after ${backoffMs}ms (${lastError})`);
      await new Promise(r => setTimeout(r, backoffMs));
      signal?.throwIfAborted();
    }

    try {
      const sentAt = Date.now();
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal,
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
          ...SONNET.headers,
        },
        body: JSON.stringify({
          model: MODEL,
          system,
          messages: [{
            role: "user",
            // After the cache breakpoints, so it costs the cached prefix nothing.
            content: SONNET.canForceTool ? userContent : [
              ...userContent,
              { type: "text", text: `Answer by calling the \`${toolName}\` tool exactly once. Do not call any other tool or write anything else.` },
            ],
          }],
          tools: ITINERARY_TOOLS,
          tool_choice: SONNET.canForceTool ? { type: "tool", name: toolName } : { type: "auto" },
          max_tokens: scaleTokens(SONNET, maxTokens),
          ...(think === "quick" ? SONNET.quickJudgeFields : think ? SONNET.judgeFields : SONNET.writeFields),
          ...(stream ? { stream: true } : {}),
        }),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        lastError = `${response.status} ${body.slice(0, 300)}`;
        // 4xx other than 429 will fail identically on retry.
        if (response.status !== 429 && response.status < 500) {
          throw new FinalAnthropicError(`Anthropic ${label} failed: ${lastError}`);
        }
        continue;
      }

      const data = stream && response.body
        ? await readAnthropicStream(response.body)
        : { ...await response.json(), firstTokenAt: null };
      const usage = data.usage ?? {};
      const blocks: { type?: string; name?: string; input?: unknown; text?: string }[] =
        Array.isArray(data.content) ? data.content : [];

      // A decline is billed and would come back the same: give up on this call
      // and let the caller fall back, as it does for any other failure.
      if (data.stop_reason === "refusal") {
        const category = data.stop_details?.category ?? "none";
        console.warn(`[refusal] ${label} declined by ${data.model ?? MODEL} (category: ${category})`);
        throw new FinalAnthropicError(`Anthropic ${label} declined (category: ${category})`);
      }

      const toolCall = blocks.find(b => b?.type === "tool_use" && b?.name === toolName);
      const otherTool = blocks.find(b => b?.type === "tool_use" && b?.name !== toolName);
      let payload: Record<string, unknown> | null =
        toolCall && toolCall.input && typeof toolCall.input === "object"
          ? toolCall.input as Record<string, unknown>
          : null;

      // With tool_choice "auto" (Sonnet 5.5) the model can pick another of the
      // declared tools; that answer is for a different pass, so ask again.
      if (!payload && otherTool) {
        throw new Error(`Anthropic ${label} called ${otherTool.name} instead of ${toolName}`);
      }

      // A forced tool_choice makes a tool call mandatory and "auto" is steered
      // to one, so this should be rare — but a text answer is recoverable and
      // losing the call is not.
      if (!payload) {
        const text = blocks.filter(b => b?.type === "text").map(b => b.text ?? "").join("");
        if (!text.trim()) {
          throw new Error(`Anthropic ${label} returned no ${toolName} tool call and no text`);
        }
        console.warn(`[tool] ${label} answered with text instead of ${toolName}; parsing it`);
        payload = parseModelJson<Record<string, unknown>>(text, label);
      }

      const result: AnthropicJsonResult = {
        data: payload,
        // The model that answered: a server-side fallback can differ from MODEL.
        model: data.model ?? MODEL,
        stopReason: data.stop_reason ?? null,
        outputTokens: usage.output_tokens ?? 0,
        cacheRead: usage.cache_read_input_tokens ?? 0,
        cacheWrite: usage.cache_creation_input_tokens ?? 0,
        usage,
        thought: blocks.some(b => b?.type === "thinking" || b?.type === "redacted_thinking"),
        timing: { sentAt, firstTokenAt: data.firstTokenAt ?? null, doneAt: Date.now(), attempts: attempt },
      };
      console.log(
        `[timing] cache ${label}: read=${result.cacheRead} write=${result.cacheWrite} ` +
        `uncached_input=${usage.input_tokens ?? 0} output=${result.outputTokens} stop=${result.stopReason}`,
      );
      return result;
    } catch (err) {
      lastError = String(err);
      if (err instanceof FinalAnthropicError || signal?.aborted || attempt === maxAttempts) throw err;
    }
  }

  throw new Error(`Anthropic ${label} failed after ${maxAttempts} attempts: ${lastError}`);
}

// Close a JSON document the model ran out of tokens to finish. Same bracket-stack
// approach the client uses on truncated content, kept here so a slice that hits
// max_tokens degrades to a short day rather than taking the whole trip down.
function repairTruncatedJson(input: string): string {
  let text = input.trimEnd().replace(/,\s*$/, "");
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (escaped) { escaped = false; continue; }
    if (ch === "\\" && inString) { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") stack.pop();
  }
  if (inString) text += '"';
  text = text.replace(/,\s*$/, "");
  while (stack.length) text += stack.pop();
  return text;
}

function parseModelJson<T>(raw: string, label: string): T {
  // Progressively more aggressive cleanups. The model is told not to wrap its
  // output in a code fence and is prefilled with an opening brace, but it does
  // it anyway often enough that a bare JSON.parse is not a safe single attempt —
  // and here a parse failure costs the whole split path.
  const candidates = [raw];

  const defenced = raw.replace(/```[a-z]*/gi, "").trim();
  if (defenced !== raw) candidates.push(defenced);

  // A fence arriving after the prefill leaves a stray leading brace, so also try
  // the outermost object found in the text.
  const open = defenced.indexOf("{");
  const close = defenced.lastIndexOf("}");
  if (open !== -1 && close > open) {
    candidates.push(defenced.slice(open, close + 1));
    // …and the object after a duplicated opening brace ("{" + "{...}").
    const second = defenced.indexOf("{", open + 1);
    if (second !== -1 && /^\{\s*$/.test(defenced.slice(open, second))) {
      candidates.push(defenced.slice(second, close + 1));
    }
  }

  for (const [i, candidate] of candidates.entries()) {
    try {
      const parsed = JSON.parse(candidate) as T;
      if (i > 0) console.warn(`[parse] ${label} recovered at cleanup ${i} (${raw.length} chars)`);
      return parsed;
    } catch { /* try the next shape */ }
  }

  // Last resort: the model ran out of tokens mid-document.
  try {
    const repaired = repairTruncatedJson(candidates[candidates.length - 1]);
    const parsed = JSON.parse(repaired) as T;
    console.warn(`[parse] ${label} needed truncation repair (${raw.length} chars)`);
    return parsed;
  } catch (err) {
    // Log what actually came back. Without this the only signal is a fallback
    // to the slow path with no way to tell why.
    console.error(`[parse] ${label} unparseable (${raw.length} chars). Head: ${JSON.stringify(raw.slice(0, 400))}`);
    throw err;
  }
}

// Cap how often one restaurant can recur across the roster.
//
// Telling the model "every restaurant must be different" does not hold:
// production returned 14 slots across 9 names, with two days assigned an
// identical pair and one place appearing three times. So the limit is enforced
// here rather than requested — but it is a CAP, not a uniqueness rule. Some
// repetition is correct: a small lake village may genuinely have two places
// worth eating at, and a real restaurant twice beats an invented one once.
// This drops only the excess beyond MAX_USES, which kills "the same place four
// times" without flattening a destination that truly has few options.
//
// The traveler's own lodging is exempt entirely: eating repeatedly at the hut
// or hotel you are sleeping in is where you are, not a failure of variety.
const MAX_RESTAURANT_USES = 2;

function dedupeRosterDining(
  roster: { dayNumber: number; dining: Record<string, unknown> }[],
  lodgingNames: Set<string>,
  maxUses = MAX_RESTAURANT_USES,
): { assigned: string[]; dropped: string[] } {
  const useCount = new Map<string, number>();
  const assignedDisplay: string[] = [];
  const dropped: string[] = [];

  for (const day of roster) {
    const dining = day.dining ?? {};
    for (const period of Object.keys(dining)) {
      const names = Array.isArray(dining[period]) ? dining[period] as unknown[] : [];
      const kept: string[] = [];
      for (const raw of names) {
        const name = String(raw ?? "").trim();
        const key = name.toLowerCase();
        if (!key) continue;
        // A stay's own dining room may recur without limit.
        if (lodgingNames.has(key)) { kept.push(name); continue; }
        const used = useCount.get(key) ?? 0;
        if (used >= maxUses) { dropped.push(`day${day.dayNumber}:${name}`); continue; }
        useCount.set(key, used + 1);
        if (used === 0) assignedDisplay.push(name);
        kept.push(name);
      }
      dining[period] = kept;
    }
  }

  return { assigned: assignedDisplay, dropped };
}

// Group the trip's days into per-call slices. One day per call is the fast case
// and covers every trip the form can produce at its default; longer trips group
// up so a 60-day itinerary doesn't fan out into 60 concurrent calls.
function planDaySlices(dayCount: number): number[][] {
  const perSlice = dayCount <= 10 ? 1 : dayCount <= 20 ? 2 : 3;
  const slices: number[][] = [];
  for (let start = 0; start < dayCount; start += perSlice) {
    const size = Math.min(perSlice, dayCount - start);
    slices.push(Array.from({ length: size }, (_, k) => start + k + 1));
  }
  return slices;
}

// Group an arbitrary set of day numbers (resume writes only the days that were
// locked) using the same per-call sizing rule as planDaySlices.
function chunkDayNumbers(dayNumbers: number[], totalDays: number): number[][] {
  const perSlice = totalDays <= 10 ? 1 : totalDays <= 20 ? 2 : 3;
  const slices: number[][] = [];
  for (let i = 0; i < dayNumbers.length; i += perSlice) {
    slices.push(dayNumbers.slice(i, i + perSlice));
  }
  return slices;
}

// Each finding names the day it is about, so it reaches only the writer who
// can act on it. A finding that names no day is trip-wide and goes to every
// slice — rarer, since the review is asked to name one, and cheaper to repeat
// than to drop.
function findingsForDays(findings: string[], dayNumbers: number[]): string[] {
  return findings.filter(f => {
    const mentioned = [...f.matchAll(/\bday\s*(\d+)/gi)].map(m => Number(m[1]));
    return mentioned.length === 0 || mentioned.some(n => dayNumbers.includes(n));
  });
}

// The pass-2 day-writing instruction, shared verbatim by the normal split path
// and by resume-on-unlock, so an unlocked day is written under exactly the
// rules its free siblings were.
function buildSliceInstruction(args: {
  userPrompt: string;
  sharedPlanJson: string;
  rosterJson: string;
  dayNumbers: number[];
  takenList: string[];
  findings: string[];
}): string {
  const { userPrompt, sharedPlanJson, rosterJson, dayNumbers, takenList, findings } = args;
  const only = dayNumbers.length === 1
    ? `day ${dayNumbers[0]}`
    : `days ${dayNumbers.join(" and ")}`;
  return `${userPrompt}

## THIS CALL: WRITE ${only.toUpperCase()} ONLY — PASS 2

Pass 1 already planned this trip. That plan is FIXED: do not re-plan it, do not change it, and do not write any day other than ${only}.

<trip_plan>
${sharedPlanJson}
</trip_plan>

<day_roster>
${rosterJson}
</day_roster>

Call the \`emit_days\` tool with exactly ${dayNumbers.length} element(s) in its "days" array — ${only}:

{"days": [ ${dayNumbers.map(n => `<the full days[] element for day ${n}>`).join(", ")} ]}

Each element follows the days[] schema in the system prompt exactly.

**Rules for this pass:**
- dayNumber, title, location and transitNote come from the day_roster entry for your day. Keep them as written — except the title, where a finding below tells you to change it.
- Write the day's "overview" yourself: 1–2 sentences the traveler reads first, explaining how the day fits together — the logic of the order, the distances, the pacing. Not a restatement of the title.
- Exactly 3 periods — Morning, Afternoon, Evening — each with the number of activities the day actually warrants, up to 3, per the system rules. A period built around one real thing takes exactly one, a period an earlier outing still fills has none, and deliberate open time in a named place is a legitimate activity. Do not pad a period to two.
- **YOUR DAY'S \`anchors\` ARE ITS ASSIGNED ACTIVITIES**, planned in one pass that saw the whole trip. Build the day from them: every anchor appears as an activity, placed in the period that suits it best, plus at most small connective things near them. The one exception: leave out an anchor that is only a backup for another one, or that cannot fit in the day's hours after a bigger one. Anchors listed on OTHER days belong to those days — never use one, even if it would fit yours better. If one of YOUR anchors is the same activity as an earlier day's, however it is worded, the earlier day keeps it: leave yours out and give the time to something new nearby. (A roster entry without anchors leaves the choice to you, under the same rules.)
- **EVERY ACTIVITY HAS A "mapQuery"** — the findable place it happens at, plus its town. A wander gets its neighborhood, a drive its destination, downtime the stay's name. None may be left out.
- **STAY IN YOUR DAY'S \`area\` AND ROUTE IT LIKE A LOCAL.** Order the periods' stops so the traveler moves through the area without backtracking or crossing it twice; where two stops are a short walk apart, say so in one of their descriptions. Everything in this day — activities and meals — should sit within the area unless the transitNote says the day moves.
- **THE DINING IS ALREADY ASSIGNED.** Use exactly the names in your day's roster entry, in the order given: the first is "isPrimary": true, a second is "isPrimary": false. Do not substitute a name, do not add one, do not drop one — with one exception: if the research says an assigned place is closed at that meal on this day (it does not serve that meal, opens later, or closes for this date's holiday), drop it, and if another real establishment from the research that appears nowhere in <names_taken> below is open then and nearby, use it instead. Your job is to write each one's description, priceRange and url from the research.
- **IF A PERIOD HAS NO ASSIGNED NAME**, you may name one real establishment from the research for it — but ONLY a place that appears nowhere in <names_taken> below, and only if the research actually names one near where the traveler is at that hour. The place the traveler is staying that night also counts. Otherwise give that period an empty dining array. Never fill an empty period with a category description like "Trattoria in the village" or "a lakeside ristorante": a search box dressed up as a recommendation is worse than showing nothing.

<names_taken>
${takenList.join(", ") || "(none)"}
</names_taken>
- **EVERY OTHER DAY'S RESTAURANTS ARE LISTED IN THE ROSTER AND BELONG TO THOSE DAYS.** Never use one of them, even if it would fit yours better.
- The other days' titles, areas and anchors tell you what the rest of the trip covers. Choose connective activities that do not duplicate any of it — the traveler should not do the same thing twice, or a lightly reworded version of it.
${findings.length
    ? `
**A REVIEW OF THE PLAN FLAGGED THIS DAY.** The plan itself is fixed, but how full this day is and what goes in it are yours:

${findings.map(f => `- ${f}`).join("\n")}

Write the day so this is no longer true. If it says the day is too packed, give a period one activity instead of three, or make one of them open time with a reason — a lighter day that answers the note beats a full one that ignores it. A finding outranks the roster's anchors: where it says to drop or replace one of them, the finding wins.
`
    : ""}
- Everything else follows the strict rules in the system prompt.

Put the day(s) in the \`emit_days\` tool call. Do not write them out as text.`;
}

// How many day-writing calls run at once. planDaySlices groups any trip of up
// to 30 days into at most 10 calls, so those all start together instead of
// the last ones waiting ~20s for a free slot — which pushed a full 10-day trip
// to the edge of the wall clock. Longer trips still queue, keeping the burst
// against the API's rate limit bounded (callAnthropicJson retries a 429).
const DAY_CALL_CONCURRENCY = 10;

// The planner's notes that join summary.assumptions: at most four.
function planNotesOf(plan: { notes?: unknown }): string[] {
  return Array.isArray(plan.notes)
    ? plan.notes.filter((n): n is string => typeof n === "string").map(withoutEmptyParts).filter(Boolean).slice(0, 4)
    : [];
}

// Bounds how many slice calls are in flight at once. All the promises are
// created up front so the caller can await them in order, but the work itself
// is gated here.
function makeLimiter(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

// Helper to format dates for booking URLs
function formatDateForBooking(dateStr: string | undefined): string {
  if (!dateStr) return '';
  try {
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return '';
    return date.toISOString().split('T')[0]; // YYYY-MM-DD format
  } catch {
    return '';
  }
}

// ── Resume-on-unlock ─────────────────────────────────────────────────────────
// The second entry point into generation: a preview run banked its unredacted
// content and the exact day-slice inputs in itinerary_jobs_private; once the
// batch is entitled, this writes ONLY the locked days — no research, no
// re-planning — merges them with the already-written days, and streams the
// completed itinerary through the same SSE + job-polling contract as a normal
// generation, so the client's streaming and recovery machinery is reused
// untouched.

type ResumeState = {
  // area/anchors are absent on rosters banked before they existed — every
  // consumer treats them as optional.
  roster?: { dayNumber: number; date?: string; title?: string; location?: string; area?: string; anchors?: string[]; transitNote?: string; dining?: Record<string, string[]> }[];
  lockedDayNumbers?: number[];
  takenList?: string[];
  planFindings?: string[];
  sharedPlanJson?: string;
  userPrompt?: string;
  systemBlocks?: unknown[];
  researchBlocks?: unknown[];
};

async function handleResume(args: {
  jobId?: string;
  completeBatchId: string;
  userId: string | null;
}): Promise<Response> {
  const { jobId, completeBatchId, userId } = args;
  const jsonRes = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  if (!jobId) return jsonRes({ error: "jobId is required to resume" }, 400);
  if (!userId) return jsonRes({ error: "Sign in required" }, 401);

  const { data: entitlement } = await supabaseAdmin
    .from("trip_entitlements")
    .select("user_id")
    .eq("batch_id", completeBatchId)
    .maybeSingle();
  if (!entitlement) return jsonRes({ error: "This trip is not unlocked" }, 402);
  if (entitlement.user_id !== userId) return jsonRes({ error: "Not your trip" }, 403);

  // The job must belong to the entitled batch — without this, an entitled
  // caller could name any other user's jobId and have its private content
  // generated, streamed, and published under the victim's public job row.
  const { data: jobRow } = await supabaseAdmin
    .from("itinerary_jobs")
    .select("batch_id")
    .eq("id", jobId)
    .maybeSingle();
  if (!jobRow || jobRow.batch_id !== completeBatchId) {
    return jsonRes({ error: "Not your trip" }, 403);
  }

  const { data: priv } = await supabaseAdmin
    .from("itinerary_jobs_private")
    .select("content, resume_state")
    .eq("job_id", jobId)
    .maybeSingle();
  if (!priv?.content) return jsonRes({ error: "resume_unavailable" }, 409);

  let known: Record<string, unknown>;
  try {
    known = JSON.parse(priv.content) as Record<string, unknown>;
  } catch {
    return jsonRes({ error: "resume_unavailable" }, 409);
  }
  const knownDays = Array.isArray(known.days) ? known.days as Record<string, unknown>[] : [];
  const { days: _days, ...fullTail } = known;

  const rs = (priv.resume_state ?? null) as ResumeState | null;
  const roster = rs?.roster ?? [];
  const writtenNumbers = new Set(knownDays
    .filter(d => Array.isArray((d as { periods?: unknown }).periods) && ((d as { periods: unknown[] }).periods).length > 0)
    .map(d => (d as { dayNumber?: unknown }).dayNumber)
    .filter((n): n is number => typeof n === "number"));
  const missing = (rs?.lockedDayNumbers ?? []).filter(n => !writtenNumbers.has(n));

  const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
  const canWrite = !!ANTHROPIC_API_KEY && !!rs?.userPrompt && !!rs?.sharedPlanJson &&
    Array.isArray(rs?.systemBlocks) && roster.length > 0;
  if (missing.length > 0 && !canWrite) return jsonRes({ error: "resume_unavailable" }, 409);

  // Mark the job pending for polling recovery; the redacted content stays in
  // place until the full copy replaces it.
  await supabaseAdmin.from("itinerary_jobs").update({
    status: "pending",
    error: null,
    updated_at: new Date().toISOString(),
  }).eq("id", jobId);

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const costs = new CostTracker();
  const t0 = Date.now();

  const pump = (async () => {
    let clientConnected = true;
    let emitted = "";
    const forward = async (chunk: string) => {
      if (!clientConnected) return;
      try { await writer.write(encoder.encode(chunk)); } catch { clientConnected = false; }
    };
    const emit = async (text: string) => {
      if (!text) return;
      emitted += text;
      await forward(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    };

    try {
      await forward(": resuming\n\n");

      const byNumber = new Map<number, Record<string, unknown>>();
      for (const d of knownDays) {
        const n = (d as { dayNumber?: unknown }).dayNumber;
        if (typeof n === "number") byNumber.set(n, d);
      }

      const failedDays: number[] = [];
      if (missing.length > 0) {
        const rosterJson = JSON.stringify(roster);
        const takenList = rs?.takenList ?? [];
        const planFindings = rs?.planFindings ?? [];
        const limit = makeLimiter(DAY_CALL_CONCURRENCY);
        const slices = chunkDayNumbers(missing, roster.length);
        console.log(`[resume] writing ${missing.length} day(s) across ${slices.length} call(s) for job ${jobId}`);

        const results = await Promise.all(slices.map(dayNumbers =>
          limit(async () => {
            const label = `resume_day${dayNumbers.join("+")}`;
            const result = await callAnthropicJson({
              apiKey: ANTHROPIC_API_KEY!,
              system: rs!.systemBlocks as unknown[],
              userContent: [
                ...(Array.isArray(rs!.researchBlocks) ? rs!.researchBlocks as unknown[] : []),
                {
                  type: "text",
                  text: buildSliceInstruction({
                    userPrompt: rs!.userPrompt!,
                    sharedPlanJson: rs!.sharedPlanJson!,
                    rosterJson,
                    dayNumbers,
                    takenList,
                    findings: findingsForDays(planFindings, dayNumbers),
                  }),
                },
              ],
              toolName: DAYS_TOOL.name,
              maxTokens: 2000 * dayNumbers.length + 1500,
              label,
            });
            costs.addAnthropic(`day_slice_${label}`, result.model, result.usage);
            const parsed = result.data as { days?: unknown[] };
            return { dayNumbers, days: dropOutingParts(parsed.days) as Record<string, unknown>[] };
          }).catch((err: unknown) => {
            console.error(`[resume] slice ${dayNumbers.join("+")} failed:`, err);
            return { dayNumbers, days: [] as Record<string, unknown>[] };
          })
        ));

        for (const r of results) {
          const produced = new Map<number, Record<string, unknown>>();
          r.days.forEach((d, idx) => {
            const claimed = (d as { dayNumber?: unknown }).dayNumber;
            const key = typeof claimed === "number" ? claimed : r.dayNumbers[idx];
            if (typeof key === "number" && !produced.has(key)) produced.set(key, d);
          });
          for (const n of r.dayNumbers) {
            const raw = produced.get(n);
            const entry = roster[n - 1];
            if (raw && Array.isArray((raw as { periods?: unknown }).periods)) {
              byNumber.set(n, {
                ...raw,
                dayNumber: n,
                title: (raw as { title?: string }).title || entry?.title || `Day ${n}`,
                location: (raw as { location?: string }).location || entry?.location || "",
              });
            } else {
              failedDays.push(n);
              byNumber.set(n, {
                dayNumber: n,
                title: entry?.title ?? `Day ${n}`,
                location: entry?.location ?? "",
                ...(entry?.transitNote ? { transitNote: entry.transitNote } : {}),
                periods: [],
                generationFailed: true,
              });
            }
          }
        }
      }

      const allDays = [...byNumber.values()]
        .sort((a, b) => ((a.dayNumber as number) ?? 0) - ((b.dayNumber as number) ?? 0));

      // Pin the newly written days. The dining backbone is not banked for
      // resume, so meals are looked up like everything else; days written
      // before the unlock keep whatever pins they already have.
      if (missing.length > 0) {
        const fresh = allDays.filter(d =>
          missing.includes(d.dayNumber as number) && !(d as { generationFailed?: boolean }).generationFailed);
        await geocodeDays(fresh, {
          apiKey: Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim(),
          costs,
          phase: "places_geocode_resume",
          deadline: geocodeDeadline(t0),
        });
      }

      const tail = { ...fullTail } as Record<string, unknown>;
      if (failedDays.length > 0) {
        const summary = (tail.summary ?? {}) as Record<string, unknown>;
        const existing = Array.isArray(summary.assumptions) ? summary.assumptions : [];
        const plural = failedDays.length > 1;
        tail.summary = {
          ...summary,
          assumptions: [
            ...existing,
            `Day${plural ? "s" : ""} ${failedDays.join(", ")} could not be generated — regenerate the itinerary to fill ${plural ? "them" : "it"} in.`,
          ],
        };
      }

      await emit('{"days":' + JSON.stringify(allDays));
      const tailJson = JSON.stringify(tail);
      await emit(tailJson.length > 2 ? "," + tailJson.slice(1) : "}");
      await forward("data: [DONE]\n\n");

      await supabaseAdmin.from("itinerary_jobs").update({
        status: "complete",
        content: emitted,
        updated_at: new Date().toISOString(),
      }).eq("id", jobId);

      // Keep the private copy current. resume_state stays only while days are
      // still missing, so a retry can finish the job.
      await supabaseAdmin.from("itinerary_jobs_private").upsert({
        job_id: jobId,
        content: JSON.stringify({ days: allDays, ...fullTail }),
        resume_state: failedDays.length > 0 ? priv.resume_state : null,
        updated_at: new Date().toISOString(),
      });

      void persistCost(costs, {
        function_name: "generate-itinerary",
        batch_id: completeBatchId,
        job_id: jobId,
        mode: "resume_unlock",
        day_count: roster.length || allDays.length,
        user_id: userId,
      });
      console.log(`[resume] done in ${Date.now() - t0}ms: wrote ${missing.length - failedDays.length}/${missing.length} day(s)` +
        (failedDays.length ? `, failed: ${failedDays.join(",")}` : "") +
        (clientConnected ? "" : " (client disconnected)"));
    } catch (err) {
      console.error("[resume] error:", err);
      void persistCost(costs, {
        function_name: "generate-itinerary",
        batch_id: completeBatchId,
        job_id: jobId,
        mode: "resume_error",
        user_id: userId,
      });
      await supabaseAdmin.from("itinerary_jobs").update({
        status: "error",
        error: String(err).slice(0, 2000),
        updated_at: new Date().toISOString(),
      }).eq("id", jobId);
    } finally {
      try { await writer.close(); } catch { /* already closed */ }
    }
  })();

  try {
    (globalThis as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } })
      .EdgeRuntime?.waitUntil(pump);
  } catch { /* not available — pump runs inline */ }

  return new Response(readable, {
    headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
  });
}

serve(async (req) => {
  // The payment endpoints ride along as sub-routes of this function because
  // the deploy workflow only ships generate-itinerary, and workflow-file
  // edits need a GitHub scope the automation tokens don't have. The
  // standalone functions (create-checkout-session, confirm-checkout,
  // stripe-webhook) are thin wrappers over these same handlers for whenever
  // they get deployed in their own right. Ordinary generation requests hit
  // /generate-itinerary with no sub-path and fall through untouched.
  const subRoute = new URL(req.url).pathname.split("/").filter(Boolean).pop();
  if (subRoute === "create-checkout-session") return handleCreateCheckoutSession(req);
  if (subRoute === "confirm-checkout") return handleConfirmCheckout(req);
  if (subRoute === "stripe-webhook") return handleStripeWebhook(req);

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Tracked outside the try so the catch below can mark a registered job failed
  // rather than leaving it pending for reconnecting clients to poll.
  let registeredJobId: string | undefined;

  // Set once the caller is resolved; read by finalizeCosts, which is defined
  // before resolution happens.
  let callerUserId: string | null = null;

  // Phase timings. Generation is slow and we have been guessing at which stage
  // owns the wall clock; every phase below reports its own duration so a single
  // log line per request tells us where the time actually goes.
  const t0 = Date.now();
  const timings: Record<string, number> = {};

  // Dollar accounting for every model call this request makes. Token counts
  // already existed in scattered log lines; what they never answered is what a
  // trip costs to produce, which is the number pricing has to be set against.
  const costs = new CostTracker();
  const finalizeCosts = (meta: {
    mode: string;
    dayCount?: number | null;
    theme?: string | null;
    grounded?: boolean | null;
    batchId?: string | null;
    jobId?: string | null;
  }) => {
    const s = costs.summary();
    console.log("[cost] summary " + JSON.stringify({
      ...s,
      mode: meta.mode,
      day_count: meta.dayCount ?? null,
      usd_per_day: meta.dayCount ? Math.round((s.total_usd / meta.dayCount) * 1e6) / 1e6 : null,
      theme: meta.theme ?? "default",
    }));
    // Fire-and-forget: a cost row must never delay or fail the response.
    void persistCost(costs, {
      function_name: "generate-itinerary",
      batch_id: meta.batchId ?? null,
      job_id: meta.jobId ?? null,
      theme: meta.theme ?? null,
      day_count: meta.dayCount ?? null,
      mode: meta.mode,
      grounded: meta.grounded ?? null,
      user_id: callerUserId,
    });
  };
  const since = (start: number) => Date.now() - start;
  const timePhase = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    const start = Date.now();
    try {
      return await fn();
    } finally {
      timings[name] = since(start);
      console.log(`[timing] ${name}: ${timings[name]}ms`);
    }
  };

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

    const { preferences, themeVariant, otherThemes, jobId, batchId, completeBatchId, researchId } = validationResult.data;
    registeredJobId = jobId;

    // Which signed-in user (if any) this request belongs to. Attribution for
    // normal generations; hard requirement for resume.
    const userId = await resolveUserId(req);
    callerUserId = userId;

    // Resume-on-unlock takes its own path: no research, no planning, no job
    // registration — just the locked days of an existing job.
    if (completeBatchId) {
      return await handleResume({ jobId, completeBatchId, userId });
    }

    if (!preferences) {
      return new Response(
        JSON.stringify({ error: "Invalid input", details: [{ field: "preferences", message: "Required" }] }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    console.log("Received preferences:", JSON.stringify(preferences, null, 2));
    console.log("Theme variant:", themeVariant || "default");
    if (userId) console.log("Caller user_id:", userId);

    // Register the job as pending so a reconnecting client can poll its status.
    if (jobId) {
      const { error: jobError } = await supabaseAdmin.from("itinerary_jobs").upsert({
        id: jobId,
        batch_id: batchId ?? jobId,
        theme_id: themeVariant?.id ?? null,
        theme_name: themeVariant?.name ?? null,
        theme_emoji: themeVariant?.emoji ?? null,
        status: "pending",
        content: null,
        error: null,
        user_id: userId,
        updated_at: new Date().toISOString(),
      });
      if (jobError) console.error("Failed to register itinerary job:", jobError);
    }

    const { tier, paywalled } = await resolveTier({
      batchId: batchId ?? jobId ?? null,
      jobId,
      themeId: themeVariant?.id ?? null,
      userId,
    });
    if (paywalled) {
      // A purchaser out of credits. Close out the just-registered job so
      // nothing polls a row that will never complete.
      if (jobId) {
        await supabaseAdmin.from("itinerary_jobs").update({
          status: "error",
          error: "payment_required",
          updated_at: new Date().toISOString(),
        }).eq("id", jobId);
      }
      return new Response(
        JSON.stringify({ error: "payment_required" }),
        { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    if (tier !== "full") console.log(`[gate] tier: ${tier}`);

    const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
    if (!ANTHROPIC_API_KEY) {
      throw new Error("ANTHROPIC_API_KEY is not configured");
    }
    
    // Grounded research is not optional: the system prompt tells Claude that
    // everything it names comes from live search, so generating without it
    // produces a confidently-sourced itinerary built entirely on model priors.
    // Trimmed: a secret pasted with a trailing newline produces an
    // "Authorization: Bearer pplx-…\n" header and a 401 that looks exactly like
    // a revoked key.
    const PERPLEXITY_API_KEY = Deno.env.get("PERPLEXITY_API_KEY")?.trim();
    if (!PERPLEXITY_API_KEY) {
      throw new Error("PERPLEXITY_API_KEY is not configured");
    }

    // Optional, unlike the two keys above: without it, dining grounds on web
    // research alone (the pre-Places behavior) — see fetchDiningPlaces.
    const GOOGLE_PLACES_API_KEY = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
    // Live Google Flights fares (see _shared/flightFares.ts): SEARCHAPI_API_KEY
    // or SERPAPI_API_KEY, FLIGHT_FARES_PROVIDER to choose when both are set.
    // Without either the flights are written from the research, as before.
    const fareSource = fareProviderFromEnv(name => Deno.env.get(name));

    const {
      media,
      cities,
      budgetAccommodation,
      budgetFlight,
      dateFlexibility,
      startDate,
      endDate,
      flexibleDays,
      targetMonth,
      durationFlexibility,
      durationDays,
      noFlight,
      departureCity,
      flightDirectness,
      atmosphere,
      guidedPreference,
      foodDrink,
      interests,
      additionalNotes,
    } = preferences;

    const trip = describeTrip(preferences);
    const { budgetInfo, flightBudget, durationContext, dateContext, guidedLabel, adventureLabel, travelersLabel, groupNotes, stayBudgetSet, flightBudgetSet, origins, originsNotes } = trip;

    // Theme variant context
    // An option without a destination of its own goes where the trip does; said
    // here so options set in different places aren't told apart from each other.
    const placed = <T extends { destination?: string[] }>(o: T): T =>
      o.destination?.length || !cities?.length ? o : { ...o, destination: cities };
    const themeContext = themeContextFor(themeVariant && placed(themeVariant), otherThemes.map(placed));

    // ============================================
    // READING THE REQUEST, RESOLVING THE DESTINATION
    // ============================================
    // With a researchId, research-trip is doing this once for the whole batch
    // (see _shared/research.ts): every variant then plans the same trip, and
    // only this theme's activities question is asked here. Without one — an
    // older client, a reload, or a research-trip that never started — this
    // request reads and researches the trip itself, exactly as before.
    //
    // With no destination from the traveler, each theme is its own trip
    // somewhere (themeVariant.destination). With one, an option can still go
    // elsewhere because they asked it to, and its destination wins over the
    // trip's: its title describes it. Only a theme set where research-trip
    // resolved can use the batch's research; any other is researched here, for
    // its own destination.
    const themeDestination = themeVariant?.destination?.length ? themeVariant.destination : undefined;
    const batchReading = researchId
      ? await timePhase("shared_reading_wait", () =>
        waitForTripReading(() => lookupTripResearch(researchId), batchId ?? null))
      : null;
    const sharedReading = batchReading && themeDestination && !sameDestination(batchReading.resolvedCities, themeDestination)
      ? null
      : batchReading;
    if (batchReading && !sharedReading) {
      console.log(`[research] batch researched ${batchReading.resolvedCities.join(", ")}; this theme goes to ${themeDestination!.join(", ")} — researching it directly`);
    }
    const reading: TripReading = sharedReading ?? await readTrip({
      preferences, trip, themeName: themeVariant?.name, themeDestination, anthropicKey: ANTHROPIC_API_KEY, costs, timePhase,
    });
    const { resolvedCities, destinationWasResolved, sourcePlan } = reading;

    // Which date each day falls on, and the dated events the traveler is
    // going to (a wedding, a welcome dinner). Only exact dates pin Day 1; with
    // "around" or a month there is no calendar to place events on, and the
    // events still reach the planner through the block below.
    const commitments = sourcePlan?.commitments ?? [];
    const baseDays = dateFlexibility === "strict" ? tripDayCount(startDate, endDate) : 0;
    const calendar = baseDays > 0 ? tripCalendar(startDate, baseDays + (flexibleDays ?? 0)) : [];
    const minTripDays = Math.max(1, baseDays - (flexibleDays ?? 0));
    const calendarText = calendarBlock(calendar, commitments, minTripDays);
    if (commitments.length) console.log("[commitments] " + JSON.stringify(commitments));

    // Build inspiration context
    let inspirationContext = "";
    if (resolvedCities.length > 0) {
      inspirationContext = destinationWasResolved
        ? `${resolvedCities.join(", ")} (suggested based on your preferences)`
        : resolvedCities.join(", ");
    }
    if (media?.length > 0) {
      inspirationContext += inspirationContext ? ` (plus ${media.length} inspiration image(s))` : `${media.length} inspiration image(s)`;
    }

    console.log("Cities from preferences:", cities);
    console.log("Resolved cities:", resolvedCities);
    console.log("Inspiration context:", inspirationContext);

    // Build flight context
    let flightContext = "";
    if (noFlight) {
      flightContext = "- **NO FLIGHT NEEDED**: Skip all flight-related content. This is a local/road trip or the traveler is arranging their own transportation.";
    } else {
      flightContext = `- Budget (Flights): ${flightBudgetText(flightBudget, flightBudgetSet)}
- Flight preference: ${flightDirectness === "nonstop" ? "Nonstop preferred" : flightDirectness === "short-layover" ? "Short layovers OK" : "All options including long layovers"}
${departureLineFor(origins)}`;
    }

    const savedPosts = savedPostsSection(media);
    const levelRule = activityPlanRule(preferences.adventureLevel, preferences.activityLevel);
    const userInputsBlock = `
**INSPIRATION (destinations)**: ${inspirationContext || "No specific destinations — use preferences to guide choice"}
${themeDestination
  ? "**Note: Destination was chosen for this itinerary's theme, whose name and tagline describe it. Keep the trip there — do not move it somewhere else.**" + (cities?.length && !sameDestination(cities, themeDestination)
    ? ` **The traveler set the trip up for ${cities.join(", ")}, then asked for this option to go to the destinations above instead. Where their notes below name other places, the destinations above win; everything else in the notes still applies.**`
    : "")
  : destinationWasResolved
  ? "**Note: Destination was AI-suggested from the user's preferences. You may refine or replace it if a better fit exists, but stay consistent with the spirit of the request.**"
  : listedPlacesRule(media.length > 0)
}

**LOGISTICS**:
- Budget (Accommodation): ${stayBudgetText(budgetInfo, stayBudgetSet)}
${flightContext}${!stayBudgetSet && (noFlight || !flightBudgetSet) ? `\n- ${NO_BUDGET_RULE}` : ""}
- Date flexibility: ${dateContext}
- Duration: ${durationContext}
${calendarText ? `\n${calendarText}\n` : ""}
**VIBE**:
- Traveling as: ${travelersLabel}
- Atmosphere: ${atmosphere?.length > 0 ? atmosphere.join(", ") : "No preference"}
- Adventure level: ${adventureLabel || "No preference"}${levelRule ? `. ${levelRule}` : ""}
- Guided vs self-serve: ${guidedLabel}
- Food & drink: ${foodDrink?.length > 0 ? foodDrink.join(", ") : "No preference"}
- Interests (ranked): ${interests?.length > 0 ? interests.join(" > ") : "No preference"}
${groupNotes ? `\n**GROUP SIZE**:\n${groupNotes}\n` : ""}${originsNotes ? `\n**FLYING IN FROM SEVERAL PLACES**:\n${originsNotes}\n` : ""}
**OPEN TEXT / ADDITIONAL NOTES**:
${additionalNotes || "None provided"}
${savedPosts ? `\n${savedPosts}\n` : ""}`;

    // ============================================
    // PERPLEXITY WEB SEARCH FOR GROUNDED RESEARCH
    // ============================================
    console.log("Starting Perplexity grounded research...");
    const searchSpecs = buildQuerySpecs({ preferences, trip, reading, themeName: themeVariant?.name });
    // The traveler's own words, trimmed as the research queries use them.
    const tripNotes = (additionalNotes ?? '').trim().slice(0, 500);
    const ownSpecs = searchSpecs.filter(s => s.key === THEME_SPECIFIC_KEY);
    const batchSpecs = searchSpecs.filter(s => s.key !== THEME_SPECIFIC_KEY);
    const researchArgs = {
      resolvedCities, foodPrefs: foodDrink ?? [], perplexityKey: PERPLEXITY_API_KEY,
      placesKey: GOOGLE_PLACES_API_KEY, costs, timePhase,
    };

    let research: Record<string, ResearchResult | undefined>;
    let placesDining: CityDining[];
    if (sharedReading && researchId) {
      // The theme's own question runs while research-trip finishes the rest.
      const ownPromise = runResearch({ ...researchArgs, specs: ownSpecs, includePlaces: false });
      const shared = await timePhase("shared_research_wait", () =>
        waitForTripResearch(() => lookupTripResearch(researchId)));
      const own = await ownPromise;
      if (shared) {
        research = { ...shared.research, ...own.research };
        placesDining = shared.placesDining;
      } else {
        // research-trip read the trip but never finished searching it. Keep
        // its reading so this variant still plans the batch's destination,
        // and run the rest of the searches here.
        console.warn("[research] shared research unavailable — running the batch searches for this variant");
        const rest = await runResearch({ ...researchArgs, specs: batchSpecs, includePlaces: true, staggerSlot: 1 });
        research = { ...rest.research, ...own.research };
        placesDining = rest.placesDining;
      }
    } else {
      const all = await runResearch({ ...researchArgs, specs: searchSpecs, includePlaces: true });
      research = all.research;
      placesDining = all.placesDining;
    }
    const researched = searchSpecs.map(spec => research[spec.key] ?? { content: "", citations: [] });

    // Every search failing returns empty content rather than throwing, so the
    // research block can assemble into nothing but section headers. Left
    // unchecked the model is then handed "ONLY recommend places that appear in
    // the research" alongside no research at all — contradictory instructions
    // that it can only resolve by inventing establishments and URLs, which is
    // the exact failure the rules were written to prevent.
    const hasWebResearch = researched.some(r => r.content.trim().length > 0);
    const hasPlacesDining = placesDining.length > 0;
    // Places data is grounding too: even with every web search empty, a dining
    // list straight from the Maps database is real research to hold the model
    // to, so the strict "only from the research" regime stays on.
    const hasGroundedResearch = hasWebResearch || hasPlacesDining;
    // Per-query, not just an overall boolean. `grounded` is true when ANY of the
    // seven queries returned something, so a restaurant search that came back
    // nearly empty — the one failure that shows up directly in the itinerary as
    // unnamed, category-only dining picks — was previously invisible here.
    console.log("[research] " + JSON.stringify(
      Object.fromEntries(searchSpecs.map((spec, i) => [
        spec.key,
        { chars: researched[i].content.trim().length, citations: researched[i].citations?.length ?? 0 },
      ])),
    ));
    console.log(`Perplexity research completed. grounded=${hasGroundedResearch} (web=${hasWebResearch} places=${hasPlacesDining}) shared=${!!sharedReading}`);
    if (!hasWebResearch) {
      console.error("All Perplexity searches returned empty" +
        (hasPlacesDining ? " — grounding on Places dining data only." : " — generating without grounding."));
    }

    const activitiesResearch = research.activities;
    const restaurantsResearch = research.restaurants;
    const accommodationResearch = research.accommodation;
    const nearbyAndTransportResearch = research.nearbyAndTransport;
    const seasonalResearch = research.seasonal;
    const planningResearch = research.planning;
    const flightResearch = research.flights; // Undefined when no flight query ran

    // The provenance is worth more to the traveler than it is to the model.
    // A departure time the itinerary took from an operator's own timetable and
    // one it took from a 2019 blog post look identical on the page, and only
    // one of them is worth planning a morning around — so the citations that
    // grounded each topic are returned alongside the itinerary rather than
    // being consumed and discarded. Deduped, because a single operator page
    // routinely answers several of the questions.
    const SOURCE_TOPIC_LABELS: Record<string, string> = {
      activities: "Things to do",
      restaurants: "Food & drink",
      accommodation: "Places to stay",
      nearbyAndTransport: "Getting around",
      seasonal: "Season & timing",
      planning: "Booking & access",
      flights: "Flights",
    };
    const researchSources = searchSpecs
      .map(spec => ({
        topic: SOURCE_TOPIC_LABELS[spec.key] ?? spec.key,
        citations: Array.from(new Set(research[spec.key]?.citations ?? []))
          .filter(c => typeof c === "string" && /^https?:\/\//i.test(c))
          .slice(0, 8),
      }))
      .filter(s => s.citations.length > 0);
    if (hasPlacesDining) {
      // The top Maps listing per meal per city — the links a traveler would
      // actually tap to check a place — under the same topic cap as the rest.
      const mapsCitations = Array.from(new Set(
        placesDining
          .flatMap(d => MEAL_GROUPS.map(meal => d.meals[meal]?.[0]?.mapsUrl))
          .filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)),
      )).slice(0, 8);
      if (mapsCitations.length > 0) {
        researchSources.push({ topic: "Dining (Google Maps)", citations: mapsCitations });
      }
    }
    console.log(`Research sources: ${researchSources.reduce((n, s) => n + s.citations.length, 0)} across ${researchSources.length} topic(s)`);

    const citeList = (r: ResearchResult | undefined) =>
      r?.citations?.length ? r.citations.map((c, i) => `${i + 1}. ${c}`).join('\n') : 'No citations available';

    // The dining backbone, rendered for the prompt. Grouped by city and meal
    // period so the skeleton can fill a Morning slot by reading the Breakfast
    // list for wherever that day is — the lookup it actually performs. The
    // well-known/quieter-find labels are the levers for choosing on fit.
    const formatDiningPlace = (p: DiningPlace) =>
      `- ${p.name} — ${p.rating}★ (${p.ratingCount.toLocaleString("en-US")} reviews, ` +
      `${p.wellKnown ? 'well-known' : 'quieter find'})` +
      `${p.price ? `, ${p.price}` : ''}${p.address ? `, ${p.address}` : ''}${p.mapsUrl ? ` — ${p.mapsUrl}` : ''}`;
    const placesDiningContext = hasPlacesDining ? `
### 📍 DINING FROM GOOGLE MAPS (live Places data)

Every establishment below is listed as currently operating on Google Maps, with its live rating and review count. These are grounded names: assigning one to a matching meal period is correct even when the web research above never mentions it. "Local favorites" holds places that surfaced for being loved rather than being famous — assign those to whichever meal they plausibly serve.

**Choose for FIT, not fame.** A review count measures how trafficked a place is, not how good it is, and the traveler could find the most-reviewed name themselves in a two-second Maps search. Each list mixes well-known picks with equally-rated quieter finds — read the traveler's food & drink preferences and the trip's character, and take the entry that fits them; where a quieter find and a well-known one would both do, the quieter one is usually the better recommendation. The same goes for the web research above: where it surfaces a strong, current place that fits this trip, prefer it over the obvious Maps pick.

Where the web research covers a place listed here, use it for texture — what to order, whether to book. Where it is silent, describe the place by its meal, price level and neighborhood rather than inventing specifics. Use each entry's Google Maps link as its url.

${placesDining.map(d => `**${d.city}**
${MEAL_GROUPS.map(meal => {
  const rows = d.meals[meal] ?? [];
  return rows.length ? `${meal}:\n${rows.map(formatDiningPlace).join('\n')}` : '';
}).filter(Boolean).join('\n')}`).join('\n\n')}

---
` : '';

    const groundedResearchContext = `
## GROUNDED RESEARCH DATA (From Live Web Search)

**CRITICAL INSTRUCTIONS:** The following is retrieved from live web search — treat it as FACTUAL GROUNDING.
- ONLY recommend places, activities, and restaurants that appear in this research
- Do NOT hallucinate establishment names or URLs
- For anything not in the research, use the fallback URL patterns in the system prompt
- The research states where its claims came from. Carry that through: name the operator behind a schedule, and keep the distinction between what is published and what travelers actually report.
- The research is deliberately wider than one itinerary needs. Do not work through it — choose from it, and leave most of it unused.
${sourcePlan?.tripCharacter ? `\n**What this trip is:** ${sourcePlan.tripCharacter}\n` : ''}${sourcePlan?.avoid?.length ? `
**What would make this itinerary feel canned to this traveler** — read before selecting, and check your draft against it:
${sourcePlan.avoid.map(a => `- ${a}`).join('\n')}

Including one of these anyway is a defensible call if the trip genuinely needs it, but then say why in the activity's description rather than presenting it as an ordinary pick.
` : ''}
---

### 🗺️ NEARBY DESTINATIONS, DAY TRIPS & TRANSPORTATION
${nearbyAndTransportResearch?.content || 'No nearby destinations/transport research available.'}

**Citations:**
${citeList(nearbyAndTransportResearch)}

---

### 📅 SEASONAL & PRACTICAL INFORMATION
${seasonalResearch?.content || 'No seasonal research available.'}

**Citations:**
${citeList(seasonalResearch)}

---

### 🧭 PLANNING, BOOKING, ACCESS & CONDITIONS
${planningResearch?.content || 'No planning research available.'}

**Use this section for:** bookingChecklist lead times and costs, summary.assumptions, transitNote content, and any permit, reservation, access restriction, seasonal window, or required gear/guiding the traveler must arrange. If this research says something must be booked months ahead, requires a permit, or needs equipment or a guide, that belongs in the itinerary — do not leave it out because it is not an attraction.

**Citations:**
${citeList(planningResearch)}

---

### ✈️ FLIGHT INFORMATION
${flightResearch?.content || 'No flight research available - use Google Flights for accurate pricing.'}

**Citations:**
${citeList(flightResearch)}

---

### 🎯 ACTIVITIES & THINGS TO DO
${activitiesResearch?.content || 'No activity research available.'}

**Citations:**
${citeList(activitiesResearch)}

---

### 🍽️ RESTAURANTS & FOOD
${restaurantsResearch?.content || 'No restaurant research available.'}

**Citations:**
${citeList(restaurantsResearch)}

---
${placesDiningContext}
### 🏨 ACCOMMODATION
${accommodationResearch?.content || 'No accommodation research available.'}

${stayBudgetSet
  ? `**User's Accommodation Budget:** ${budgetInfo.accommodation}`
  : `**User's Accommodation Budget:** not set. Choose good-value mid-range stays and never mention a budget in "why" or anywhere else.`}${groupNotes ? `\n**Who it must sleep:** ${travelersLabel}. Choose options that sleep the whole group, and price them for the whole group.` : ''}
${stayBudgetSet ? "**If prices exceed this range, note why and provide a budget alternative — but never a budget alternative in an area the research above calls unsafe.**" : "**Include a cheaper alternative where one exists — but never in an area the research above calls unsafe.**"}

**Citations:**
${citeList(accommodationResearch)}
`;

    // Two sourcing regimes. With live research, the model is held to it. Without,
    // it is told plainly that there is none and pointed at the search-URL
    // patterns — rather than being ordered to source from an empty document,
    // which leaves fabrication as the only way to satisfy the instruction.
    const researchInstructions = hasGroundedResearch
      ? `## Research Requirements

Use the grounded research data below to find real establishment names, accurate prices, and working URLs. For every activity, hotel, restaurant, and booking link, use URLs from the research — falling back to the search URL patterns if a direct URL is not available. Do not invent establishment names or fabricate URLs.

## GROUNDED RESEARCH (CRITICAL - READ BEFORE PROCEEDING)

You have been provided with LIVE WEB SEARCH RESULTS at the start of the user message below. This is your FACTUAL GROUND TRUTH. Where it attributes a claim — an operator behind a timetable, an authority behind a fee — that attribution is part of the fact and travels with it.

**STRICT RULES - YOU MUST FOLLOW THESE:**

1. **ONLY recommend activities, tours, restaurants, and hotels that appear in the grounded research data**
2. **Use the URLs and citations provided in the research** - Do NOT make up URLs
3. **Do NOT introduce new facts** beyond what is provided in the research
4. **Do NOT hallucinate establishment names** that don't appear in the research
5. **When citing sources**, use the actual URLs from the research citations
6. **For restaurants near activities**, use Google Maps search URLs for the neighborhood:
   - Format: https://www.google.com/maps/search/?api=1&query=restaurants+near+NEIGHBORHOOD+CITY
7. **The only name you may use that the research did not surface is a place already in this itinerary** — the hut, lodge, or hotel the traveler is booked into that night, when they eat there because nothing else is within reach. Naming that stay's own dining room is grounded; inventing a nearby restaurant is not.
8. **If the research is thin for part of the trip, say less rather than more.** Fewer, sourced recommendations beat a full-looking day built on invention. Where that leaves a meal or a slot open, say in summary.assumptions what the traveler can do with it — not that the research was thin.
9. **The research attributes its claims, and sometimes reports a conflict** — a published timetable saying one thing and recent travelers saying another. Do not silently pick one or split the difference. Plan on the more conservative of the two, and put the discrepancy in summary.assumptions or the relevant transitNote so the traveler knows to confirm it. This is only for places that stay in the plan: a place you leave out because of a conflict is simply not mentioned. Anything the research flagged as found in only one place is a soft fact: state it as such rather than as a schedule to build a day around.`
      : `## Research Requirements (NO LIVE RESEARCH AVAILABLE)

Live web search returned nothing for this trip, so there is no research document — do not refer to one.

**STRICT RULES - YOU MUST FOLLOW THESE:**

1. **Recommend only long-established, well-known places you are confident actually exist** and have operated for years. Prefer institutions over recent openings, which you cannot verify are still trading.
2. **Never invent a direct URL.** You have no citations to draw on, so every link must be built from the search URL patterns below — a search URL that resolves is correct; a guessed booking or restaurant homepage is not.
3. **Do not state prices, opening hours, or availability as fact.** Give ranges and label them estimates.
4. **Prefer a neighborhood or a dish over a specific restaurant** when you are unsure a particular establishment is still open.
5. **For restaurants near activities**, use Google Maps search URLs for the neighborhood:
   - Format: https://www.google.com/maps/search/?api=1&query=restaurants+near+NEIGHBORHOOD+CITY`;

    // The trip-specific tail of the system prompt. This sits AFTER the cached
    // core in the `system` array, so the theme name, the research regime, and
    // the date-stamped booking URLs can vary per request without invalidating
    // the cached prefix.
    const tripSystemContext = `## Trip-Specific Context

${themeContext ? themeContext + "\n\n" : ""}${researchInstructions}

**If something specific isn't in the research, use these SEARCH URL patterns as fallback:**
- Places: https://www.google.com/maps/search/?api=1&query=PLACE+NAME+CITY
- Restaurants: their own website or reservation page (OpenTable, Resy) when the research gives one; otherwise the Places pattern — never a Tripadvisor link for a restaurant, even when the research cites one
- Hikes: the trail's AllTrails page (https://www.alltrails.com/trail/...) when the research gives one; otherwise omit bookingUrl and tag the activity "hiking" — never a Google Maps link for a hike
- Tours: https://www.getyourguide.com/s/?q=TOUR+DESCRIPTION+CITY
- Hotels: https://www.booking.com/searchresults.html?ss=HOTEL+NAME+CITY${startDate ? `&checkin=${formatDateForBooking(startDate)}` : ''}${endDate ? `&checkout=${formatDateForBooking(endDate)}` : ''}
- Vacation rentals: https://www.airbnb.com/s/NEIGHBORHOOD--CITY/homes${startDate && endDate ? `?checkin=${formatDateForBooking(startDate)}&checkout=${formatDateForBooking(endDate)}` : ''}
- Flights: https://www.google.com/travel/flights?q=flights+from+${departureCity ? departureCity.replace(/\s+/g, '+') : 'ORIGIN'}+to+DESTINATION${startDate ? `+departing+${formatDateForBooking(startDate)}` : ''}${endDate ? `+returning+${formatDateForBooking(endDate)}` : ''}

Output ONLY the JSON object. No text before or after it.`;

    const userPrompt = `Here are my travel planning inputs:

<user_inputs>
${userInputsBlock}
</user_inputs>

Create a comprehensive, well-researched travel itinerary based on these preferences. Be opinionated and specific - tell me exactly what I should do.`;

    // Runtime kill switch. Edge functions only deploy from main, so if the split
    // path misbehaves in production the fix has to be something that does not
    // require a deploy: set ITINERARY_SPLIT_GENERATION=off and every request
    // reverts to the single-call path.
    const splitGenerationEnabled =
      (Deno.env.get("ITINERARY_SPLIT_GENERATION") ?? "").trim().toLowerCase() !== "off";

    // ── Shared prompt pieces ────────────────────────────────────────────────
    // `system` is byte-identical for the skeleton call and every day slice, so
    // all of them share the one cached core entry.
    const systemBlocks = [
      { type: "text", text: ITINERARY_SYSTEM_CORE, cache_control: { type: "ephemeral" } },
      { type: "text", text: tripSystemContext },
    ];

    // The grounded research leads every user turn and carries the second cache
    // breakpoint. The skeleton call writes that entry; the day slices then read
    // it at a tenth of the price instead of re-prefilling several thousand
    // tokens of research each. Only sent when it actually holds research —
    // otherwise it is section headers wrapped around "No activity research
    // available", which costs tokens and reads as a document the model failed
    // to use.
    const researchBlocks: ContentBlock[] = [];
    if (hasGroundedResearch && groundedResearchContext) {
      researchBlocks.push({
        type: "text",
        text: groundedResearchContext,
        cache_control: { type: "ephemeral" },
      });
      console.log("Injected grounded research context into the user message");
    }

    // Media (images/videos) - use public URLs from storage. Anthropic takes an
    // image block with a `source`; `image_url` is the OpenAI shape and 400s here.
    // These go to the skeleton call only: they inform the destination and the
    // trip's overall character, both of which the skeleton fixes for everyone
    // else. They sit after the research breakpoint, so they cannot disturb the
    // prefix the slices match against.
    const mediaBlocks: ContentBlock[] = [];
    const mediaWithUrls = media?.filter(item => item.url && item.type === 'image') || [];
    for (const item of mediaWithUrls) {
      if (item.url) {
        mediaBlocks.push({ type: "image", source: { type: "url", url: item.url } });
      }
    }
    if (mediaWithUrls.length > 0) {
      console.log(`Attached ${mediaWithUrls.length} image(s) to the skeleton request`);
    }

    // ── Pass 1: the skeleton ────────────────────────────────────────────────
    // Everything that spans the trip, plus the day roster. The roster is the
    // load-bearing part: day slices run in parallel and cannot see each other,
    // so if they each picked their own restaurants they would converge on the
    // same top-rated places. Assigning every name here, in one context that can
    // see the whole trip, makes uniqueness structural instead of something the
    // model has to track across ~9,800 tokens.
    const skeletonInstruction = `${userPrompt}

## THIS CALL: PLAN ONLY — DO NOT WRITE THE DAYS

The itinerary is written in passes and this is pass 1: the day roster and where the traveler sleeps. Separate passes write each day's activities and dining prose, the hotel options for each base, and the summary, budget, flights, booking checklist and alternatives — so do NOT produce a "days" array, hotel options, a summary, a budget, flights, a bookingChecklist or alternatives here.

Call the \`emit_trip_plan\` tool. Its input takes these fields — and **there is NO "days" key**: writing out the days here is the one thing this pass must not do.

{
  "stays": [
    { "location": "Ponta Delgada", "nights": 5, "area": "old town near the marina" }
  ],
  "asked": [{ "place": "Sete Cidades", "inTrip": true }],
  "dayPlan": [
    {
      "dayNumber": 1,
      "title": "Arrival and Ponta Delgada",
      "location": "Ponta Delgada",
      "area": "city center and marina",
      "anchors": ["Portas da Cidade square", "Mercado da Graça market", "Sunset at the marina"],
      "transitNote": "Pick up rental car at PDL Airport",
      "hoursOut": 6,
      "dining": {
        "Morning": ["Café do Mar", "Pastelaria Garrett"],
        "Afternoon": ["Restaurante A Tasca"],
        "Evening": ["Tony's Restaurant", "Restaurante Muchacho"]
      }
    }
  ],
  "notes": [ ... ],
  "routeSummary": "The crater-rim walk needs a clear morning, so it sits mid-trip with a spare day after it."
}

**stays decides where the traveler sleeps; a later pass picks the hotels within it.** One entry per base, in trip order, nights adding up to the trip's nights, matching the days' locations. area is the safe, established neighborhood that suits the days spent there — never one the research calls unsafe. Set fixedStay (the establishment's name) only when the trip must sleep at one specific place — a hut, refuge, lodge, camp, boat, or a hotel where meals are included or nothing else is within reach — and use that same name wherever the dayPlan has the traveler eat there. notes is optional: short sentences the traveler must act on or accept that come from how you planned the days, following the summary.assumptions rules (name the day, say what to do, nothing about the research itself).${noFlight ? "" : `

**gateways names the airports, for the live fare search.** arrive: the IATA code(s) of the airport(s) the traveler flies into for day 1, as the flight research names them for where day 1 begins. leave: the code(s) they fly home from after the last day — the same as arrive unless the trip ends somewhere else. ${dateFlexibility === "strict" ? "" : "month: the month and year this plan is for (e.g. \"March 2027\"), within any month or season the traveler asked for. "}Example: { "arrive": ["PDL"], "leave": ["PDL"]${dateFlexibility === "strict" ? "" : `, "month": "March 2027"`} }`}

**asked accounts for every place and activity the traveler named.** Go through their notes and list each one. Leaving one out is a last resort: plan what it needs first. If any day is spare (a second free day somewhere they did not ask for), it goes to a place they did ask for, or to one more night of acclimatising before the hardest day. A long transfer is a reason to stay the night, not to skip the place; when one way of doing it is too rough for them (a dune buggy), go and do the gentle version. When one really cannot be done well on this trip, set inTrip to false and tell them why in leftOut; that sentence is shown to them.

**dayPlan replaces the "days" array for this pass:**
- One entry per day of the trip. The number of entries IS the trip length — decide it from the duration constraints above.${calendar.length ? `
- **Each day falls on the date in the TRIP CALENDAR above.**${commitments.length ? " Before choosing anything else, put every FIXED event on the day of its date — on each of its days if it spans several — as that day's first anchor, and name it in the day's title. Then plan the free days around them." : ""}` : ""}
- dayNumber, title, location and transitNote are the same fields as in the days[] schema. Omit transitNote on days with no travel and no backup to name.
- **area is the one neighborhood, zone or valley the day clusters in** — a few words. A day lives in its area. Sequence the days so the trip flows through the destination: consecutive days sit in adjacent areas or along the route, and once the trip leaves an area it does not double back. The exceptions are the gateway for departure, and a hub city the way to the next region really runs through: go back through it once, on purpose. This ordering cannot be fixed later — the day passes write days independently and cannot move them.
- **CHECK THAT EACH DAY CAN BE DONE, in this order, by this traveler.** hoursOut is the honest count from setting out to being done: door to door travel, waiting, and every anchor. Above 12 is for a day that is worth it. Whether another can follow depends on the place and on who is going. sleepAltitudeM and highestPointM are where the day sleeps and the highest point it reaches, in metres, from the research or the place's known altitude; write them on every day that sleeps or goes above 2,000 m (a pass on a drive counts) and leave them out below that. On the last day of a trip that flies home, journeysBeforeFlightHome is how many separate journeys have to work before the long flight home leaves (a lodge boat and then a domestic flight is 2; one domestic flight is 1; a taxi to the airport is 0), and hoursToFlightHome is the hours by road, rail or water from where the traveler wakes to the airport that flight leaves from, traffic included. Two or more journeys, or several hours on the road, usually means the order, or the last night, could be better: a place a long drive away belongs earlier in the trip, on the way through. The flight home leaves on the last day: no title or note speaks of a day after it. Then read the altitudes down the days against the altitude rule in the guidelines, and reorder if they break it. The fix for a day that comes too high too soon is more acclimatising before it, never dropping it. Check too that things run when the day needs them: boats that only go out in the morning, a market on one weekday, a last train.
- **anchors are the 1-4 activities that define the day** — short names copied from the research, each with a word on where it sits (e.g. "Jerónimos cloisters, Belém"). THIS IS ALSO WHERE ACTIVITY UNIQUENESS IS DECIDED: the day passes cannot see each other's days, so an activity that anchors two days will be written twice. Before finishing, read back over the whole array exactly as with restaurants — no anchor may repeat across days, and every anchor must sit in or near its day's area. Every anchor gets scheduled, so together they must fit the day's hours: an outing of 5 hours or more is that day's only big anchor, and often its only one. A bad-weather backup is never an anchor; name it in the transitNote.
- **dining holds the ASSIGNED RESTAURANT NAMES for that day's three periods — names only.** No descriptions, no prices, no URLs; pass 2 writes those from the research.
- **EVERY ENTRY MUST BE A REAL ESTABLISHMENT'S PROPER NAME, copied from the research.** "Ristorante Il Cavatappi", "Osteria del Beccaccino", "Bar Il Molo" are names. "Trattoria in Varenna village", "Dinner at a lakeside ristorante", "a family-run osteria", "Lakefront café" are CATEGORY DESCRIPTIONS, not names. A category description is never acceptable — not as a top pick, not as a second option, not to complete a day. It is the same failure as inventing a restaurant, and it is worse than leaving the slot empty, because the traveler is handed a search box instead of a table.
- **RUNNING OUT OF NAMES IS AN ACCEPTABLE OUTCOME. PADDING IS NOT.** If the research does not contain enough named establishments to fill every period, leave the extra periods out — give an empty array, or omit the period key. A trip with nine real named restaurants and twelve empty slots is correct. A trip with twenty-one filled slots where half are categories is a failure. Where a meal left empty would catch the traveler out (nothing open for hours, food to be carried), add a note naming the day and what to do instead; breakfast at the stay, a meal on a flight or a town full of places to eat needs no note. Do not say the research ran short.
${hasPlacesDining ? `- **THE RESEARCH INCLUDES A "DINING FROM GOOGLE MAPS" SECTION** with confirmed-operating places grouped by city and meal period. Draw on it directly — its Breakfast lists exist precisely because web articles skip breakfast. For any day spent in a city that section covers, fill every period with a real name from it or from the web research; an empty period there is a shortfall, not caution. Leave a period empty only where the traveler is genuinely out of reach of restaurants — a hut, a boat, a remote trail — or the lists for that place are exhausted.
- **CHOOSE DINING FOR FIT, NOT FAME.** Each Maps list labels its entries well-known or quieter find. Do not default to the most-reviewed name: match the traveler's food & drink preferences and the trip's character, and where a quieter find or a place from the web research fits as well as the obvious pick, take it — the traveler could have found the famous one in a two-second Maps search; the quieter one is the recommendation they came for. Use the well-known names where reliability is what the day needs: the first meal after landing, a night when everything else is closed, a group that wants safe.` : ''}
- Give 1 or 2 names per period. The first is the top pick. Add a second ONLY when a real, separate alternative exists within reach of where the traveler actually is at that hour — one real option beats two where the second is filler.
- **THIS IS WHERE RESTAURANT UNIQUENESS IS DECIDED, AND IT CANNOT BE FIXED LATER.** The day passes run independently and cannot see each other's choices. Before you finish, read back over the entire dayPlan: if the same establishment appears on two different days, or twice in one day, replace one of them with a different place from the research.
- The ONLY name that may legitimately repeat is a stay's own dining room — a hut, refuge, lodge, ryokan, safari camp, boat, or hotel where meals are included or nothing else is within reach. Where that is genuinely where the traveler eats, repeat it and say which stay it is.
- Every name must come from the grounded research, or be the traveler's own lodging for that night. Never invent one to fill a slot.
- **ASSIGN EACH MEAL WHERE THE TRAVELER WILL BE AT THAT HOUR.** The day's area and anchors say where that is, and the research and Places lists carry each restaurant's neighborhood or address — read them. A meal beside the day's anchors is the right assignment; a famous name across town is the wrong one, however good. This is how a local plans a day, and it cannot be fixed later either.
- Match the meal to the period (Morning = breakfast, Afternoon = lunch, Evening = dinner), and vary cuisine and vibe day to day — within reach of each day's area, never at the cost of proximity.

Put all of this in the \`emit_trip_plan\` tool call. Do not write the itinerary out as text.`;

    // ── Pass 1b: the trip details ──────────────────────────────────────────
    // Started the moment the plan lands and run alongside the review and the
    // day writers. Each part sees the finished roster and stays, so the budget
    // prices the stays actually chosen and the checklist books what the days
    // actually contain. Three calls rather than one: a single call writing all
    // of it measured over 65s in production, past the point the days finish,
    // and output is written serially — three thirds run in parallel.
    type DetailsPart = "overview" | "costs" | "bookings";
    const DETAILS_PARTS: DetailsPart[] = ["overview", "costs", "bookings"];
    // What each call has to come back with; anything else missing (the extra
    // ideas) is not worth asking twice for on its own.
    const DETAILS_NEEDED: Record<DetailsPart, string[]> = {
      overview: ["summary", ...(noFlight ? [] : ["flights"])], costs: ["budget"], bookings: ["bookingChecklist"],
    };
    // The fields each call owns. The answers are merged, so a stray empty
    // "flights" from the budget call must not replace the real one.
    const DETAILS_OWN: Record<DetailsPart, string[]> = {
      overview: ["summary", "alternatives", "flights"], costs: ["budget"], bookings: ["bookingChecklist"],
    };
    const detailsFields = (part: DetailsPart, plan: { dayCount: number; notes: string[] }) => {
      const nights = "for the nights the roster spends in each place";
      if (part === "overview") return `- **summary** — duration is ${plan.dayCount} day${plan.dayCount === 1 ? "" : "s"}. highlights are the trip's top experiences, each one an anchor (or a fixed event) that the roster above puts on a day, named as the roster names it — never a place or activity that no day in the roster includes, however well it suits the destination. weather is what to expect on the trip's dates, from the seasonal research, following the summary.weather rule. assumptions holds the constraints the traveler must accept from the research (conditions, access, conflicts the research reported), following the summary.assumptions rules; reservations and permits go in the booking checklist, which another call writes. If this destination calls for special vaccines or malaria tablets, a visa or entry form, or has a government warning about a place on this route, that is one of the entries, in one sentence; otherwise say nothing about health or entry at all.${plan.notes.length ? ` These planner's notes are already added to assumptions, so do not restate them in any wording: ${JSON.stringify(plan.notes)}. They count towards the five a trip should have, so write at most ${Math.max(1, 5 - plan.notes.length)} more.` : ""} Leave totalBudget out: it is filled in from the budget.
- **alternatives** — additions that fit around this plan without replacing a day.
- **flights** — ${noFlight ? "no flight is needed: set skip to true and options to []." : "routed to where day 1 begins and home from where the last day ends."}`;
      if (part === "costs") return `- **budget** — price the Accommodation line from the stays above ${nights}, Activities from what the roster actually does, and Flights from the flight research and the traveler's flight budget. Every line's range and the total are PER PERSON: what one traveler pays${travelersLabel === "Not specified" || travelersLabel === "Solo traveler" ? "" : ` (${travelersLabel})`}, with shared costs such as rooms, rental cars and private guides split evenly across everyone going. The page labels them per person and works out the total for the whole party itself, so never give group totals in the ranges. Every amount is in US dollars, written "$1,234": convert local prices (C$, €, £, ¥ and the like) to US dollars and never mix two currencies. The total is one range that adds up every line, flights included, never "X plus Y flights".${stayBudgetSet && (noFlight || flightBudgetSet) ? "" : ` ${NO_BUDGET_RULE}`}`;
      return `- **bookingChecklist** — what in THIS plan has a real lead time: the stays above, ${noFlight ? "" : "flights, "}and any anchor or restaurant in the roster that the research says needs booking, a permit or a reservation.`;
    };
    const buildDetailsInstruction = (
      plan: { roster: unknown; accommodation: unknown; dayCount: number; notes: string[] },
      part: DetailsPart,
    ) => `${userPrompt}

## THIS CALL: TRIP DETAILS — PASS 1B

This trip is already planned: its ${plan.dayCount} days and its stays are below and are FIXED. Do not re-plan them, and do not write days, a dayPlan or accommodation. Other calls write the rest of the trip-level details; this call writes ONLY the fields listed below.

<day_roster>
${JSON.stringify(plan.roster)}
</day_roster>

<accommodation>
${JSON.stringify(plan.accommodation ?? [])}
</accommodation>

Call the \`emit_trip_details\` tool with ONLY these fields, each following the schema and the strict rules in the system prompt exactly:
${detailsFields(part, plan)}

Put this in the \`emit_trip_details\` tool call. Do not write it out as text.`;

    // ── Pass 1c: the places to stay ────────────────────────────────────────
    // The plan decides where the traveler sleeps; this writes the hotel and
    // rental options for those bases. Off the plan's critical path: it runs
    // alongside the review and the day writers.
    const buildRouteInstruction = (plan: { dayPlan?: unknown[]; stays?: unknown }, problems: string[], fixedDays: number[]) => `${userPrompt}

## THIS CALL: CHECK THE ROUTE

This trip is planned, one entry per day, and nothing has been written from it yet. Decide whether this order gives each big day what it needs to go well, the way someone who has guided this route for years would, and change only what has to change. **Never solve a problem by taking the thing out.** What the traveler came for stays, high mountains included: the answer to altitude is to acclimatise for it. Do not write days, hotels or anything else.

<day_roster>
${JSON.stringify((plan.dayPlan ?? []).map((d, i) => {
      const { dining: _dining, ...day } = d as Record<string, unknown>;
      return { ...day, dayNumber: i + 1, date: calendar[i]?.label };
    }))}
</day_roster>

<stays>
${JSON.stringify(plan.stays ?? [])}
</stays>
${problems.length ? `
**These problems were found in the plan. Fix the cause if the route allows it** (the advice in them is for when it does not). To put a missing place in, give it a day by rewriting a lesser one, with what it needs before it:
${problems.map(p => `- ${p}`).join("\n")}
` : ""}
Look for:
1. **Altitude** — the altitude rule in the guidelines. First check the altitudes themselves: a day that sleeps or goes above 2,000 m and does not say so is a mistake to correct. The usual repairs are swapping two bases so the lower comes first, spending the arrival night in a lower town nearby, moving the highest outing later, or, when the trip is too short for any of those, turning a lesser day before it into an acclimatising one (a gentle walk above the town, a lower valley).
2. **Backtracking** — an area visited twice when once would do, or legs in an order that adds hours. Going back through a hub city because the flights, trains or roads to the next region run through it is right: never remove that stop unless a direct way really exists.
3. **Timing** — something that does not run at the hour, on the weekday or in the season the day needs it: a boat that only goes out in the morning after a four-hour drive, a site closed that day, a connection that cannot be made.
4. **Conditions** — anything else about these places on these dates that the order ignores: the big outdoor day with no spare day behind it in an unsettled season, a strenuous day in the worst heat or straight after a night flight, a mountain road driven after dark, a flight within a day of diving.
5. **The way home** — a last day where a boat, a small plane, a single daily flight or a drive of several hours has to work before a long flight home. Move that whole region earlier so the trip ends where departures are frequent, or give up a lesser day for a last night in the gateway.
6. **A better order of the regions** — step back from the days and look for one that is clearly better: a whole region moved earlier or later, or the loop run the other way. Moving a region is one change even when it renumbers most of the days: put its days together in "order" and rewrite the journeys in, out and home. Do it when the other order is clearly better on the points above, taken together, and the research or common knowledge says the flights or roads it needs exist.

**Fit the route to this place and these travelers, not to a template.** The numbers in the guidelines are where to start, and what this trip is decides: how fit and how used to height they are, the pace they asked for, what the days in between are like, how reliable the weather and the transport are, how many days there are. Two hard days in a row can be the best plan (a trek, a clear spell, fit people already acclimatised, no spare day without losing something they came for) or a poor one (tired legs, a first time at height, an easy day already in the plan that could sit between them). The one thing never traded away is safety: no order may bring a high night or a high climb sooner than a body can take.

The points above are where to look, not a checklist to satisfy: weigh how much each one matters here. Think it through before you answer. If none is a real problem, answer with "verdict": "ok": that is the normal outcome. Never change a route for taste, or for a gain too small for the traveler to notice.

Otherwise answer with "verdict": "change" and the smallest change that really fixes it (a whole region moved is fine when that is the fix; patching around a wrong order is not):
- "order": every current day number once, in the new order, when days move. Days 1 and ${plan.dayPlan?.length ?? 0} stay where they are${fixedDays.length ? `, and so ${fixedDays.length > 1 ? "do days" : "does day"} ${fixedDays.join(", ")}, which hold${fixedDays.length > 1 ? "" : "s"} a fixed event and cannot be changed at all` : ""}. The number of days and the airports the trip starts and ends at cannot change: the flight home leaves on day ${plan.dayPlan?.length ?? 0}, and nothing comes after it.
- "days": the days whose content changes, by their NEW dayNumber, with only the fields that change. Moving a day changes how the traveler reaches it and the day after it: rewrite the transitNote (and the title or anchors, if they mention the old journey) of every day whose previous day is now a different one, and of the last day, with its journeysBeforeFlightHome and hoursToFlightHome, when the trip now ends from somewhere else. When a day's location changes, give its title, area, anchors, sleepAltitudeM and highestPointM too (0 when low), and sleepsAt when the night moves.
- Keep everything the traveler asked for, and any order they asked for: a change that takes one of those places out is not used. Every new anchor comes from the research. The titles and notes are read by the traveler: write about the trip, never about the change.`;

    const buildStaysInstruction = (plan: { roster: unknown; stays: unknown; only?: { index: number; base: unknown } }) => `${userPrompt}

## THIS CALL: PLACES TO STAY — PASS 1C

This trip is already planned: its days and where the traveler sleeps are below and are FIXED. Do not re-plan them, and do not write days, a summary, a budget, flights or a checklist.

<day_roster>
${JSON.stringify(plan.roster)}
</day_roster>

<stays>
${JSON.stringify(plan.stays ?? [])}
</stays>

${plan.only
  ? `Other calls write the other bases. THIS CALL WRITES ONLY BASE ${plan.only.index + 1}: ${JSON.stringify(plan.only.base)}. Call the \`emit_stays\` tool with an "accommodation" array of exactly ONE entry — that base, with the same location and nights —`
  : `Call the \`emit_stays\` tool with the "accommodation" array: exactly one entry per base above, in the same order, with the same location and nights,`} following the accommodation schema and every strict rule in the system prompt (safe areas, hotels and vacation rentals, the traveler's budget and group). Choose options in or beside each base's area, close to where its days are spent. Where a base has a fixedStay, that establishment is the primary option.

Put this in the \`emit_stays\` tool call. Do not write it out as text.`;

    type DayPlanEntry = {
      dayNumber?: number;
      title?: string;
      location?: string;
      area?: string;
      anchors?: string[];
      transitNote?: string;
      dining?: Record<string, string[]>;
    };
    type Skeleton = Record<string, unknown> & {
      dayPlan?: DayPlanEntry[];
      days?: unknown[];
      accommodation?: unknown;
      stays?: unknown;
      notes?: unknown;
      asked?: unknown;
    };

    // ── Stream plumbing ─────────────────────────────────────────────────────
    // The response goes back before any model work starts, so the client's
    // fetch resolves immediately rather than waiting out the skeleton call. A
    // failure after this point marks the job errored and closes the stream
    // without [DONE]; the client already treats a stream that stops short as
    // recoverable and polls the job, which is where it finds the error.
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    const pump = (async () => {
      let clientConnected = true;
      let emitted = "";

      const forward = async (chunk: string) => {
        if (!clientConnected) return;
        try {
          await writer.write(encoder.encode(chunk));
        } catch {
          clientConnected = false;
        }
      };

      // Accumulate what the client is sent so the persisted copy and the
      // streamed copy can never disagree.
      const emit = async (text: string) => {
        if (!text) return;
        emitted += text;
        await forward(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      };

      // Phase timings as SSE comment lines, which the app's reader and every
      // proxy skip: they make a request's phases measurable from outside,
      // without access to the function logs.
      const beacon = (name: string) => forward(`: t ${name} ${since(t0)}\n\n`);

      const modelStart = Date.now();
      const failedDays: number[] = [];
      let skeletonTokens = 0;
      let detailsTokens = 0;
      let sliceTokens = 0;
      let sliceCount = 0;
      let dayCount = 0;

      const persistComplete = async () => {
        if (!jobId) return;
        const { error: saveError } = await supabaseAdmin.from("itinerary_jobs").update({
          status: "complete",
          content: emitted,
          updated_at: new Date().toISOString(),
        }).eq("id", jobId);
        if (saveError) console.error("Failed to persist itinerary result:", saveError);
      };

      // The pre-split path: one streaming call that writes the whole itinerary
      // serially. Kept because edge functions only deploy from main, so there is
      // no way to try the split path on a branch first — this is both the kill
      // switch and the landing place when the skeleton pass fails.
      // Streaming splits usage across events: message_start carries the input
      // side, the final message_delta the cumulative output. Accumulated here
      // and recorded once the stream ends.
      // This path is not covered by the stay safety check: it streams the
      // itinerary to the client as it is written, so there is no point at
      // which a flagged stay could still be replaced. The prompt's own safety
      // rule still applies, and the path only runs when the plan pass fails or
      // ITINERARY_SPLIT_GENERATION=off.
      let singleCallUsage: Record<string, number> = {};
      let singleCallModel = MODEL;
      const runSingleCall = async () => {
        const response = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": ANTHROPIC_API_KEY,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
            ...SONNET.headers,
          },
          body: JSON.stringify({
            model: MODEL,
            system: systemBlocks,
            messages: [{
              role: "user",
              content: [...researchBlocks, ...mediaBlocks, { type: "text", text: userPrompt }],
            }],
            max_tokens: scaleTokens(SONNET, 32000),
            ...SONNET.writeFields,
            stream: true,
          }),
        });

        if (!response.ok) {
          const body = await response.text().catch(() => "");
          throw new Error(`Anthropic single-call failed: ${response.status} ${body.slice(0, 300)}`);
        }

        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const jsonStr = line.slice(6).trim();
            if (jsonStr === "[DONE]") continue;
            try {
              const event = JSON.parse(jsonStr);
              if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
                await emit(event.delta.text);
              }
              const stop = event.type === "message_delta" ? event.delta?.stop_reason : null;
              if (stop && stop !== "end_turn") {
                console.error(`Single-call generation did not finish cleanly: stop_reason=${stop}`);
              }
              if (event.type === "message_start" && event.message?.model) {
                singleCallModel = event.message.model;
              }
              if (event.type === "message_start" && event.message?.usage) {
                const u = event.message.usage;
                console.log(`[timing] cache single_call: read=${u.cache_read_input_tokens ?? 0} ` +
                  `write=${u.cache_creation_input_tokens ?? 0} uncached_input=${u.input_tokens ?? 0}`);
                singleCallUsage = { ...singleCallUsage, ...u };
              }
              if (event.type === "message_delta" && event.usage?.output_tokens) {
                singleCallUsage.output_tokens = event.usage.output_tokens;
              }
            } catch { /* skip malformed lines */ }
          }
        }
      };

      // The stays, read once more for safety before anything is written out
      // (see _shared/staySafety.ts). Flagged picks are replaced on the plan
      // itself, so the day writers and the persisted copy both see the safe
      // version, and the traveler is told which area was steered away from.
      // Returns the names that were removed, so a meal at a hotel that is no
      // longer in the plan can be taken out too. What the traveler is told
      // about the change goes to stayNotes, which ends up in
      // summary.assumptions (the summary is written by another pass).
      const stayNotes: string[] = [];
      // The plan being written. The hotels and details start on the plan as it
      // came; when the route pass then changes it, they start again on the new
      // one and whatever the first run still returns is ignored.
      let activePlan: Skeleton | null = null;
      const checkStays = async (current: Skeleton): Promise<Set<string>> => {
        const { accommodation, changes } = await checkStaySafety({
          accommodation: current.accommodation, // set by runStays
          destination: resolvedCities.join(", ") || "the destination",
          research: accommodationResearch?.content ?? "",
          travelersLabel,
          budget: stayBudgetSet ? `${budgetInfo.label} (${budgetInfo.accommodation})` : "not set by the traveler (mid-range)",
          dates: startDate && endDate
            ? { checkin: formatDateForBooking(startDate), checkout: formatDateForBooking(endDate) }
            : undefined,
          apiKey: ANTHROPIC_API_KEY,
          costs,
          timePhase,
        });
        // The route changed while this ran: these are hotels for the old one.
        if (changes.length === 0 || current !== activePlan) return new Set();
        current.accommodation = accommodation;
        stayNotes.push(...describeChanges(changes));
        return new Set(changes.map(c => c.removed.trim().toLowerCase()));
      };

      // Pass 1c. Writes the hotel options for the plan's bases (or keeps the
      // ones the plan wrote itself). Each base is its own call, run in
      // parallel: every call sees the whole trip but writes one base, so a
      // three-base trip takes as long as a one-base one. Resolves true once
      // current.accommodation holds the options; never rejects.
      const writeStays = async (current: Skeleton, roster: unknown): Promise<boolean> => {
        try {
          if (Array.isArray(current.accommodation) && current.accommodation.length > 0) return true;
          const bases = Array.isArray(current.stays) ? current.stays : [];
          const start = Date.now();
          const callFor = (only?: { index: number; base: unknown }) => {
            const label = only ? `stays_${only.index + 1}` : "stays";
            return callAnthropicJson({
              apiKey: ANTHROPIC_API_KEY,
              system: systemBlocks,
              userContent: [...researchBlocks, { type: "text", text: buildStaysInstruction({ roster, stays: current.stays, only }) }],
              toolName: STAYS_TOOL.name,
              maxTokens: only ? 3000 : 6000,
              label,
            }).then(result => {
              costs.addAnthropic(label, result.model, result.usage);
              const acc = (result.data as { accommodation?: unknown }).accommodation;
              return Array.isArray(acc) ? acc : [];
            }, err => {
              console.error(`[split] ${label} failed:`, err);
              return [] as unknown[];
            });
          };
          const written = bases.length > 1
            // A base whose call failed is left out rather than costing the others.
            ? (await Promise.all(bases.map((base, index) => callFor({ index, base })))).map(a => a[0]).filter(Boolean)
            : await callFor();
          timings.stays = Date.now() - start;
          console.log(`[timing] stays: ${timings.stays}ms (${bases.length} base(s))`);
          if (written.length === 0) throw new Error("no places to stay were written");
          current.accommodation = written;
          void beacon("stays_written");
          return true;
        } catch (err) {
          console.error("[split] places to stay failed — shipping without them:", err);
          void beacon("stays_failed");
          return false;
        }
      };

      // The stay safety check on what writeStays produced. Resolves to the
      // names it removed, or null when there were no places to stay.
      const removedStayNames = new Set<string>();

      // Live fares, started once the plan names its airports (startFares).
      // Resolves to null when there is nothing to search or no answer.
      let faresPromise: Promise<LiveFares | null> = Promise.resolve(null);
      const startFares = (current: Skeleton, dayCount: number) => {
        if (noFlight || !fareSource || origins.length === 0) return;
        const gateways = (current.gateways ?? {}) as { arrive?: unknown; leave?: unknown; month?: unknown };
        const arriveAt = Array.isArray(gateways.arrive) ? gateways.arrive.map(String) : [];
        const leaveFrom = Array.isArray(gateways.leave) ? gateways.leave.map(String) : [];
        const window = fareWindow(
          { dateFlexibility, startDate, endDate, flexibleDays, targetMonth, durationFlexibility },
          dayCount,
          typeof gateways.month === "string" ? gateways.month : null,
        );
        if (!arriveAt.length || !window) {
          console.log(`[fares] not searched: ${!arriveAt.length ? "the plan named no airport" : "no dates to search"}`);
          return;
        }
        const start = Date.now();
        faresPromise = liveFares({ ...fareSource, origins, arriveAt, leaveFrom, window, flightDirectness })
          .then(fares => {
            timings.live_fares = Date.now() - start;
            if (fares) {
              costs.addFlightSearches(fares.provider, "live_fares", fares.searches);
              console.log(`[fares] ${fares.provider} ${fares.outbound}–${fares.return}${fares.picked ? " (picked)" : ""}: ${fares.results.map(r => `${r.origin} ${r.options[0]?.price}`).join(", ")} in ${timings.live_fares}ms`);
            }
            void beacon(fares ? "live_fares" : "live_fares_none");
            return fares;
          }, err => {
            console.error("[fares] lookup failed:", err);
            return null;
          });
      };
      const runStays = async (current: Skeleton, written: Promise<boolean>): Promise<Set<string> | null> => {
        if (!(await written)) return null;
        const removed = await checkStays(current);
        for (const n of removed) removedStayNames.add(n);
        void beacon("stays_checked");
        return removed;
      };

      // Pass 1b, one promise per part. None rejects — they are awaited only
      // after the days, and an unhandled rejection in the meantime would take
      // the isolate down. null means that part failed; the tail then ships a
      // renderable stand-in for it.
      // The overview (with flights) needs only the plan; the budget and the
      // checklist price and book the stays, so they start once the hotels are
      // written (or with the plan's stays outline if that failed). They do
      // not wait for the safety check: a checklist item naming a stay it
      // removed is dropped when the tail is built.
      const runDetails = (
        plan: { roster: unknown; stays: unknown; dayCount: number; notes: string[] },
        staysWritten: Promise<boolean>,
        current: Skeleton,
      ) =>
        DETAILS_PARTS.map(async part => {
          if (part !== "overview") await staysWritten;
          // The budget prices its Flights line from live fares when they are
          // in. It already waited for the hotels, so this rarely waits at all.
          const fares = part === "costs" ? await settleBy(faresPromise, Date.now() + 15_000) : null;
          const faresBlock = fares?.ok ? faresForPrompt(fares.value) : "";
          const accommodation = Array.isArray(current.accommodation) && current.accommodation.length
            ? current.accommodation : plan.stays;
          const start = Date.now();
          const label = `trip_details_${part}`;
          // Started on a route that has since changed: nothing reads this.
          if (current !== activePlan) return null;
          const write = (only: string[] = []) => callAnthropicJson({
            apiKey: ANTHROPIC_API_KEY,
            system: systemBlocks,
            // The inspiration images shape the summary's vibe and highlights,
            // as they did when the plan call wrote the summary.
            userContent: [
              ...researchBlocks,
              ...(part === "overview" ? mediaBlocks : []),
              { type: "text", text: buildDetailsInstruction({ ...plan, accommodation }, part) + (faresBlock ? `\n\n${faresBlock}` : "") +
                (only.length ? `\n\nThe other fields are already written. This time write only: ${only.join(", ")}.` : "") },
            ],
            toolName: TRIP_DETAILS_TOOL.name,
            maxTokens: 4000,
            label,
          }).then(result => {
            detailsTokens += result.outputTokens;
            costs.addAnthropic(label, result.model, result.usage);
            return result;
          });
          return write().then(async result => {
            let data = result.data as Record<string, unknown>;
            const needed = missingFields(data, DETAILS_NEEDED[part]);
            if (needed.length) {
              const only = [...needed, ...(part === "overview" ? missingFields(data, ["alternatives"]) : [])];
              console.warn(`[split] ${label} left out ${only.join(", ")} (stop=${result.stopReason}, ${result.outputTokens} tokens, wrote: ${Object.keys(data).join(", ") || "nothing"})`);
              void beacon(`${label}_incomplete`);
              // What came back first still ships if the second ask is late.
              const again = await settleBy(write(only), Math.min(Date.now() + 25_000, t0 + FINISH_BY_MS - 1_000));
              if (again.ok) {
                const extra = again.value.data as Record<string, unknown>;
                const still = new Set(missingFields(extra, only));
                data = { ...data, ...Object.fromEntries(only.filter(f => !still.has(f)).map(f => [f, extra[f]])) };
              } else console.error(`[split] ${label} second ask ${again.timedOut ? "not back in time" : `failed: ${String(again.error)}`}`);
            }
            timings[label] = Date.now() - start;
            console.log(`[timing] ${label}: ${timings[label]}ms`);
            void beacon(label);
            return Object.fromEntries(Object.entries(data).filter(([k]) => DETAILS_OWN[part].includes(k)));
          }, err => {
            console.error(`[split] ${label} failed — shipping a stand-in:`, err);
            void beacon(`${label}_failed`);
            return null;
          });
        });

      // The details as they ship: the pass's answer (or a stand-in when it
      // failed or ran out of time), the plan's stays, the notes collected
      // along the way, and the research sources. Keys in the order the
      // single-call schema writes them.
      const buildFullTail = async (
        detailsPromises: Promise<Record<string, unknown> | null>[],
        staysPromise: Promise<Set<string> | null>,
        current: Skeleton,
        dayCountForFallback: number,
        extraNotes: string[],
      ): Promise<Record<string, unknown>> => {
        const stays = await settleBy(staysPromise, t0 + FINISH_BY_MS);
        const haveStays = stays.ok && stays.value !== null && Array.isArray(current.accommodation);
        if (!haveStays) {
          console.error(`[split] places to stay ${stays.ok ? "failed" : "not ready in time"}`);
          extraNotes = ["The places to stay could not be prepared in time — regenerate this version to fill them in.", ...extraNotes];
        }
        // Each part is taken if it is ready by the deadline; a late or failed
        // part is replaced on its own rather than costing the others.
        const settled = await Promise.all(detailsPromises.map(p => settleBy(p, t0 + FINISH_BY_MS)));
        const late = settled.flatMap((r, i) => !r.ok && r.timedOut ? [DETAILS_PARTS[i]] : []);
        if (late.length) {
          console.error(`[split] trip details not ready by ${Math.round(FINISH_BY_MS / 1000)}s: ${late.join(", ")}`);
        }
        const parts = settled.map(r => r.ok ? r.value : null);
        const merged = parts.some(Boolean) ? Object.assign({}, ...parts.filter(Boolean)) as Record<string, unknown> : null;
        const asked = askedOf(current.asked);
        const finalDays = (current.dayPlan ?? []) as RouteDay[];
        const planNotes = withoutLeftOutRepeats(planNotesOf(current), asked, finalDays);
        const written = (merged?.summary ?? null) as { assumptions?: unknown } | null;
        if (Array.isArray(written?.assumptions)) {
          written!.assumptions = withoutLeftOutRepeats(written!.assumptions.filter((n): n is string => typeof n === "string"), asked, finalDays);
        }
        const details = completeTripDetails(
          merged,
          {
            destination: resolvedCities.join(", ") || "Your trip",
            dayCount: dayCountForFallback,
            noFlight: !!noFlight,
          },
          [...leftOutNotes(asked, finalDays), ...stayNotes, ...extraNotes],
          planNotes,
        );
        // The checklist was written before the safety check finished; never
        // send the traveler to book a stay it removed.
        if (removedStayNames.size > 0 && Array.isArray(details.bookingChecklist)) {
          details.bookingChecklist = (details.bookingChecklist as { item?: unknown }[]).filter(c => {
            const text = String(c?.item ?? "").toLowerCase();
            return ![...removedStayNames].some(n => n && text.includes(n));
          });
        }
        const fullTail: Record<string, unknown> = {
          summary: details.summary,
          budget: details.budget,
          flights: details.flights,
          accommodation: haveStays ? current.accommodation : [],
          bookingChecklist: details.bookingChecklist,
        };
        if (details.alternatives !== undefined) fullTail.alternatives = details.alternatives;
        if (researchSources.length) fullTail.sources = researchSources;
        // Live fares replace the flights the research wrote, and when their
        // dates were picked for the traveler they become the plan's dates.
        const fares = await settleBy(faresPromise, t0 + FINISH_BY_MS);
        if (fares.ok && fares.value) applyLiveFares(fullTail, fares.value);
        else if (!fares.ok && fares.timedOut) console.error("[fares] not back in time — keeping the research's flights");
        return fullTail;
      };

      // Pass 1. Returns null when the plan can't be produced or parsed, which
      // sends the request down the single-call path rather than failing it.
      const trySkeleton = async (): Promise<Skeleton | null> => {
        try {
          const skeletonStart = Date.now();
          const skeletonResult = await callAnthropicJson({
            apiKey: ANTHROPIC_API_KEY,
            system: systemBlocks,
            userContent: [...researchBlocks, ...mediaBlocks, { type: "text", text: skeletonInstruction }],
            // Forcing the plan tool is what makes the roster structurally
            // unskippable: the cached system prompt describes a "days" array at
            // length, and left to prose the model writes that instead and drops
            // the request onto the slow single-call path.
            toolName: TRIP_PLAN_TOOL.name,
            // Headroom for the per-day area + anchors the roster now carries;
            // a cap a long trip can reach would truncate the plan mid-tool-call.
            maxTokens: 9000,
            label: "skeleton",
            // Streamed only to time it: how long the model spends before its
            // first token (reading the research, or queueing) against how long
            // it spends writing the plan.
            stream: true,
          });
          timings.skeleton_generation = Date.now() - skeletonStart;
          void beacon("plan_done");
          skeletonTokens = skeletonResult.outputTokens;
          {
            const { sentAt, firstTokenAt, doneAt, attempts } = skeletonResult.timing;
            const u = skeletonResult.usage;
            const planDays = Array.isArray((skeletonResult.data as Skeleton).dayPlan) ? (skeletonResult.data as Skeleton).dayPlan!.length : 0;
            const writeMs = firstTokenAt ? doneAt - firstTokenAt : null;
            const planStats = {
              attempts,
              wait_ms: firstTokenAt ? firstTokenAt - sentAt : null,
              write_ms: writeMs,
              output_tokens: u.output_tokens ?? 0,
              tokens_per_s: writeMs ? Math.round((u.output_tokens ?? 0) / (writeMs / 1000)) : null,
              input_uncached: u.input_tokens ?? 0,
              cache_read: u.cache_read_input_tokens ?? 0,
              cache_write: u.cache_creation_input_tokens ?? 0,
              days: planDays,
              stop: skeletonResult.stopReason,
            };
            console.log("[timing] plan " + JSON.stringify(planStats));
            // A comment line, ignored by the client like the phase beacons.
            void forward(`: u plan ${JSON.stringify(planStats)}\n\n`);
          }
          costs.addAnthropic("skeleton", skeletonResult.model, skeletonResult.usage);
          console.log(`[timing] skeleton_generation: ${timings.skeleton_generation}ms`);

          const parsed = skeletonResult.data as Skeleton;
          const hasPlan = Array.isArray(parsed.dayPlan) && parsed.dayPlan.length > 0;
          // The cached system prompt describes a "days" array in detail, so the
          // likeliest miss is the model writing that instead of dayPlan. That is
          // not a failure worth throwing away: it means the plan pass already
          // wrote the whole itinerary, and re-running it as a single call — what
          // used to happen — pays twice for one result. The caller uses those
          // days directly.
          const hasDays = Array.isArray(parsed.days) && parsed.days.length > 0;
          if (!hasPlan && !hasDays) {
            throw new Error(
              `skeleton returned neither dayPlan nor days (top-level keys: ${Object.keys(parsed).join(", ") || "none"})`,
            );
          }
          if (!hasPlan) {
            console.warn("[split] skeleton wrote a full days array instead of dayPlan — using it as-is");
          }
          return parsed;
        } catch (err) {
          console.error("[split] skeleton pass failed — falling back to single-call generation:", err);
          return null;
        }
      };

      try {
        // Comment lines are ignored by the client's SSE reader and by every
        // proxy in between; this just puts a byte on the wire immediately so
        // nothing idles the connection out during the skeleton call.
        await forward(": generating\n\n");
        await beacon("research_done");

        if (!splitGenerationEnabled) {
          console.log("[split] disabled by ITINERARY_SPLIT_GENERATION=off");
        }
        let skeleton = splitGenerationEnabled ? await trySkeleton() : null;

        if (!skeleton) {
          if (tier !== "full") {
            // The single-call fallback streams the whole itinerary in one
            // unredacted pass — a preview must never take it. Fail the job
            // instead; the client's retry path handles the rest. (This also
            // means ITINERARY_SPLIT_GENERATION=off and PAYWALL=on cannot be
            // combined for free users.)
            throw new Error("Generation failed before day planning — please retry");
          }
          await runSingleCall();
          costs.addAnthropic("single_call", singleCallModel, singleCallUsage);
          await forward("data: [DONE]\n\n");
          timings.model_generation = Date.now() - modelStart;
          timings.total = since(t0);
          console.log("[timing] summary " + JSON.stringify({
            ...timings,
            mode: "single_call",
            output_chars: emitted.length,
            theme: themeVariant?.id ?? "default",
            grounded: hasGroundedResearch,
            client_disconnected: !clientConnected,
          }));
          finalizeCosts({ mode: "single_call", theme: themeVariant?.id, grounded: hasGroundedResearch, batchId, jobId });
          await persistComplete();
          return;
        }

        // Two plan slips the later passes cannot see, fixed before any of them
        // starts: an activity anchoring two days (each day writer sees only
        // its own, so it would be written twice), and stays whose nights miss
        // part of the trip (the hotel and budget passes write exactly the
        // bases they are given).
        const anchorFindings: string[] = [];
        if (Array.isArray(skeleton.dayPlan) && skeleton.dayPlan.length > 0) {
          // Dated events first: each goes on the day its date falls on, so the
          // dedupe below sees them where they belong and leaves a multi-day
          // event on every one of its days.
          const commitmentFindings = pinCommitments(skeleton.dayPlan, commitments, calendar);
          if (commitmentFindings.length) console.log("[plan-check] fixed events: " + JSON.stringify(commitmentFindings));
          anchorFindings.push(...commitmentFindings);
          anchorFindings.push(...dedupeAnchors(skeleton.dayPlan, commitmentKeeper(commitments, calendar)));
          if (anchorFindings.length) console.log("[plan-check] repeated anchors: " + JSON.stringify(anchorFindings));
          const stays = Array.isArray(skeleton.stays) ? skeleton.stays as PlanStay[] : [];
          const fixedStays = stays.length ? reconcileStayNights(skeleton.dayPlan, stays) : null;
          if (fixedStays) {
            const show = (list: PlanStay[]) => list.map(st => `${st.location}:${st.nights}`).join(", ");
            console.log(`[plan-check] stay nights repaired for ${skeleton.dayPlan.length} days: ${show(stays)} → ${show(fixedStays)}`);
            skeleton.stays = fixedStays;
          }
        }

        // Can the trip be done in this order? (See _shared/routeChecks.ts.)
        const routeProblems = checkRoute((skeleton.dayPlan ?? []) as RouteDay[]);
        // Only for the route pass: a day's writer cannot add a day.
        const asked = askedOf(skeleton.asked);
        const askedFor = askedProblems(asked, (skeleton.dayPlan ?? []) as RouteDay[]);
        const forRoutePass = [...routeProblems.map(p => p.finding), ...askedFor];
        console.log(`[route] asked for ${asked.length}, ${askedFor.length} not found in the plan`);
        if (forRoutePass.length) console.log("[route] problems: " + JSON.stringify(forRoutePass));

        // Pass 1b runs alongside everything below, and is only awaited when the
        // tail is emitted. It starts on the plan as written, unless the route
        // is known to need work: then it waits for the route pass, rather than
        // choosing hotels for nights that are about to move.
        const skeletonDays = Array.isArray(skeleton.days) ? skeleton.days : [];
        const startDetails = (current: Skeleton) => {
          activePlan = current;
          stayNotes.length = 0;
          removedStayNames.clear();
          const note = altitudeNote((current.dayPlan ?? []) as RouteDay[]);
          // First, so it is never the note that is cut (see planNotesOf).
          if (note) current.notes = [note, ...planNotesOf(current)];
          const planForDetails = (current.dayPlan?.length ?? 0) > 0 ? current.dayPlan! : skeletonDays.map((d, i) => {
            const day = (d ?? {}) as Record<string, unknown>;
            return { dayNumber: i + 1, title: day.title, location: day.location, transitNote: day.transitNote };
          });
          const staysWritten = writeStays(current, planForDetails);
          return {
            staysPromise: runStays(current, staysWritten),
            detailsPromises: runDetails({
              roster: planForDetails,
              stays: current.stays,
              dayCount: planForDetails.length,
              notes: planNotesOf(current),
            }, staysWritten, current),
          };
        };
        // The fares need only the airports and the trip's length, which the
        // route pass cannot change.
        startFares(skeleton, skeleton.dayPlan?.length || skeletonDays.length);
        let details = forRoutePass.length ? null : startDetails(skeleton);

        // The plan pass wrote the finished days rather than a roster. Emit them
        // and stop — there is nothing left for pass 2 to do.
        if ((skeleton.dayPlan?.length ?? 0) === 0 && skeletonDays.length > 0) {
          const { staysPromise, detailsPromises } = details ??= startDetails(skeleton);
          const removedStays = (await settleBy(staysPromise, t0 + FINISH_BY_MS)).ok ? removedStayNames : new Set<string>();
          if (removedStays.size > 0) {
            for (const day of skeletonDays as { periods?: { dining?: { name?: unknown }[] }[] }[]) {
              for (const period of day?.periods ?? []) {
                if (Array.isArray(period?.dining)) {
                  period.dining = period.dining.filter(d => !removedStays.has(String(d?.name ?? "").trim().toLowerCase()));
                }
              }
            }
          }
          const fullTail = await buildFullTail(detailsPromises, staysPromise, skeleton, skeletonDays.length, []);

          // Preview tiers: days past the free limit exist here in full, so the
          // real content is persisted privately and only title-level
          // placeholders are emitted. Resume simply replays the private copy.
          const freeLimit = tier === "full" ? skeletonDays.length
            : tier === "preview_primary" ? Math.min(FREE_PRIMARY_DAYS, skeletonDays.length)
            : 0;
          const emittedDays = skeletonDays.map((raw, i) => {
            const day = (raw ?? {}) as Record<string, unknown>;
            const dayNumber = typeof day.dayNumber === "number" ? day.dayNumber : i + 1;
            if (i < freeLimit) return { ...day, dayNumber };
            return {
              dayNumber,
              title: typeof day.title === "string" ? day.title : `Day ${dayNumber}`,
              location: typeof day.location === "string" ? day.location : "",
              ...(typeof day.transitNote === "string" ? { transitNote: day.transitNote } : {}),
              periods: [],
              locked: true,
            };
          });

          const tail: Record<string, unknown> = { ...fullTail };
          if (tier !== "full") {
            const { visible, lockedCounts } = redactChecklist(fullTail.bookingChecklist, tier);
            if (fullTail.bookingChecklist !== undefined) tail.bookingChecklist = visible;
            tail.access = {
              tier,
              lockedDayCount: emittedDays.length - freeLimit,
              lockedBookingCounts: lockedCounts,
            };
            if (jobId) {
              const { error: privError } = await supabaseAdmin.from("itinerary_jobs_private").upsert({
                job_id: jobId,
                content: JSON.stringify({ days: skeletonDays, ...fullTail }),
                resume_state: null,
                updated_at: new Date().toISOString(),
              });
              if (privError) console.error("Failed to persist private job state:", privError);
            }
          }

          const tailJson = JSON.stringify(tail);
          await emit('{"days":' + JSON.stringify(emittedDays));
          await emit(tailJson.length > 2 ? "," + tailJson.slice(1) : "}");
          await forward("data: [DONE]\n\n");
          timings.model_generation = Date.now() - modelStart;
          timings.total = since(t0);
          console.log("[timing] summary " + JSON.stringify({
            ...timings,
            mode: "skeleton_complete",
            day_count: skeletonDays.length,
            skeleton_output_tokens: skeletonTokens,
            details_output_tokens: detailsTokens,
            output_chars: emitted.length,
            theme: themeVariant?.id ?? "default",
            grounded: hasGroundedResearch,
            client_disconnected: !clientConnected,
          }));
          finalizeCosts({ mode: tier === "full" ? "skeleton_complete" : `skeleton_complete_${tier}`, dayCount: skeletonDays.length, theme: themeVariant?.id, grounded: hasGroundedResearch, batchId, jobId });
          await persistComplete();
          return;
        }

        // ── Read the plan back before writing it out ──────────────────────
        // A planner reads their own draft before committing to it, and the
        // roster is the only thing there is to read: days stream to the client
        // as they finish, so by the time day three exists it has already been
        // sent. Pacing, sequencing, what got included and what got missed are
        // all decided here anyway.
        //
        // The findings do NOT go back through a second plan pass. That was the
        // first design and it could not fit: the plan call costs ~77s of a
        // ~150s wall clock, so regenerating it lands the request at ~197s
        // before a single day is written, and production duly timed out with
        // the revision in flight. Findings go to the day writers instead —
        // they choose each day's activities, so "day 1 is too packed after a
        // train journey" is theirs to act on, and routing it there costs no
        // wall clock at all rather than a second plan. What a day's writer
        // cannot fix, the order of the days and where each night is, goes to
        // the route pass beside this one, which answers with the changes only.
        //
        // Haiku, because noticing a problem is recognition rather than
        // authorship. Fails open at every step: any error, any unparseable
        // answer, or a request already too far into its budget, and the plan
        // proceeds unreviewed.
        const reviewPlan = async (current: Skeleton): Promise<string[]> => {
          const plan = current.dayPlan ?? [];
          if (plan.length === 0) return [];

          // The review is worth ~11s only while there is time left to write the
          // days it comments on. Past this point the days are what matter, and
          // a review that pushes them over the wall costs the traveler the
          // whole itinerary to improve a plan they will never see.
          const elapsed = since(t0);
          if (elapsed > REVIEW_BUDGET_CUTOFF_MS) {
            console.warn(`[critique] skipped — ${Math.round(elapsed / 1000)}s elapsed of a ` +
              `${Math.round(WALL_CLOCK_BUDGET_MS / 1000)}s budget, leaving the time to the days`);
            return [];
          }

          try {
            // area and anchors give the repetition and geography checks real
            // substance — on titles alone the review could only catch
            // title-level repeats.
            const rosterForReview = plan.map((e, i) => ({
              day: i + 1,
              date: calendar[i]?.label,
              title: e.title,
              location: e.location,
              area: e.area,
              anchors: e.anchors,
              transitNote: e.transitNote,
            }));

            // Deliberately not the whole userInputsBlock. The review needs what
            // the traveler wanted, not every field they filled in, and the
            // prompt is on the critical path.
            const reviewLevelCheck = activityReviewCheck(preferences.adventureLevel, preferences.activityLevel);
            const critiquePrompt = `You are reading a travel plan before it gets written up, the way a senior planner reads a junior's draft. You are not rewriting it — you are saying what is wrong with it.

The traveler asked for: ${durationContext}, ${stayBudgetSet ? `${budgetInfo.label} budget` : "no budget given"}, ${dateContext}.
Interests: ${interests?.join(" > ") || "none stated"}. Atmosphere: ${atmosphere?.join(", ") || "none stated"}. Adventure level: ${adventureLabel || "none stated"}. Traveling as: ${travelersLabel}.${groupNotes ? " Check that stays, tables and transport fit the whole group." : ""}
In their words: ${tripNotes || "nothing further"}
${sourcePlan?.tripCharacter ? `What this trip actually is: ${sourcePlan.tripCharacter}` : ""}${sourcePlan?.avoid?.length ? `\n\nThings that would make this feel canned to this traveler:\n${sourcePlan.avoid.map(a => `- ${a}`).join("\n")}` : ""}

The plan, one entry per day:
${JSON.stringify(rosterForReview)}

Look for these specifically:
1. **Pacing** — a day whose anchors cannot all fit in its hours (two outings of 5 hours or more is always too much), a backup listed as an anchor, every day the same intensity, a heavy day scheduled on arrival, a long run with no let-up, or a final day that assumes an evening the traveler does not have.
2. **Geography** — a day whose stops are scattered across the map, or a move that costs more of the day than it gives back.
3. **Fit** — anything on the canned list above, or an inclusion that contradicts something the traveler explicitly asked for, including an outing clearly easier or harder than the level they gave.
4. **Omission** — something they said they came for that appears nowhere, or lands so late that one bad weather day would take it from them.
5. **Repetition** — two days that would read almost identically to the person living them.${commitments.length ? `
6. **Fixed events** — the traveler is attending ${commitments.map(c => c.name).join("; ")} on the dates given. Each plan entry carries its date: an event day with a long hike, a big outing or a far-off anchor around the event, or a free day crammed so full that the event day pays for it.` : ""}${reviewLevelCheck ? `
${commitments.length ? 7 : 6}. ${reviewLevelCheck}` : ""}

Report **at most the three most significant** problems, worst first. Each must name its day number and the concrete fix, in ONE sentence of AT MOST 250 characters — anything longer is cut off mid-word before the writer sees it, so edit yourself down rather than being truncated. A plan with nothing wrong is a normal outcome — say so rather than filling the quota.

Every finding will be handed to the writer of that specific day, who chooses that day's activities, their emphasis, and how full the day is — and nothing else. The order of the days and where each night is spent are being checked by someone else, and the day's location, title, and restaurants cannot be moved by anyone downstream of you. So "arrive somewhere else", "go to a different town", or "swap this restaurant" are wasted findings that will be ignored; "within Varenna, skip the lakefront promenade and take the chestnut-forest trail above the town instead" is one the writer can act on. Phrase every fix as what to do differently WITHIN where the day already is. Never suggest dropping what the traveler came for because it is high, hard or early: say how to make that day go well.

Respond with ONLY JSON:
{"verdict": "ok", "findings": []}
or
{"verdict": "revise", "findings": ["Day 3: ...", "Day 5: ..."]}`;

            const critiqueResponse = await timePhase("plan_critique", () =>
              fetch("https://api.anthropic.com/v1/messages", {
                method: "POST",
                headers: {
                  "x-api-key": ANTHROPIC_API_KEY,
                  "anthropic-version": "2023-06-01",
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  ...HAIKU_REQUEST,
                  messages: [{ role: "user", content: critiquePrompt }],
                  // Three one-sentence findings. The first cut allowed 900 and
                  // got six sprawling ones back, which cost latency to generate
                  // and then had to be trimmed anyway. 520 is the old 400 plus
                  // the ~30% more tokens Haiku 5.5 counts for the same text.
                  max_tokens: 520,
                }),
              }));

            if (!critiqueResponse.ok) {
              console.error("[critique] failed:", critiqueResponse.status);
              return [];
            }
            const critiqueData = await critiqueResponse.json();
            costs.addAnthropic("plan_critique", HAIKU_REQUEST.model, critiqueData.usage);
            const raw = responseText(critiqueData).replace(/```[a-z]*\n?/gi, "").trim();
            const parsed = JSON.parse(raw);
            // A finding that overruns the clamp gets cut at a sentence or word
            // boundary, not mid-word: the first production run shipped
            // "skipping Varen…" and "remove the Bel…" into day-writer prompts,
            // where an amputated instruction reads as noise exactly where it
            // was supposed to read as direction.
            const clampFinding = (f: string): string => {
              const t = f.trim();
              if (t.length <= 300) return t;
              const cut = t.slice(0, 300);
              const sentenceEnd = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "));
              if (sentenceEnd > 150) return cut.slice(0, sentenceEnd + 1);
              const wordEnd = cut.lastIndexOf(" ");
              return (wordEnd > 0 ? cut.slice(0, wordEnd) : cut) + "…";
            };
            const findings: string[] = Array.isArray(parsed?.findings)
              ? parsed.findings
                  .filter((f: unknown): f is string => typeof f === "string" && f.trim().length > 0)
                  .map(clampFinding)
                  .slice(0, 3)
              : [];
            if (parsed?.verdict !== "revise" || findings.length === 0) {
              console.log("[critique] plan passed review");
              return [];
            }
            console.log(`[critique] ${findings.length} finding(s):`, JSON.stringify(findings));
            return findings;
          } catch (err) {
            console.error("[critique] skipped:", err);
            return [];
          }
        };

        // The route pass. Resolves to the repaired route, or null when the
        // plan stands: nothing to change, no time, or a fix the checks turn
        // down. Never rejects.
        const fixRoute = async (current: Skeleton, problems: string[]) => {
          const days = (current.dayPlan ?? []) as RouteDay[];
          if (days.length < 3) return null;
          if (since(t0) > ROUTE_START_CUTOFF_MS) {
            console.warn(`[route] skipped, ${Math.round(since(t0) / 1000)}s elapsed; ${problems.length} problem(s) go to the day writers`);
            return null;
          }
          const fixedDays = [...placeCommitments(commitments, calendar).byDay.keys()].filter(d => d <= days.length);
          const bases = Array.isArray(current.stays) ? current.stays.length : 0;
          // Ends whichever call is still going once there is an answer.
          const done = new AbortController();
          const instruction = buildRouteInstruction(current, problems, fixedDays);
          const check = (label: string, think: boolean | "quick") => callAnthropicJson({
            apiKey: ANTHROPIC_API_KEY,
            system: systemBlocks,
            userContent: [...researchBlocks, { type: "text", text: instruction }],
            toolName: ROUTE_TOOL.name,
            // Thinking counts towards the limit.
            maxTokens: bases >= 3 ? 7000 : 2500,
            label,
            think,
            signal: done.signal,
          }).then(result => {
            costs.addAnthropic(label, result.model, result.usage);
            // A comment line like the plan's: whether the thinking earns its cost.
            const routeStats = {
              ms: result.timing.doneAt - result.timing.sentAt, thought: result.thought, output_tokens: result.outputTokens,
              problems: problems.length, verdict: result.data.verdict, stop: result.stopReason,
              ...(think === "quick" ? { backup: true } : {}),
            };
            console.log("[timing] route " + JSON.stringify(routeStats));
            void forward(`: u route ${JSON.stringify(routeStats)}\n\n`);
            return result.data;
          });
          const deadline = Math.min(Date.now() + ROUTE_MAX_WAIT_MS, t0 + ROUTE_ANSWER_BY_MS);
          const answer = await settleWithBackup(
            // Three or more places to sleep is where the order is a real choice.
            check("route_fix", bases >= 3),
            () => check("route_fix_backup", "quick"),
            deadline - ROUTE_BACKUP_MS,
            deadline,
          );
          done.abort();
          if (answer.usedBackup) console.log("[route] the full check was not back in time; using the quick one");
          if (!answer.ok) {
            console.error(`[route] ${answer.timedOut ? "not back in time" : `failed (${String(answer.error)})`}; keeping the plan's route`);
            void forward(`: u route ${JSON.stringify({ kept: answer.timedOut ? "timed_out" : "failed" })}\n\n`);
            return null;
          }
          if (answer.value.verdict !== "change") {
            console.log("[route] the plan's route stands");
            return null;
          }
          const fixed = applyRouteFix(days, Array.isArray(current.stays) ? current.stays as PlanStay[] : [], answer.value, fixedDays);
          if ("rejected" in fixed) {
            console.warn(`[route] fix turned down: ${fixed.rejected}`);
            void forward(`: u route ${JSON.stringify({ kept: "turned_down", why: fixed.rejected })}\n\n`);
            return null;
          }
          const lost = placesLost(asked, days, fixed.days);
          if (lost.length) {
            console.warn(`[route] fix turned down: it drops ${lost.join(", ")}, which the traveler asked for`);
            void forward(`: u route ${JSON.stringify({ kept: "turned_down", why: "drops a place asked for" })}\n\n`);
            return null;
          }
          console.log(`[route] changed: order ${fixed.order.join(",")}, rewrote ${[...fixed.patched].join(",") || "none"}; ` +
            `problems ${problems.length} → ${checkRoute(fixed.days).length}; stays ${fixed.stays.map(st => `${st.location}:${st.nights}`).join(", ")}`);
          return fixed;
        };

        // The hotels and their safety check run alongside the review and the
        // day writers (runStays); only the review and the route gate the days.
        const routeStart = Date.now();
        const [reviewFindings, fixedRoute] = await Promise.all([
          reviewPlan(skeleton),
          fixRoute(skeleton, forRoutePass),
        ]);
        void beacon("review_done");
        let planFindings = [...anchorFindings, ...reviewFindings];
        if (fixedRoute) {
          planFindings = renumberDays(planFindings, fixedRoute);
          // A new object, so the first run's hotels land on the old plan.
          skeleton = {
            ...skeleton,
            dayPlan: fixedRoute.days as DayPlanEntry[],
            // The nights follow the days it moved or rewrote.
            stays: reconcileStayNights(fixedRoute.days, fixedRoute.stays) ?? fixedRoute.stays,
            routeSummary: fixedRoute.routeSummary,
            notes: renumberDays(planNotesOf(skeleton).filter(n => n !== altitudeNote((skeleton!.dayPlan ?? []) as RouteDay[])), fixedRoute),
            accommodation: undefined,
          };
          planFindings.push(...dedupeAnchors(skeleton.dayPlan!, commitmentKeeper(commitments, calendar)));
          details = null;
          timings.route_fix = Date.now() - routeStart;
          void beacon("route_changed");
        }
        // What the route pass could not fix, each day's writer softens.
        planFindings.push(...checkRoute((skeleton.dayPlan ?? []) as RouteDay[]).map(p => p.finding));
        const { staysPromise, detailsPromises } = details ?? startDetails(skeleton);

        const dayPlan = skeleton.dayPlan ?? [];
        dayCount = dayPlan.length;

        // Normalise the roster: the day slices are addressed by position, so
        // dayNumber must be 1..N regardless of what the model wrote.
        const roster = dayPlan.map((entry, i) => ({
          dayNumber: i + 1,
          date: calendar[i]?.label,
          title: typeof entry.title === "string" ? entry.title : `Day ${i + 1}`,
          location: typeof entry.location === "string" ? entry.location : "",
          area: typeof entry.area === "string" ? entry.area : undefined,
          anchors: Array.isArray(entry.anchors)
            ? entry.anchors.filter((a): a is string => typeof a === "string" && a.trim().length > 0).slice(0, 6)
            : undefined,
          transitNote: typeof entry.transitNote === "string" ? withoutEmptyParts(entry.transitNote) || undefined : undefined,
          sleepAltitudeM: (entry as RouteDay).sleepAltitudeM,
          highestPointM: (entry as RouteDay).highestPointM,
          dining: entry.dining && typeof entry.dining === "object" ? entry.dining : {},
        }));

        // Uniqueness is enforced here, not left to the model — see
        // dedupeRosterDining. A stay's own dining room is exempt: the plan
        // names it as fixedStay wherever the traveler eats where they sleep.
        const lodgingNames = new Set<string>();
        for (const stay of (Array.isArray(skeleton.stays) ? skeleton.stays : []) as { fixedStay?: unknown }[]) {
          if (typeof stay?.fixedStay === "string" && stay.fixedStay.trim()) lodgingNames.add(stay.fixedStay.trim().toLowerCase());
        }
        for (const loc of (skeleton.accommodation as { options?: { name?: string }[] }[] | undefined) ?? []) {
          for (const opt of loc?.options ?? []) {
            if (opt?.name) lodgingNames.add(opt.name.trim().toLowerCase());
          }
        }

        const { assigned: takenList, dropped: droppedDuplicates } =
          dedupeRosterDining(roster, lodgingNames);
        if (droppedDuplicates.length) {
          console.warn(`[quality] dropped ${droppedDuplicates.length} duplicate roster name(s): ` +
            JSON.stringify(droppedDuplicates));
        }

        // Preview tiers write only the free prefix of the roster. Locked days
        // are emitted as title-only placeholders after the loop below, and
        // their prose is generated by resume-on-unlock — never here, never
        // speculatively.
        const freeDayLimit = tier === "full" ? roster.length
          : tier === "preview_primary" ? Math.min(FREE_PRIMARY_DAYS, roster.length)
          : 0;
        const lockedDayNumbers = roster.slice(freeDayLimit).map(d => d.dayNumber);

        const slices = planDaySlices(freeDayLimit);
        sliceCount = slices.length;
        console.log(`[timing] day slices: ${freeDayLimit}/${roster.length} days across ${slices.length} call(s)` +
          (lockedDayNumbers.length ? ` (${lockedDayNumbers.length} locked)` : ""));

        // The assigned names, before any day call has run. If these are already
        // generic ("Trattoria in Varenna village") the skeleton could not find
        // named establishments in the research; if they are real here but
        // generic in the finished itinerary, a day call ignored its assignment.
        // Without this the two failures are indistinguishable from the output.
        const rosterNames = roster.map(d => Object.values(d.dining ?? {}).flat());
        console.log("[quality] roster dining: " + JSON.stringify(rosterNames));

        // Measured after de-duplication, so duplicated should now always be 0.
        // If it is not, the enforcement above has a hole in it.
        const rosterSeen = new Map<string, number>();
        for (const name of rosterNames.flat()) {
          const key = String(name).trim().toLowerCase();
          if (key) rosterSeen.set(key, (rosterSeen.get(key) ?? 0) + 1);
        }
        const rosterDupes = [...rosterSeen.entries()].filter(([, n]) => n > 1);
        console.log(`[quality] roster uniqueness: slots=${rosterNames.flat().length} ` +
          `unique=${rosterSeen.size} duplicated=${rosterDupes.length} ` +
          (rosterDupes.length ? JSON.stringify(rosterDupes.map(([n, c]) => `${n} x${c}`)) : ""));

        // The whole roster goes to every slice: each one needs to know which
        // names belong to other days so it does not reach for them.
        const rosterJson = JSON.stringify(roster);
        // The summary is being written in parallel by pass 1b, so the day
        // writers get the stays and the planner's notes.
        const sharedPlanJson = JSON.stringify({
          // Why the days run in this order, so each day's overview can say what
          // it leads up to or recovers from.
          ...(typeof skeleton.routeSummary === "string" && skeleton.routeSummary ? { routeSummary: skeleton.routeSummary } : {}),
          stays: skeleton.stays,
          ...(Array.isArray(skeleton.notes) && skeleton.notes.length ? { notes: skeleton.notes } : {}),
        });

        // ── Pass 2: the days, in parallel ─────────────────────────────────
        const limit = makeLimiter(DAY_CALL_CONCURRENCY);
        const slicesStart = Date.now();
        // Map pins. Meals assigned from the dining backbone already carry
        // their location; the rest are looked up as each slice lands, so the
        // lookups overlap the slices still being written instead of queuing
        // behind the last one.
        const knownCoords = knownPlaceCoords(placesDining);
        const geocodeCache = new Map();
        // Called as each slice lands, so the deadline is counted from then.
        const pinSlice = (days: unknown[]) => geocodeDays(
          (days as Record<string, unknown>[]).map(d => {
            const n = (d as { dayNumber?: unknown })?.dayNumber;
            const entry = typeof n === "number" ? roster[n - 1] : undefined;
            return d && typeof d === "object" && !(d as { location?: unknown }).location && entry?.location
              ? Object.assign(d, { location: entry.location })
              : d as Record<string, unknown>;
          }),
          {
            apiKey: GOOGLE_PLACES_API_KEY,
            known: knownCoords,
            costs,
            phase: "places_geocode",
            cache: geocodeCache,
            deadline: geocodeDeadline(t0),
          },
        );
        // Two promises per slice: the written days, and the same days once
        // their map pins are looked up. Pins are a nicety; if they are still
        // running at the deadline the written days ship without them.
        const writtenPromises = slices.map(dayNumbers => limit(async () => {
          const label = `day${dayNumbers.join("+")}`;
          const sliceInstruction = buildSliceInstruction({
            userPrompt,
            sharedPlanJson,
            rosterJson,
            dayNumbers,
            takenList,
            findings: findingsForDays(planFindings, dayNumbers),
          });

          const result = await callAnthropicJson({
            apiKey: ANTHROPIC_API_KEY,
            system: systemBlocks,
            userContent: [...researchBlocks, { type: "text", text: sliceInstruction }],
            toolName: DAYS_TOOL.name,
            // A day runs ~1,200 output tokens, so this leaves generous headroom
            // per day in the slice. A cap that a 3-day slice can reach would
            // truncate the last day of the group.
            maxTokens: 2000 * dayNumbers.length + 1500,
            label,
          });
          costs.addAnthropic(`day_slice_${label}`, result.model, result.usage);
          const parsed = result.data as { days?: unknown[] };
          void beacon(`${label}_written`);
          return { days: dropOutingParts(parsed.days), tokens: result.outputTokens };
        }).then(
          value => ({ ok: true as const, value }),
          // Settled at creation, not at await. Every slice starts at once but
          // is awaited in trip order, so a later slice can reject while an
          // earlier one is still running — with no handler attached yet that
          // surfaces as an unhandled rejection and takes the isolate down.
          (error: unknown) => ({ ok: false as const, error }),
        ));
        // Outside the limiter: a slot belongs to a model call, not a lookup.
        const pinnedPromises = writtenPromises.map(written => written.then(async settled => {
          if (settled.ok) {
            try { await pinSlice(settled.value.days); } catch (err) { console.error("[geocode] slice pins failed:", err); }
          }
          return settled;
        }));

        // ── Assemble and emit in order ────────────────────────────────────
        // Days are awaited in trip order even though they complete out of
        // order, so the JSON goes out well-formed and progressively rather
        // than in one lump at the end.
        //
        // "days" is emitted FIRST and everything from the skeleton follows it.
        // JSON key order carries no meaning to the parser, and putting the
        // skeleton last means summary can be written once, at the end, already
        // knowing which days failed — rather than being emitted early and then
        // needing a second, contradictory copy appended.
        const assembledDays: Record<string, unknown>[] = [];

        // A day the model could not produce still gets its roster identity, so
        // the trip keeps its shape and the gap is named rather than silently
        // dropped. `periods: []` renders as an empty day, and the note added to
        // summary.assumptions below tells the traveler which day to regenerate.
        const placeholderDay = (dayNumber: number) => {
          const entry = roster[dayNumber - 1];
          failedDays.push(dayNumber);
          return {
            dayNumber,
            title: entry?.title ?? `Day ${dayNumber}`,
            location: entry?.location ?? "",
            ...(entry?.transitNote ? { transitNote: entry.transitNote } : {}),
            periods: [],
            generationFailed: true,
          };
        };

        await emit('{"days":[');

        for (let i = 0; i < slices.length; i++) {
          const dayNumbers = slices[i];
          let produced: Record<string, unknown>[] = [];
          // Bounded by the wall clock: a slice whose text is still being
          // written at FINISH_BY_MS becomes a placeholder, so the itinerary
          // closes properly instead of being cut off mid-JSON by the kill. A
          // slice that is written but still pinning ships as written.
          let timed = await settleBy(pinnedPromises[i], t0 + FINISH_BY_MS);
          if (!timed.ok) timed = await settleBy(writtenPromises[i], 0);
          if (!timed.ok) console.error(`[slice] ${dayNumbers.join("+")} not written by ${Math.round(FINISH_BY_MS / 1000)}s`);
          const settled = timed.ok
            ? timed.value
            : { ok: false as const, error: new Error(`not finished by ${Math.round(FINISH_BY_MS / 1000)}s`) };
          if (settled.ok) {
            sliceTokens += settled.value.tokens;
            produced = settled.value.days as Record<string, unknown>[];
          } else {
            // One slice failing must not cost the traveler the other six days.
            console.error(`[slice] ${dayNumbers.join("+")} failed:`, settled.error);
          }

          // Match returned days by their own dayNumber rather than by position:
          // a multi-day slice can emit them out of order, or hand back more days
          // than it was asked for, and either would silently mislabel a day if
          // we just took produced[k].
          const byNumber = new Map<number, Record<string, unknown>>();
          produced.forEach((d, idx) => {
            const claimed = (d as { dayNumber?: unknown })?.dayNumber;
            const key = typeof claimed === "number" ? claimed : dayNumbers[idx];
            if (typeof key === "number" && !byNumber.has(key)) byNumber.set(key, d);
          });

          for (let k = 0; k < dayNumbers.length; k++) {
            const dayNumber = dayNumbers[k];
            const raw = byNumber.get(dayNumber) ?? produced[k];
            const entry = roster[dayNumber - 1];
            let day: Record<string, unknown>;
            if (raw && typeof raw === "object" && Array.isArray((raw as { periods?: unknown }).periods)) {
              day = {
                ...raw,
                // Position is ours to guarantee, not the model's.
                dayNumber,
                title: (raw as { title?: string }).title || entry?.title || `Day ${dayNumber}`,
                location: (raw as { location?: string }).location || entry?.location || "",
              };
            } else {
              day = placeholderDay(dayNumber);
            }
            // A meal at a stay the safety check removed would send the
            // traveler back to the area it was removed from. The check runs
            // alongside the day writers, so this uses what it has found so far.
            if (removedStayNames.size > 0) {
              for (const period of (day.periods as { dining?: { name?: unknown }[] }[] | undefined) ?? []) {
                if (Array.isArray(period?.dining)) {
                  period.dining = period.dining.filter(d => !removedStayNames.has(String(d?.name ?? "").trim().toLowerCase()));
                }
              }
            }
            assembledDays.push(day);
            await emit(`${assembledDays.length > 1 ? "," : ""}${JSON.stringify(day)}`);
          }
        }

        // Locked days keep their roster identity — title, location, transit —
        // so the preview can tease them, but their periods were never
        // generated and there is nothing here to leak.
        for (const dayNumber of lockedDayNumbers) {
          const entry = roster[dayNumber - 1];
          const day = {
            dayNumber,
            title: entry?.title ?? `Day ${dayNumber}`,
            location: entry?.location ?? "",
            ...(entry?.transitNote ? { transitNote: entry.transitNote } : {}),
            periods: [],
            locked: true,
          };
          assembledDays.push(day);
          await emit(`${assembledDays.length > 1 ? "," : ""}${JSON.stringify(day)}`);
        }

        // The trip details, written after the days so the failure note below
        // can go into summary.assumptions directly. fullTail is the
        // unredacted version, persisted privately for resume; tail is what
        // actually ships. Name a failed day where the traveler will actually
        // read it, rather than shipping a blank day with no explanation.
        const plural = failedDays.length > 1;
        const fullTail = await buildFullTail(detailsPromises, staysPromise, skeleton, roster.length, failedDays.length > 0
          ? [`Day${plural ? "s" : ""} ${failedDays.join(", ")} could not be generated — regenerate the itinerary to fill ${plural ? "them" : "it"} in.`]
          : []);

        const tail: Record<string, unknown> = { ...fullTail };
        if (tier !== "full") {
          const { visible, lockedCounts } = redactChecklist(fullTail.bookingChecklist, tier);
          if (fullTail.bookingChecklist !== undefined) tail.bookingChecklist = visible;
          tail.access = {
            tier,
            lockedDayCount: lockedDayNumbers.length,
            lockedBookingCounts: lockedCounts,
          };
        }

        const tailJson = JSON.stringify(tail);
        await emit("]" + (tailJson.length > 2 ? "," + tailJson.slice(1) : "}"));

        await forward("data: [DONE]\n\n");

        timings.model_generation = Date.now() - modelStart;
        timings.day_slices_wall = Date.now() - slicesStart;
        timings.total = since(t0);
        console.log("[timing] summary " + JSON.stringify({
          ...timings,
          mode: "split",
          slice_count: sliceCount,
          day_count: dayCount,
          skeleton_output_tokens: skeletonTokens,
          details_output_tokens: detailsTokens,
          slice_output_tokens: sliceTokens,
          output_tokens: skeletonTokens + detailsTokens + sliceTokens,
          output_chars: emitted.length,
          failed_days: failedDays,
          theme: themeVariant?.id ?? "default",
          grounded: hasGroundedResearch,
          client_disconnected: !clientConnected,
        }));

        // The constraint this whole split risks: parallel slices converging on
        // the same restaurant. Log it so a regression shows up in production
        // logs instead of in a traveler's itinerary. The stay's own dining room
        // is excluded — repeating that is correct, not a collision.
        // lodgingNames was computed before the roster was de-duplicated.
        const seen = new Map<string, number>();
        for (const day of assembledDays) {
          for (const period of ((day.periods as { dining?: { name?: string }[] }[]) ?? [])) {
            for (const d of period?.dining ?? []) {
              const key = d?.name?.trim().toLowerCase();
              if (!key || lodgingNames.has(key)) continue;
              seen.set(key, (seen.get(key) ?? 0) + 1);
            }
          }
        }
        const duplicates = [...seen.entries()].filter(([, n]) => n > 1);
        console.log(`[quality] dining: unique=${seen.size} duplicated=${duplicates.length} ` +
          (duplicates.length ? JSON.stringify(duplicates.map(([name, n]) => `${name} x${n}`)) : ""));

        finalizeCosts({ mode: tier === "full" ? "split" : `split_${tier}`, dayCount, theme: themeVariant?.id, grounded: hasGroundedResearch, batchId, jobId });

        // Persist the finished itinerary for reconnecting clients.
        await persistComplete();

        // Preview runs bank everything a resume-on-unlock needs: the
        // unredacted content so far, and the exact inputs the day-slice calls
        // were made with — the slices consume the research verbatim, so
        // without it an unlock would have to pay for research twice.
        if (tier !== "full" && jobId) {
          const writtenDays = assembledDays.filter(d => !(d as { locked?: boolean }).locked);
          const { error: privError } = await supabaseAdmin.from("itinerary_jobs_private").upsert({
            job_id: jobId,
            content: JSON.stringify({ days: writtenDays, ...fullTail }),
            resume_state: {
              batchId: batchId ?? jobId,
              themeVariant: themeVariant ?? null,
              roster,
              lockedDayNumbers,
              takenList,
              planFindings,
              sharedPlanJson,
              userPrompt,
              systemBlocks,
              researchBlocks,
            },
            updated_at: new Date().toISOString(),
          });
          if (privError) console.error("Failed to persist private job state:", privError);
        }
      } catch (streamError) {
        console.error("Generation/persist error:", streamError);
        // The money is spent whether or not the generation survived — a failed
        // run's cost matters as much as a successful one's.
        finalizeCosts({ mode: "error", theme: themeVariant?.id, batchId, jobId });
        if (jobId) {
          await supabaseAdmin.from("itinerary_jobs").update({
            status: "error",
            error: String(streamError).slice(0, 2000),
            updated_at: new Date().toISOString(),
          }).eq("id", jobId);
        }
      } finally {
        try { await writer.close(); } catch { /* already closed */ }
      }
    })();

    // Keep the function alive until generation + persistence finish, even if the
    // client disconnects. Guarded because EdgeRuntime is absent when running the
    // function locally — there the pump still runs within the request lifetime.
    try {
      (globalThis as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } })
        .EdgeRuntime?.waitUntil(pump);
    } catch { /* not available — pump runs inline */ }

    return new Response(readable, {
      headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
    });
  } catch (error) {
    console.error("Error in generate-itinerary function:", error);
    if (registeredJobId) {
      await supabaseAdmin.from("itinerary_jobs").update({
        status: "error",
        error: String(error).slice(0, 2000),
        updated_at: new Date().toISOString(),
      }).eq("id", registeredJobId);
    }
    return new Response(JSON.stringify({ error: "Unable to process request. Please try again." }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

