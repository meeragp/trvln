import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { adventureLabelFor } from "../_shared/activityLevel.ts";
import { GROUP_SIZE_MAX, groupPlanningNotes, partyFor, travelersLabelFor } from "../_shared/party.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { type Coords, geocodeDays, restoreCoords, takeCoords } from "../_shared/geocode.ts";
import { checkStaySafety, describeChanges } from "../_shared/staySafety.ts";
import { departureLineFor, departureOf, flightBudgetText, getBudgetLabel, getFlightBudget, isBudgetSet, NO_BUDGET_RULE, originsOf, originsPlanningNotes, stayBudgetText } from "../_shared/tripPreferences.ts";
import { scaleTokens, sonnetModel, sonnetProfile } from "../_shared/anthropic.ts";
import { TRAVELER_VOICE_RULE } from "../_shared/planningTalk.ts";

// Same Sonnet as generation (SONNET_MODEL), with its own edit settings: on
// Sonnet 5 and later the model plans the edit in its thinking, so the prompt
// only asks for a written <edit_planning> section on Sonnet 4.6, which does
// not think here. Asking a newer model to write its reasoning out invites a
// `reasoning_extraction` decline.
const SONNET = sonnetProfile(sonnetModel());
const PLAN_IN_WRITING = !SONNET.thinksOnEdit;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const TripPreferencesSchema = z.object({
  media: z.array(z.object({
    type: z.enum(['image', 'video']),
    preview: z.string().max(10000).optional(),
    url: z.string().max(1000).optional(),
    name: z.string().max(200).optional(),
  })).max(10).optional(),
  cities: z.array(z.string().max(100)).max(20).optional(),
  budgetAccommodation: z.number().min(0).max(100).optional(),
  budgetFlight: z.number().min(0).max(100).optional(),
  dateFlexibility: z.string().max(50).optional(),
  startDate: z.string().max(50).optional(),
  endDate: z.string().max(50).optional(),
  targetMonth: z.string().max(50).optional(),
  durationFlexibility: z.string().max(50).optional(),
  durationDays: z.number().min(1).max(90).optional(),
  noFlight: z.boolean().optional(),
  departureCity: z.string().max(100).optional().transform(departureOf),
  extraDepartures: z.array(z.string().max(100).transform(departureOf)).max(8).optional(),
  // false when the traveler never gave that budget
  stayBudgetSet: z.boolean().optional(),
  flightBudgetSet: z.boolean().optional(),
  flightDirectness: z.string().max(50).optional(),
  atmosphere: z.array(z.string().max(50)).max(10).optional(),
  adventureLevel: z.string().max(50).optional(),
  activityLevel: z.string().max(50).optional(),
  guidedPreference: z.string().max(50).optional(),
  foodDrink: z.array(z.string().max(50)).max(10).optional(),
  interests: z.array(z.string().max(50)).max(20).optional(),
  additionalNotes: z.string().max(5000).optional(),
  travelers: z.string().max(50).optional(),
  groupSize: z.number().int().min(1).max(GROUP_SIZE_MAX).optional(),
});

const RequestSchema = z.object({
  editRequest: z.string().min(1).max(2000),
  currentItinerary: z.string().min(1).max(200000),
  themeTitle: z.string().max(200),
  tripPreferences: TripPreferencesSchema,
});

// Helper functions for context building

