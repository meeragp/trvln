import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { adventureLabelFor } from "../_shared/activityLevel.ts";
import { GROUP_SIZE_MAX, travelersLabelFor } from "../_shared/party.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { HAIKU_REQUEST, responseText } from "../_shared/anthropic.ts";
import {
  feedbackInstruction, historyBlock, parseReplacement, problemText, SWAP_RESEARCH_INSTRUCTIONS, swapProblem, swapResearchQuery,
} from "../_shared/itemUpdate.ts";
import { type Coords, geocodeDays, locatePlace } from "../_shared/geocode.ts";
import { searchWithPerplexity } from "../_shared/research.ts";
import { TRAVELER_VOICE_RULE } from "../_shared/planningTalk.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Input validation schemas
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
  departureCity: z.string().max(100).optional(),
  extraDepartures: z.array(z.string().max(100)).max(8).optional(),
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

const FeedbackSchema = z.object({
  vote: z.enum(['up', 'down', 'neutral']).nullable(),
  comment: z.string().max(1000).nullable(),
});

const RequestSchema = z.object({
  itemContent: z.string().min(1).max(2000),
  itemContext: z.string().max(500),
  // The current stop's price (dining priceRange or activity cost), so a request
  // like "fancier" or "cheaper" has something to be measured against.
  itemPrice: z.string().max(200).optional(),
  itemType: z.enum(['structured-activity', 'structured-dining', 'markdown-line']).optional().default('markdown-line'),
  // The stop's calendar date ("Thursday, December 31, 2026"), or the trip's
  // dates when its days have none: a holiday changes what is open and on.
  itemDate: z.string().max(200).optional(),
  // Places already turned down at this stop, and what was asked for each time.
  rejectedNames: z.array(z.string().max(300)).max(30).optional().default([]),
  earlierRequests: z.array(z.string().max(1000)).max(10).optional().default([]),
  feedback: FeedbackSchema,
  fullItinerary: z.string().max(100000),
  tripPreferences: TripPreferencesSchema,
});


