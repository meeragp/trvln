import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { GROUP_SIZE_MAX, travelersLabelFor } from "../_shared/party.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { HAIKU_REQUEST, responseText } from "../_shared/anthropic.ts";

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
  flightDirectness: z.string().max(50).optional(),
  atmosphere: z.array(z.string().max(50)).max(10).optional(),
  adventureLevel: z.string().max(50).optional(),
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
  itemType: z.enum(['structured-activity', 'structured-dining', 'markdown-line']).optional().default('markdown-line'),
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

    const { itemContent, itemContext, itemType, feedback, fullItinerary, tripPreferences } = validationResult.data;
    const isDining = itemType === 'structured-dining';
    const isStructured = itemType === 'structured-activity' || isDining;
    console.log('Point update request:', { itemContent, itemContext, feedback });

    const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY');
    if (!ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is not configured');
    }

    // Build the prompt based on feedback type
    let instruction = '';
    
    if (feedback.vote === 'up') {
      // User likes it - just acknowledge, no change needed
      return new Response(
        JSON.stringify({ 
          updatedContent: itemContent,
          changed: false,
          reason: 'User approved this item'
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    } else if (feedback.vote === 'down') {
      instruction = `The user DISLIKES this activity and wants a DIFFERENT alternative. 
${feedback.comment ? `Their feedback: "${feedback.comment}"` : 'Find a completely different option that fits the trip better.'}
Replace it with something better that matches their preferences.`;
    } else if (feedback.vote === 'neutral') {
      instruction = `The user is INDIFFERENT about this activity. 
${feedback.comment ? `Their note: "${feedback.comment}"` : ''}
If there's a clearly better option available, suggest it. Otherwise, keep the current recommendation but maybe enhance the description.`;
    }

    const systemPrompt = isDining
      ? `You are a travel itinerary editor. Replace ONE restaurant recommendation with a better one based on user feedback.

RULES:
1. Return ONLY valid JSON with exactly two fields: {"name": "...", "description": "..."}
2. "name" is the restaurant's real, specific name (no markdown). "description" is 1 short plain-prose sentence on what to order or the vibe — no markdown, no URLs.
3. Suggest a real, specific, different establishment — never a reworded version of the one being replaced.
4. Do NOT suggest the OTHER restaurant already recommended for this same meal slot (see "OTHER OPTION THIS SLOT"). It is perfectly fine to suggest a place that appears on a different day — only this one meal slot must stay distinct.
5. Match the meal period in "${itemContext}" (breakfast/café for Morning, lunch for Afternoon, dinner for Evening) and pick somewhere near that period's activities so it's convenient.
6. Respect the traveler's budget and food preferences, and honor any specific feedback comment.`
      : isStructured
      ? `You are a travel itinerary editor. Replace ONE activity with a smarter alternative based on user feedback, keeping the day coherent.

RULES:
1. Return ONLY valid JSON with exactly two fields: {"name": "...", "description": "..."}
2. "name" is a short activity title (3-6 words, no markdown)
3. "description" is 1-2 plain prose sentences describing what to do — no markdown, no URLs, no bullet points
4. The replacement must be GENUINELY different — never a rewording of the activity being replaced.
5. NEVER suggest something that already appears anywhere in the plan (see "ALREADY IN THE PLAN"). Duplicates are the most common failure — double-check the name and the underlying place/experience against that list before answering.
6. PREFER pulling from the "ALMOST ADDED / ALTERNATIVES" list when one of those fits the slot — those were vetted for this trip but left out. Only invent something new if none of them fit.
7. FIT THE DAY: the replacement must suit this time slot (${itemContext}) and flow naturally with the other activities that day — similar or complementary type, in or near the same area, and easy to reach from the activities immediately before and after it (minimize backtracking and long transit).
8. Respect the traveler's budget, interests, and adventure level, and honor any specific feedback comment.`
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
    const adventureLabels: Record<string, string> = {
      'none': 'Relaxed',
      'family': 'Family-friendly',
      'active': 'Active',
      'adrenaline': 'Adrenaline junky'
    };

    // ── Extract just enough context from the full itinerary so the replacement
    //    avoids duplicates, can reuse vetted alternatives, and fits the day.
    //    Only short names are passed (not full descriptions) to keep latency low.
    let existingActivitiesBlock = '';
    let alternativesBlock = '';
    let sameDayBlock = '';
    let otherDiningBlock = '';
    let sameSlotActivitiesBlock = '';

    if (isStructured) {
      try {
        const itin = JSON.parse(fullItinerary);
        const dayMatch = itemContext.match(/Day\s+(\d+)/i);
        const periodMatch = itemContext.match(/(Morning|Afternoon|Evening)/i);
        const dayNum = dayMatch ? parseInt(dayMatch[1], 10) : null;
        const day = dayNum != null ? (itin.days ?? []).find((d: any) => d.dayNumber === dayNum) : null;

        if (isDining) {
          // Dining only needs the SAME meal slot's other option (dedup is per-period;
          // repeats across days are fine) plus that slot's activities for proximity.
          const period = day && periodMatch
            ? (day.periods ?? []).find((p: any) => (p.label || '').toLowerCase() === periodMatch[1].toLowerCase())
            : null;
          if (period) {
            const otherDining = (period.dining ?? [])
              .map((d: any) => d?.name)
              .filter(Boolean);
            if (otherDining.length) {
              otherDiningBlock = otherDining.map((n: string) => `- ${n}`).join('\n');
            }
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
                if (act?.name) allNames.push(act.name);
              }
            }
          }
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

    const userPrompt = `CURRENT ITEM (to replace):
${itemContent}
Slot: ${itemContext}

${sameSlotActivitiesBlock ? `THIS MEAL SLOT (pick somewhere convenient to these):
${sameSlotActivitiesBlock}

` : ''}${otherDiningBlock ? `OTHER OPTION THIS SLOT (do NOT suggest this one — it's the same meal slot):
${otherDiningBlock}

` : ''}${sameDayBlock ? `THIS DAY'S PLAN (keep the replacement coherent with these — type, area, and easy transit between them):
${sameDayBlock}

` : ''}${existingActivitiesBlock ? `ALREADY IN THE PLAN (do NOT suggest any of these or close equivalents):
${existingActivitiesBlock}

` : ''}${alternativesBlock ? `ALMOST ADDED / ALTERNATIVES (prefer one of these if it fits the slot and the day):
${alternativesBlock}

` : ''}FULL TRIP CONTEXT:
- Destinations: ${tripPreferences.cities?.join(', ') || 'Not specified'}
- Traveling as: ${travelersLabelFor(tripPreferences.travelers, tripPreferences.groupSize)}
- Budget: ${getBudgetLabel(tripPreferences.budgetAccommodation)}
- Atmosphere: ${tripPreferences.atmosphere?.join(', ') || 'Balanced'}
- Adventure level: ${adventureLabels[tripPreferences.adventureLevel || ''] || tripPreferences.adventureLevel || 'Active'}
- Interests: ${tripPreferences.interests?.join(', ') || 'General'}
- Food preferences: ${tripPreferences.foodDrink?.join(', ') || 'Local cuisine'}
- Guided preference: ${tripPreferences.guidedPreference || 'Some guided'}
${tripPreferences.additionalNotes ? `- Additional notes: ${tripPreferences.additionalNotes}` : ''}

FEEDBACK:
${instruction}

Provide the updated item (just the line, nothing else):`;

    console.log('Calling Anthropic for point update...');

    const response = await fetch('https://api.anthropic.com/v1/messages', {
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
          { role: 'user', content: userPrompt }
        ],
        // 650: the old 500 plus Haiku 5.5's ~30% larger token count.
        max_tokens: 650,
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

    const data = await response.json();

    const costs = new CostTracker();
    costs.addAnthropic('item_update', HAIKU_REQUEST.model, data.usage);
    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: 'update-itinerary-item' });

    const rawText = responseText(data).trim() || itemContent;

    console.log('Point update raw:', rawText);

    if (isStructured) {
      try {
        // Strip any markdown code fences the model may have added
        const jsonText = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        const parsed = JSON.parse(jsonText);
        const name = (parsed.name || '').trim();
        const description = (parsed.description || '').trim();
        if (!name || !description) throw new Error('missing fields');
        return new Response(
          JSON.stringify({ updatedContent: JSON.stringify({ name, description }), changed: true }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      } catch {
        // Fallback: treat as plain description if JSON parse fails
        return new Response(
          JSON.stringify({ updatedContent: rawText, changed: rawText !== itemContent }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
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