const guidedLabels: Record<string, string> = {
  'fully-guided': 'Prefer guided tours and organized activities',
  'some-guided': 'Mix of guided activities and self-exploration',
  'self-guided': 'Self-guided only - no guided tours, DIY everything'
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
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

    const { editRequest, currentItinerary, themeTitle, tripPreferences } = validationResult.data;
    console.log('Edit request:', editRequest);
    console.log('Theme:', themeTitle);

    const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY');
    if (!ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is not configured');
    }

    // Build full user context
    const party = partyFor(tripPreferences.travelers, tripPreferences.groupSize);
    const budgetInfo = getBudgetLabel(tripPreferences.budgetAccommodation, party);
    const flightBudget = getFlightBudget(tripPreferences.budgetFlight);
    const guidedLabel = guidedLabels[tripPreferences.guidedPreference || ''] || 'No preference';
    const groupNotes = groupPlanningNotes(party);
    const stayBudgetSet = isBudgetSet(tripPreferences.stayBudgetSet);
    const flightBudgetSet = isBudgetSet(tripPreferences.flightBudgetSet);
    const origins = originsOf(tripPreferences.departureCity, tripPreferences.extraDepartures);
    const originsNotes = tripPreferences.noFlight ? '' : originsPlanningNotes(origins);

    // Build date context
    let dateContext = "";
    switch (tripPreferences.dateFlexibility) {
      case "strict":
        dateContext = tripPreferences.startDate && tripPreferences.endDate 
          ? `Fixed dates: ${tripPreferences.startDate} to ${tripPreferences.endDate}` 
          : "Specific dates";
        break;
      case "flexible-days":
        dateContext = tripPreferences.startDate 
          ? `Around ${tripPreferences.startDate} (±few days flexible)` 
          : "Flexible around specific dates";
        break;
      case "month":
        dateContext = tripPreferences.targetMonth 
          ? `Target: ${tripPreferences.targetMonth}` 
          : "Specific month/season";
        break;
      default:
        dateContext = "Anytime";
    }

    // Build duration context
    let durationContext = `${tripPreferences.durationDays || 7} days`;
    if (tripPreferences.durationFlexibility === "weekend") {
      durationContext = "a Friday-to-Sunday weekend (3 days, 2 nights)";
    } else if (tripPreferences.durationFlexibility === "flexible-days") {
      durationContext = `approximately ${tripPreferences.durationDays || 7} days (±2 days flexible)`;
    }

    // Build flight context
    let flightContext = "";
    if (tripPreferences.noFlight) {
      flightContext = "- **NO FLIGHT NEEDED**: This is a local/road trip or the traveler is arranging their own transportation.";
    } else {
      flightContext = `- Budget (Flights): ${flightBudgetText(flightBudget, flightBudgetSet)}
- Flight preference: ${tripPreferences.flightDirectness || 'No preference'}
${departureLineFor(origins)}`;
    }

    const userInputsBlock = `
**INSPIRATION (destinations)**: ${tripPreferences.cities?.join(', ') || 'Not specified'}

**LOGISTICS**:
- Budget (Accommodation): ${stayBudgetText(budgetInfo, stayBudgetSet)}
${flightContext}${!stayBudgetSet && (tripPreferences.noFlight || !flightBudgetSet) ? `\n- ${NO_BUDGET_RULE}` : ''}
- Date flexibility: ${dateContext}
- Duration: ${durationContext}

**VIBE**:
- Traveling as: ${travelersLabelFor(tripPreferences.travelers, tripPreferences.groupSize)}
- Atmosphere: ${tripPreferences.atmosphere?.join(', ') || 'No preference'}
- Adventure level: ${adventureLabelFor(tripPreferences.adventureLevel, tripPreferences.activityLevel) || 'No preference'}
- Guided vs self-serve: ${guidedLabel}
- Food & drink: ${tripPreferences.foodDrink?.join(', ') || 'No preference'}
- Interests (ranked): ${tripPreferences.interests?.join(' > ') || 'No preference'}

${groupNotes ? `**GROUP SIZE**:\n${groupNotes}\n\n` : ''}${originsNotes ? `**FLYING IN FROM SEVERAL PLACES**:\n${originsNotes}\n\n` : ''}**ADDITIONAL NOTES**:
${tripPreferences.additionalNotes || 'None provided'}
`;

    // Current itineraries are structured JSON (the ItineraryData schema the app
    // renders); itineraries saved before that migration are markdown. The output
    // must come back in the same format it arrived in, or the app falls back to
    // the legacy markdown renderer and the redesigned layout is lost.
    const isStructured = currentItinerary.trimStart().startsWith('{');

    // Map coordinates never go to the model: they are noise it would copy,
    // garble or invent. They are held here by place name and grafted back
    // onto whatever survives the edit; new stops are looked up afterwards.
    let modelItinerary = currentItinerary;
    let savedCoords: Map<string, Coords> | null = null;
    // The stays as they were before the edit: the safety check below runs only
    // when the edit changed them.
    let originalStaysJson: string | null = null;
    if (isStructured) {
      try {
        const parsed = JSON.parse(currentItinerary);
        originalStaysJson = JSON.stringify(parsed?.accommodation ?? null);
        if (Array.isArray(parsed?.days)) {
          savedCoords = takeCoords(parsed.days);
          modelItinerary = JSON.stringify(parsed);
        }
      } catch { /* send as received; the edit itself does not depend on this */ }
    }

    // Mirrors ItineraryData in src/types/itinerary.ts and the generate-itinerary
    // output schema — a field added there must be added here too, or edits will
    // strip it. The "preserve unknown fields" rule below is the safety net for
    // anything this prose copy is missing.
    const structuredFormatRules = `## Output Format (CRITICAL - JSON ONLY)

The itinerary you receive is a single JSON object. Your output MUST be the complete updated itinerary as a single valid JSON object in EXACTLY the same schema — same field names, same nesting, same value formats. No markdown, no prose, no code fences: ${PLAN_IN_WRITING ? 'after your </edit_planning> section, ' : ''}output raw JSON starting with { and ending with }.

The schema, for reference (every field you receive must survive the edit unless the edit changes it):
- "summary": { destination, duration, recommendedDates, totalBudget, highlights[], assumptions[]?, bestTimeNote?, weather?, vibeSummary? }
- "budget": { items: [{ category, range, description? }], total }
- "flights": { skip?, context?, options: [{ description, price, url, airlineCode?, route?, viaCity?, airline?, stops?, duration?, departureTime?, badge? }] }
- "accommodation": [{ location, nights, options: [{ name, type?, area?, pricePerNight, why?, url, isPrimary }] }]
- "bookingChecklist": [{ item, leadTime, estimatedCost, url, priority: "high"|"medium"|"low" }]
- "days": [{ dayNumber, title, location, transitNote?, overview?, locked?, generationFailed?, periods: [{ label: "Morning"|"Afternoon"|"Evening", activities: [{ id?, name, mapQuery?, description, duration?, cost?, tags?[], bookingUrl? }], dining?: [{ id?, name, description, priceRange?, url?, isPrimary? }] }] }]
- "id" identifies a stop that friends have reacted to. Copy it EXACTLY onto the same stop wherever that stop ends up (moved to another day or period included). Never put an existing id on a different place, and give new stops no id.
- "mapQuery" pins an activity on the day's map: the place it happens at, as a Google Maps search would find it, plus its town. Keep it on unchanged activities, and give EVERY new activity one: a wander gets its neighborhood, a drive its destination, downtime the stay's name.
- "overview" is the 1–2 sentence explanation of how the day fits together, shown to the traveler above the day's plan. If your edit changes a day's shape, rewrite its overview to match; if a day you touch has none, add one.
- "weather" is one sentence on the typical weather for the trip's dates. If your edit moves the trip to a different month or adds a place with different weather, rewrite it to match; otherwise copy it unchanged.
- "alternatives"?: [{ title, description, url? }]

Rules for the JSON output:
- Every day that has content keeps exactly 3 periods: Morning, Afternoon, Evening
- A day carrying "locked": true or "generationFailed": true intentionally has no periods (or empty periods) — copy such days through EXACTLY as received, flags included. NEVER invent content for them.
- All string values are plain text — no markdown asterisks, no HTML
${TRAVELER_VOICE_RULE} An edit is no exception: a changed or new item never mentions the edit, what it replaced, or the request behind it.
- New places need real URLs: Google Maps search links for restaurants and attractions (https://www.google.com/maps/search/?api=1&query=NAME+CITY; never a Tripadvisor link for a restaurant), booking.com search links for hotels, Airbnb search links for vacation rentals (https://www.airbnb.com/s/NEIGHBORHOOD--CITY/homes), getyourguide.com search links for tours. A new hike is the exception: omit its bookingUrl and tag it "hiking" (the app links the trail on AllTrails) — never a Google Maps link for a hike
- Never invent a restaurant or hotel to fill a slot — only add places you are confident exist
- A vacation rental ("type": "Vacation rental") is named by the kind of place and its area ("Whole apartment in Alfama"), never as a specific listing, with "area" set to "NEIGHBORHOOD, CITY". If the traveler asks for an Airbnb, VRBO or apartment, add or swap in one of these
- A new stay's "pricePerNight" is ONLY the amount or range ("$65–$90"), with no words, brackets or "/night"; anything else about the cost goes in "why"
- Every place to stay you add or swap in must be in a neighborhood known to be safe for visitors, including after dark. Never move a stay into an area with a reputation for crime or one visitors are told to avoid, even if the traveler asks for something cheaper — choose the cheapest option in a safe area instead and say why
- If the edit changes costs, keep "budget" and "summary.totalBudget" consistent with the new plan. When the current budget has "perPerson": true, every line and the total stay per person (shared costs split evenly); keep "perPerson": true
- Keep the WHOLE document in step with your edit. These describe the plan, so whatever the edit makes untrue in them is affected content and must be corrected: each changed day's "title", "location", "transitNote" and "overview"; "summary.highlights" (each one must be something the plan still contains), "summary.vibeSummary" and "summary.assumptions"; "bookingChecklist" (drop bookings for stops that left, add ones for new stops that need booking); "alternatives" (drop one that is now in the plan); "flights", and "accommodation" locations and nights; and, when the number of days changes, "summary.duration" and every "dayNumber"
- Preserve every field of every unaffected item byte-for-byte — do not rewrite, reorder, or reformat content the edit does not touch
- Do not invent new field names. If the input contains a field this schema does not list, preserve it unchanged — never drop it.`;

    const markdownFormatRules = `## Formatting Rules (CRITICAL - FOLLOW EXACTLY)

### Header Hierarchy:
- **## SECTION TITLE** - Main sections (EXECUTIVE SUMMARY, KEY BOOKINGS, etc.) - ALL CAPS
- **## Day X: Location - Theme** - Day headers
- **### Sub-section Title** - Sub-sections (Flights, Accommodation, Budget Breakdown)
- **#### Time Period** - Time-of-day headers (Morning, Afternoon, Evening)

### Bullet Point Rules (MANDATORY):
- ALL content under headers MUST be bullet points using "-" (hyphen)
- Top-level bullets: "- Content here" (no leading spaces)
- Nested bullets level 1: "  - Content here" (exactly 2 spaces before hyphen)
- Nested bullets level 2: "    - Content here" (exactly 4 spaces before hyphen)
- NEVER use "*" for bullets - ONLY use "-"
- NEVER write loose paragraph text - ALWAYS use bullets

### URL Formatting:
EVERY place, restaurant, tour, or hotel MUST have a clickable URL using these patterns:

**For restaurants/cafes/bars** - Use specific names:
- https://www.google.com/maps/search/?api=1&query=RESTAURANT+NAME+CITY

**For places/attractions**:
- https://www.google.com/maps/search/?api=1&query=PLACE+NAME+CITY

**For tours**:
- https://www.getyourguide.com/s/?q=TOUR+DESCRIPTION+CITY

**For hotels**:
- https://www.booking.com/searchresults.html?ss=HOTEL+NAME+CITY

**For vacation rentals**:
- https://www.airbnb.com/s/NEIGHBORHOOD--CITY/homes

### Emoji Usage:
- ✈️ for flights, 🏨 for accommodation, 🍽️ for dining, 🚌 for transport, 💰 for budget
- Activity emojis (🏯🎨🌳) at start of activity names only

### Bold Text:
- **Bold** important names, prices, time slots
- Do NOT bold entire sentences`;

    const systemPrompt = `You are an expert travel itinerary editor. You will receive an existing itinerary and an edit request from the user.

## Your Task

Apply the user's edit request to the existing itinerary while:
1. Following the edit instructions PRECISELY
2. Preserving all unaffected content EXACTLY as-is
3. Maintaining the original structure and formatting
4. Ensuring the edit fits naturally with the rest of the itinerary

## Understanding the User Context

The user has already generated an itinerary based on these preferences. Use this context to ensure your edits are consistent with their overall trip vision:

${userInputsBlock}

## CRITICAL: Following the Edit Request

**READ THE EDIT REQUEST CAREFULLY.** The user's edit request is the PRIMARY instruction you must follow.

Before making changes, reason through:
1. What EXACTLY is the user asking to change?
2. Which specific sections/days/items are affected?
3. What should remain UNCHANGED?
4. Does this edit conflict with any stated preferences? If so, the edit request takes priority.

**PAY SPECIAL ATTENTION TO:**
- The user's Additional Notes above - these often contain critical constraints or preferences
- The edit request may add detail, override previous choices, or request entirely new content
- If the edit request contradicts something in the original preferences, FOLLOW THE EDIT REQUEST

${PLAN_IN_WRITING ? `## Planning Your Edit (IMPORTANT)

Before writing your output, work through your thinking in <edit_planning> tags:

1. **Quote the edit request** - Write out exactly what the user asked for
2. **Identify affected sections** - List which parts of the itinerary need to change
3. **Plan the changes** - Describe specifically what you will add/modify/remove
4. **Check for consistency** - Ensure the changes fit with the rest of the itinerary
5. **Verify formatting** - Note any formatting requirements for the changed sections

After </edit_planning>, output the COMPLETE updated itinerary.

` : ''}${isStructured ? structuredFormatRules : markdownFormatRules}

## Important Guidelines

- Make ONLY the changes requested, plus what they make untrue elsewhere (summary, highlights, day titles, bookings, budget) - preserve everything else EXACTLY
- If the edit affects one day, other days' plans should remain unchanged
- Keep the budget as it is unless the edit changes what the trip costs
- Keep the same level of detail and style as the original
- If adding new activities/restaurants, provide the same detail level as existing ones
- Ensure transportation and timing still make sense after the edit

## Output

${PLAN_IN_WRITING ? 'After your </edit_planning> section, output' : 'Output'} the COMPLETE updated itinerary with all sections, even those that weren't changed. The user needs the full itinerary back, not just the edited portions.${isStructured ? ' Output it as raw JSON — the app parses it directly, so anything that is not the JSON object breaks the itinerary.' : ''}`;

    const userPrompt = `## Theme: ${themeTitle}

## Current Itinerary:

${modelItinerary}

---

## EDIT REQUEST:

${editRequest}

---

Apply the edit request above to the itinerary. ${PLAN_IN_WRITING ? 'First plan your changes in <edit_planning> tags, then output' : 'Output'} the complete updated itinerary.`;

    console.log('Calling Anthropic for itinerary edit...');

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
        ...SONNET.headers,
      },
      body: JSON.stringify({
        model: SONNET.model,
        system: systemPrompt,
        messages: [
          { role: 'user', content: userPrompt }
        ],
        // Sized for Sonnet 4.6, scaled for the newer tokenizer. On Sonnet 5+
        // this also covers the thinking, which counts as output.
        max_tokens: scaleTokens(SONNET, 32000),
        // No temperature: Sonnet 5 and later reject anything but the default.
        ...SONNET.editFields,
        // A full-itinerary rewrite can run for minutes; a non-streaming request
        // that long risks the HTTP timeout. The stream is accumulated below —
        // the client still receives a single JSON response.
        stream: true,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('AI gateway error:', response.status, errorText);
      
      if (response.status === 429) {
        return new Response(
          JSON.stringify({ error: 'Rate limit exceeded. Please try again in a moment.' }),
          { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      if (response.status === 402) {
        return new Response(
          JSON.stringify({ error: 'Usage limit reached. Please add credits.' }),
          { status: 402, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      
      throw new Error(`AI gateway error: ${response.status}`);
    }

    let updatedItinerary = '';
    let stopReason: string | null = null;
    let stopCategory: string | null = null;
    let answeredBy = SONNET.model;
    // Streaming splits usage across events: message_start carries the input
    // side, the final message_delta the cumulative output. Accumulated here and
    // recorded once the stream ends — a whole-itinerary rewrite on Sonnet is the
    // most expensive call outside generation itself.
    let usage: Record<string, number> = {};
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6).trim();
        if (!payload) continue;
        try {
          const event = JSON.parse(payload);
          if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
            updatedItinerary += event.delta.text ?? '';
          } else if (event.type === 'message_delta' && event.delta?.stop_reason) {
            stopReason = event.delta.stop_reason;
            stopCategory = event.delta.stop_details?.category ?? stopCategory;
          }
          if (event.type === 'message_start' && event.message?.model) {
            answeredBy = event.message.model;
          }
          if (event.type === 'message_start' && event.message?.usage) {
            usage = { ...usage, ...event.message.usage };
          }
          if (event.type === 'message_delta' && event.usage?.output_tokens) {
            usage.output_tokens = event.usage.output_tokens;
          }
        } catch { /* pings and non-JSON lines */ }
      }
    }
    updatedItinerary = updatedItinerary.trim();

    // Before the truncation check below: a run that stopped at max_tokens still
    // burned every one of those tokens, so it has to be paid for and recorded.
    const costs = new CostTracker();
    costs.addAnthropic('itinerary_edit', answeredBy, usage);
    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: 'edit-itinerary' });

    // A decline comes back as a normal response with this stop reason, and
    // usually no text. Say so rather than reporting an empty answer.
    if (stopReason === 'refusal') {
      console.warn(`Edit declined by ${answeredBy} (category: ${stopCategory ?? 'none'})`);
      return new Response(
        JSON.stringify({ error: "We couldn't make that change. Try rewording the request." }),
        { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!updatedItinerary) {
      throw new Error('No content returned from AI');
    }

    // A max_tokens stop means the JSON was cut off mid-document. Returning it
    // would let the client's truncation repair "successfully" parse a partial
    // trip and overwrite the full one — fail loudly instead.
    if (stopReason === 'max_tokens') {
      console.error('Edit output truncated at max_tokens, length:', updatedItinerary.length);
      return new Response(
        JSON.stringify({ error: 'This itinerary is too long to edit in one pass. Try a smaller, more specific change.' }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Strip the <edit_planning> section from the output, plus any code fence the
    // model wrapped the JSON in despite instructions.
    updatedItinerary = updatedItinerary.replace(/<edit_planning>[\s\S]*?<\/edit_planning>/g, '').trim();
    updatedItinerary = updatedItinerary.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

    // Re-attach the pins held back above and look up the stops the edit added.
    // Best-effort: output that will not parse here goes back untouched for
    // the client's own repair path, just without pins on the changed stops.
    if (savedCoords) {
      try {
        const edited = JSON.parse(updatedItinerary);
        if (Array.isArray(edited?.days)) {
          restoreCoords(edited.days, savedCoords);
          // Its own tracker: the edit's model cost was persisted above, before
          // the early returns that must still record it.
          const pinCosts = new CostTracker();
          await geocodeDays(edited.days, {
            apiKey: Deno.env.get('GOOGLE_PLACES_API_KEY')?.trim(),
            costs: pinCosts,
            phase: 'places_geocode_edit',
            deadline: Date.now() + 8_000,
          });
          if (pinCosts.entries.length) void persistCost(pinCosts, { function_name: 'edit-itinerary' });
          updatedItinerary = JSON.stringify(edited);
        }
      } catch (e) {
        console.warn('Edited itinerary did not parse server-side; returning without re-attached pins:', e instanceof Error ? e.message : e);
      }
    }

    // An edit that touched the stays — "find somewhere cheaper" is the usual
    // one — gets the same safety check generation does (_shared/staySafety.ts).
    // There is no research here, so it judges on what is widely known. Fails
    // open, like the pins above.
    if (originalStaysJson !== null) {
      try {
        const edited = JSON.parse(updatedItinerary);
        if (JSON.stringify(edited?.accommodation ?? null) !== originalStaysJson) {
          const safetyCosts = new CostTracker();
          const fmt = (d?: string) => {
            const date = d ? new Date(d) : null;
            return date && !Number.isNaN(date.getTime()) ? date.toISOString().split('T')[0] : undefined;
          };
          const checkin = fmt(tripPreferences.startDate);
          const checkout = fmt(tripPreferences.endDate);
          const { accommodation, changes } = await checkStaySafety({
            accommodation: edited.accommodation,
            destination: String(edited?.summary?.destination ?? tripPreferences.cities?.join(', ') ?? 'the destination'),
            research: '',
            travelersLabel: 'Not specified',
            budget: stayBudgetSet ? `${budgetInfo.label} (${budgetInfo.accommodation})` : 'not set by the traveler (mid-range)',
            dates: checkin && checkout ? { checkin, checkout } : undefined,
            apiKey: ANTHROPIC_API_KEY,
            costs: safetyCosts,
            timePhase: (_name, fn) => fn(),
          });
          if (safetyCosts.entries.length) void persistCost(safetyCosts, { function_name: 'edit-itinerary' });
          if (changes.length > 0) {
            edited.accommodation = accommodation;
            const summary = edited.summary && typeof edited.summary === 'object' ? edited.summary : {};
            const existing = Array.isArray(summary.assumptions) ? summary.assumptions : [];
            edited.summary = { ...summary, assumptions: [...existing, ...describeChanges(changes)] };
            updatedItinerary = JSON.stringify(edited);
          }
        }
      } catch (e) {
        console.warn('Stay safety check on edit skipped:', e instanceof Error ? e.message : e);
      }
    }

    console.log('Itinerary edit complete, length:', updatedItinerary.length);

    return new Response(
      JSON.stringify({ updatedItinerary }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Error in edit-itinerary:', error);
    return new Response(
      JSON.stringify({ error: 'Unable to edit itinerary. Please try again.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