serve(async (req) => {
  if (req.method === 'OPTIONS') {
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

    const { itemContent, itemContext, itemPrice, itemDate, itemType, rejectedNames, earlierRequests, feedback, fullItinerary, tripPreferences } = validationResult.data;
    const isDining = itemType === 'structured-dining';
    const isStructured = itemType === 'structured-activity' || isDining;
    console.log('Point update request:', { itemContent, itemContext, feedback });

    const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY');
    if (!ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is not configured');
    }

    // Build the prompt based on feedback type
    let instruction = '';
    
    const note = (feedback.comment ?? '').trim();

    if (feedback.vote === 'up' && !note) {
      // User likes it and asked for nothing - just acknowledge, no change needed
      return new Response(
        JSON.stringify({ 
          updatedContent: itemContent,
          changed: false,
          reason: 'User approved this item'
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    } else if (isStructured) {
      instruction = feedbackInstruction(feedback.vote, note, isDining);
    } else if (feedback.vote === 'down') {
      instruction = `The user DISLIKES this activity and wants a DIFFERENT alternative. 
${feedback.comment ? `Their feedback: "${feedback.comment}"` : 'Find a completely different option that fits the trip better.'}
Replace it with something better that matches their preferences.`;
    } else if (feedback.vote === 'neutral') {
      instruction = `The user is INDIFFERENT about this activity. 
${feedback.comment ? `Their note: "${feedback.comment}"` : ''}
If there's a clearly better option available, suggest it. Otherwise, keep the current recommendation but maybe enhance the description.`;
    } else if (feedback.comment) {
      instruction = `The user wants this item changed. Their request: "${feedback.comment}"
Replace it with something that clearly satisfies that request.`;
    }

    const systemPrompt = isDining
      ? `You are a travel itinerary editor. Replace ONE restaurant recommendation with a better one based on user feedback.

RULES:
1. Return ONLY valid JSON with exactly three fields: {"name": "...", "description": "...", "priceRange": "..."}
2. "name" is the restaurant's real, specific name (no markdown). "description" is 1 short plain-prose sentence on what to order or the vibe — no markdown, no URLs. "priceRange" is the NEW restaurant's typical spend, just the price and always with its currency symbol, in the same style and currency as the current one (e.g. "$40–$70/person").
3. Suggest a real, specific, different establishment — never a reworded version of the one being replaced.
4. Do NOT suggest a restaurant that is already in this day's plan, at any meal (see "ALREADY EATING HERE THIS DAY"). A place that appears on a different day is fine. The restaurant must really be in or near the area of this day: never one you only know from another city.
5. Match the meal period in "${itemContext}" (breakfast/café for Morning, lunch for Afternoon, dinner for Evening) and prefer somewhere near that period's activities. Convenience never outranks the request: for a special meal, anywhere in the same city is fine.
6. The user's request in FEEDBACK comes first: if they ask for somewhere fancier, cheaper, more casual, a cuisine, etc., the new place must clearly be that, even when it departs from the trip's general budget. Otherwise respect the traveler's budget and food preferences.
7. The description is about the new place, never the swap: not what it replaces, not "instead of", not the feedback.
${TRAVELER_VOICE_RULE}`
      : isStructured
      ? `You are a travel itinerary editor. Replace ONE activity with a smarter alternative based on user feedback, keeping the day coherent.

RULES:
1. Return ONLY valid JSON with exactly four fields: {"name": "...", "description": "...", "cost": "...", "duration": "..."}
2. "name" is a short activity title (3-6 words, no markdown)
3. "description" is 1-2 plain prose sentences describing what to do — no markdown, no URLs, no bullet points. "cost" is the NEW activity's price per person, just the price and always with its currency symbol, in the same currency as the current one (e.g. "$45/person", or "Free"). "duration" is roughly how long the NEW activity takes (e.g. "2 hours").
4. The replacement must be GENUINELY different — never a rewording of the activity being replaced. It can be the same KIND of outing at a different place: when the request is about a dinner, a show or a party, the replacement is still a dinner, a show or a party, and "name" includes the venue.
5. NEVER suggest something that already appears anywhere in the plan (see "ALREADY IN THE PLAN"). Duplicates are the most common failure — double-check the name and the underlying place/experience against that list before answering.
6. PREFER pulling from the "ALMOST ADDED / ALTERNATIVES" list when one of those fits the slot and fully satisfies the request in FEEDBACK. Otherwise use something else.
7. FIT THE DAY: the replacement must suit this time slot (${itemContext}) and flow naturally with the other activities that day — similar or complementary type, in or near the same area, and easy to reach from the activities immediately before and after it (minimize backtracking and long transit).
8. The user's request in FEEDBACK comes first and must be clearly satisfied, even when it departs from the trip's general budget or preferences. Otherwise respect the traveler's budget, interests, and adventure level.
9. The description is about the new activity, never the swap: not what it replaces, not "instead of", not the feedback.
${TRAVELER_VOICE_RULE}`
      : `You are a travel itinerary editor. You will be given a single itinerary item and feedback.
Your job is to provide an updated version of JUST that one item.

RULES:
1. Return ONLY the updated line item - no explanations, no extra text
2. Keep the same format (bullet point, bold names, etc.)
3. Match the style and detail level of the original
4. Keep it contextually appropriate for: ${itemContext}
5. Do NOT suggest anything already present elsewhere in the itinerary; prefer options from any "alternatives" / "almost added" section, and make sure it fits the location and flow of that day.`;

    // Build budget label
    const getBudgetLabel = (value?: number) => {
      if (!value) return "Moderate";
      if (value <= 25) return "Budget";
      if (value <= 50) return "Moderate";
      if (value <= 75) return "Comfortable";
      return "Luxury";
    };

    // Adventure level labels
    // ── Extract just enough context from the full itinerary so the replacement
    //    avoids duplicates, can reuse vetted alternatives, and fits the day.
    //    Only short names are passed (not full descriptions) to keep latency low.
    let existingActivitiesBlock = '';
    let alternativesBlock = '';
    let sameDayBlock = '';
    let otherDiningBlock = '';
    let sameSlotActivitiesBlock = '';
    // What the plan already has that the replacement must not repeat, and where
    // the rest of the day is, to tell a place in another city.
    let taken: string[] = [];
    let near: Coords[] = [];
    // Where the stop is, to narrow the new place's map link.
    let area: string | undefined = tripPreferences.cities?.[0];

    if (isStructured) {
      try {
        const itin = JSON.parse(fullItinerary);
        const dayMatch = itemContext.match(/Day\s+(\d+)/i);
        const periodMatch = itemContext.match(/(Morning|Afternoon|Evening)/i);
        const dayNum = dayMatch ? parseInt(dayMatch[1], 10) : null;
        const day = dayNum != null ? (itin.days ?? []).find((d: any) => d.dayNumber === dayNum) : null;
        if (day?.location) area = day.location;
        near = (day?.periods ?? [])
          .flatMap((p: any) => [...(p.activities ?? []), ...(p.dining ?? [])])
          .map((s: any) => s?.coords)
          .filter((c: any) => Number.isFinite(c?.lat) && Number.isFinite(c?.lng));

        if (isDining) {
          // Dining needs the day's other restaurants (repeats across days are
          // fine) plus that slot's activities for proximity.
          taken = [...new Set<string>((day?.periods ?? [])
            .flatMap((p: any) => (p.dining ?? []).map((d: any) => d?.name))
            .filter((n: any) => typeof n === 'string' && n && !itemContent.startsWith(`${n}:`)))];
          otherDiningBlock = taken.map(n => `- ${n}`).join('\n');
          const period = day && periodMatch
            ? (day.periods ?? []).find((p: any) => (p.label || '').toLowerCase() === periodMatch[1].toLowerCase())
            : null;
          if (period) {
            const acts = (period.activities ?? []).map((a: any) => a.name).filter(Boolean);
            if (acts.length || day.location) {
              sameSlotActivitiesBlock = [
                day.location ? `Area: ${day.location}` : '',
                acts.length ? `Activities this slot: ${acts.join('; ')}` : '',
              ].filter(Boolean).join('\n');
            }
          }
        } else {
          // Activities: avoid duplicates across the whole trip, reuse alternatives,
          // and fit the day's flow.
          const allNames: string[] = [];
          for (const d of itin.days ?? []) {
            for (const period of d.periods ?? []) {
              for (const act of period.activities ?? []) {
                // Not the stop being replaced: listing a dinner here would
                // rule out every other dinner as a "close equivalent".
                if (act?.name && !itemContent.startsWith(`${act.name}:`)) allNames.push(act.name);
              }
            }
          }
          taken = allNames;
          if (allNames.length) {
            existingActivitiesBlock = allNames.map((n: string) => `- ${n}`).join('\n');
          }

          if (Array.isArray(itin.alternatives) && itin.alternatives.length) {
            alternativesBlock = itin.alternatives
              .map((a: any) => `- ${a.title}${a.description ? `: ${a.description}` : ''}`)
              .join('\n');
          }

          if (day) {
            const lines: string[] = [`Day ${day.dayNumber}: ${day.title} — based in ${day.location}`];
            if (day.transitNote) lines.push(`Transit note: ${day.transitNote}`);
            for (const period of day.periods ?? []) {
              const acts = (period.activities ?? []).map((a: any) => a.name).filter(Boolean);
              if (acts.length) lines.push(`${period.label}: ${acts.join('; ')}`);
            }
            sameDayBlock = lines.join('\n');
          }
        }
      } catch (e) {
        console.error('Failed to parse fullItinerary for context:', e);
      }
    }

    const costs = new CostTracker();
    const travelers = travelersLabelFor(tripPreferences.travelers, tripPreferences.groupSize);
    // The stop on the card is turned down too, or it would not be changing.
    // The app names it in rejectedNames; an older copy of the app sends none.
    const rejected = [...new Set((rejectedNames.length ? rejectedNames : [itemContent.split(': ')[0]]).map(n => n.trim()).filter(Boolean))];
    const requests = [...earlierRequests, note].filter(Boolean);

    // A stated request is looked up live. Without one there is nothing to
    // search for, and without results the model answers from memory.
    let research = '';
    const perplexityKey = Deno.env.get('PERPLEXITY_API_KEY')?.trim();
    if (isStructured && requests.length && perplexityKey) {
      const found = await searchWithPerplexity(
        swapResearchQuery({ itemContent, itemContext, itemDate, itemPrice, area, travelers, requests, rejected }),
        perplexityKey,
        'item_swap',
        { instructions: SWAP_RESEARCH_INSTRUCTIONS, timeoutMs: 25_000, maxAttempts: 2 },
      );
      if (found.model) costs.addPerplexity('item_swap_research', found.model, found.usage);
      research = found.content.trim();
    }

    const history = isStructured ? historyBlock(rejected, earlierRequests) : '';

    const userPrompt = `CURRENT ITEM (to replace):
${itemContent}
${itemPrice ? `Current price: ${itemPrice}\n` : ''}Slot: ${itemContext}
${itemDate ? `Date: ${itemDate}
` : ''}
${history ? `${history}

` : ''}${research ? `LIVE RESEARCH FOR THIS REQUEST (searched just now; pick the option that best satisfies the whole request, skipping any already turned down, and take its name and price from here):
${research}

If the replacement has something special on that date, say so in the description, but only what the research confirms. If the research says it is not confirmed, say to check with the venue.

` : ''}${sameSlotActivitiesBlock ? `THIS MEAL SLOT (pick somewhere convenient to these):
${sameSlotActivitiesBlock}

` : ''}${otherDiningBlock ? `ALREADY EATING HERE THIS DAY (do NOT suggest any of these):
${otherDiningBlock}

` : ''}${sameDayBlock ? `THIS DAY'S PLAN (keep the replacement coherent with these — type, area, and easy transit between them):
${sameDayBlock}

` : ''}${existingActivitiesBlock ? `ALREADY IN THE PLAN (do NOT suggest any of these or close equivalents):
${existingActivitiesBlock}

` : ''}${alternativesBlock ? `ALMOST ADDED / ALTERNATIVES (prefer one of these if it fits the slot and the day):
${alternativesBlock}

` : ''}FULL TRIP CONTEXT:
- Destinations: ${tripPreferences.cities?.join(', ') || 'Not specified'}
- Traveling as: ${travelers}
- Budget: ${tripPreferences.stayBudgetSet === false ? 'Not set (aim mid-range, and never mention a budget)' : getBudgetLabel(tripPreferences.budgetAccommodation)}
- Atmosphere: ${tripPreferences.atmosphere?.join(', ') || 'Balanced'}
- Adventure level: ${adventureLabelFor(tripPreferences.adventureLevel, tripPreferences.activityLevel) || 'Active'}
- Interests: ${tripPreferences.interests?.join(', ') || 'General'}
- Food preferences: ${tripPreferences.foodDrink?.join(', ') || 'Local cuisine'}
- Guided preference: ${tripPreferences.guidedPreference || 'Some guided'}
${tripPreferences.additionalNotes ? `- Additional notes: ${tripPreferences.additionalNotes}` : ''}

FEEDBACK:
${instruction}

${isStructured ? 'Answer with the JSON object only.' : 'Provide the updated item (just the line, nothing else):'}`;

    console.log('Calling Anthropic for point update...');

    const ask = (content: string) => fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...HAIKU_REQUEST,
        system: systemPrompt,
        messages: [
          { role: 'user', content }
        ],
        // 650: the old 500 plus Haiku 5.5's ~30% larger token count.
        max_tokens: 650,
      }),
    });
    const response = await ask(userPrompt);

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

    const data = await response.json();

    costs.addAnthropic('item_update', HAIKU_REQUEST.model, data.usage);
    const rawText = responseText(data).trim() || itemContent;

    console.log('Point update raw:', rawText);

    // Each suggestion is looked up on the map, which also gives the day's map,
    // route and photo its place. One that is a repeat, or in another city, is
    // sent back once with the reason. Without a match the stop shows unpinned.
    let replacement = isStructured ? parseReplacement(rawText, isDining, area) : null;
    let coords: Coords | undefined;
    if (isStructured) {
      const placesKey = Deno.env.get('GOOGLE_PLACES_API_KEY')?.trim();
      if (!near.length && area && placesKey) {
        const center = await locatePlace(area, placesKey, () => costs.addGooglePlaceLocations('places_area_swap', 1), 3_000);
        if (center) near = [center];
      }
      const check = async (r: typeof replacement) => {
        if (!r) return 'That was not usable. Answer with the JSON object only.';
        coords = undefined;
        const args = { name: r.name, isDining, rejected, taken, near };
        let problem = swapProblem(args);
        if (!problem) {
          const stop: Record<string, unknown> = { name: r.name };
          await geocodeDays(
            [{ location: area ?? '', periods: [isDining ? { dining: [stop] } : { activities: [stop] }] }],
            { apiKey: placesKey, costs, phase: 'places_geocode_swap', deadline: Date.now() + 4_000 },
          );
          coords = stop.coords as Coords | undefined;
          problem = swapProblem({ ...args, at: coords });
          if (problem === 'far') {
            coords = undefined;
            // An activity's title isn't always a place's name, so a far match
            // says little of it: it stays, unpinned. A restaurant's is.
            if (!isDining) return null;
          }
        }
        return problem && problemText(problem, r.name, area);
      };
      const problem = await check(replacement);
      if (problem) {
        console.warn('[item_swap] retrying:', problem);
        const second = await ask(`${userPrompt}\n\nYOUR LAST ANSWER WAS REJECTED: ${problem}`);
        const secondData = second.ok ? await second.json() : null;
        if (secondData) costs.addAnthropic('item_update_retry', HAIKU_REQUEST.model, secondData.usage);
        replacement = secondData ? parseReplacement(responseText(secondData).trim(), isDining, area) : null;
        const still = await check(replacement);
        if (still) {
          console.warn('[item_swap] gave up:', still);
          replacement = null;
        }
      }
    }

    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: 'update-itinerary-item' });

    if (isStructured) {
      if (replacement) {
        // updatedContent keeps name/description for older clients; the
        // replacement carries the new place's price and link as well.
        return new Response(
          JSON.stringify({
            updatedContent: JSON.stringify({ name: replacement.name, description: replacement.description }),
            replacement: { ...replacement, ...(coords ? { coords } : {}) },
            changed: true,
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      // Say so rather than show a place they already turned down.
      return new Response(
        JSON.stringify({
          updatedContent: itemContent,
          changed: false,
          reason: "We couldn't find a new place that fits. Try adding a detail, like a neighborhood or a price.",
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        updatedContent: rawText,
        changed: rawText !== itemContent,
        reason: feedback.vote === 'down' ? 'Replaced with alternative' : 'Enhanced based on feedback'
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Error in update-itinerary-item:', error);
    return new Response(
      JSON.stringify({ error: 'Unable to update item. Please try again.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
