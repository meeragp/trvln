import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { GROUP_SIZE_MAX, travelersLabelFor } from "../_shared/party.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { type DestinationRow, waitForResolvedDestination } from "../_shared/research.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Input validation schema
const PreferencesSchema = z.object({
  media: z.array(z.object({
    type: z.enum(['image', 'video']),
    preview: z.string().max(10000).optional(),
    url: z.string().max(1000).optional(),
    name: z.string().max(200).optional(),
  })).max(10).default([]),
  cities: z.array(z.string().max(100)).max(20).default([]),
  budgetAccommodation: z.number().min(0).max(100).default(50),
  budgetFlight: z.number().min(0).max(100).default(50),
  dateFlexibility: z.enum(['anytime', 'month', 'strict', 'flexible-days']).default('anytime'),
  startDate: z.string().max(50).optional(),
  endDate: z.string().max(50).optional(),
  targetMonth: z.string().max(50).default(''),
  durationFlexibility: z.enum(['weekend', 'long-weekend', '1-week', '2-weeks', 'strict', 'flexible-days', 'flexible']).default('1-week'),
  durationDays: z.number().min(1).max(90).default(7),
  noFlight: z.boolean().default(false),
  departureCity: z.string().max(100).default(''),
  flightDirectness: z.enum(['nonstop', 'short-layover', 'long-layover']).default('short-layover'),
  atmosphere: z.array(z.string().max(50)).max(10).default([]),
  adventureLevel: z.enum(['none', 'family', 'active', 'adrenaline']).default('active'),
  guidedPreference: z.enum(['self-guided', 'some-guided', 'fully-guided']).default('some-guided'),
  foodDrink: z.array(z.string().max(50)).max(10).default([]),
  interests: z.array(z.string().max(50)).max(20).default([]),
  additionalNotes: z.string().max(5000).default(''),
  // Who is travelling: 'solo' | 'couple' | 'friends' | 'family', or '' when not said
  travelers: z.string().max(50).default(''),
  // Head count for friends and family; ignored for solo and couple
  groupSize: z.number().int().min(1).max(GROUP_SIZE_MAX).optional(),
});

const RequestSchema = z.object({
  preferences: PreferencesSchema,
  // The batch's research-trip pass. With no destination in the preferences,
  // the themes wait for the one it picks so they describe the same trip.
  researchId: z.string().uuid().optional(),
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


// All three themes are itineraries of one trip to one place. A theme named for
// somewhere else ("Patagonian Wilderness Hike" on a trip to Oaxaca) is
// researched and written for the trip's destination all the same, so its
// itinerary contradicts its title.
function destinationRule(destinations: string[] | null): string {
  if (!destinations || destinations.length === 0) return "";
  return `
DESTINATION: This trip goes to ${destinations.join(", ")}. All three themes must be different ways to experience that destination and the places reachable from it on this trip. Never name, evoke, or depend on another country or region — no landmark, landscape, or cuisine from elsewhere in a theme's name or tagline.
`;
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

    const { preferences, researchId } = validationResult.data;
    console.log("Suggesting themes for preferences:", JSON.stringify(preferences, null, 2));

    const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");
    if (!GOOGLE_API_KEY) {
      throw new Error("GOOGLE_API_KEY is not configured");
    }

    const {
      media,
      cities,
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
      guidedPreference,
      foodDrink,
      interests,
      additionalNotes,
      travelers,
      groupSize,
    } = preferences;

    // Every variant is researched and written for the batch's one destination,
    // so a theme set somewhere else produces an itinerary that contradicts its
    // own title. When the traveler named no place, wait for the one
    // research-trip chose and keep all three themes there.
    const chosenDestination = cities.length === 0 && researchId
      ? await waitForResolvedDestination(() => lookupDestination(researchId))
      : null;
    if (chosenDestination) console.log("Themes constrained to resolved destination:", chosenDestination);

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
      case "weekend": durationContext = "2-3 days"; break;
      case "long-weekend": durationContext = "4-5 days"; break;
      case "1-week": durationContext = "7 days"; break;
      case "2-weeks": durationContext = "14 days"; break;
      case "strict": durationContext = `exactly ${durationDays} days`; break;
      case "flexible-days":
      case "flexible": durationContext = `approximately ${durationDays} days (flexible)`; break;
      default: durationContext = `approximately ${durationDays} days`;
    }

    // Adventure level labels
    const adventureLabels: Record<string, string> = {
      'none': 'Relaxed',
      'family': 'Family-friendly',
      'active': 'Active',
      'adrenaline': 'Adrenaline junky'
    };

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
      flightContext = `${departureCity ? `From ${departureCity}, ` : ""}${flightPref}`;
    }

    // Build context for theme suggestion with ALL user inputs
    const context = `
## INSPIRATION (Must-visit destinations)
Destinations: ${cities?.length > 0
  ? cities.join(", ")
  : chosenDestination
    ? `${chosenDestination.join(", ")} (chosen for this traveler — the whole trip takes place here)`
    : "Not specified - suggest destinations"}
Media/screenshots uploaded: ${media?.length > 0 ? `${media.length} inspiration images/videos` : "None"}

## LOGISTICS
Budget (Accommodation): ${getBudgetLabel(budgetAccommodation || 50)}
Budget (Flights): ${getBudgetLabel(budgetFlight || 50)}
Duration: ${durationContext}
Dates: ${dateContext}
${noFlight ? "No flight needed" : flightContext}

## VIBE
Traveling as: ${travelersLabelFor(travelers, groupSize)}
Atmosphere: ${atmosphere?.length > 0 ? atmosphere.join(", ") : "Not specified"}
Adventure level: ${adventureLabels[adventureLevel] || adventureLevel || "Not specified"}
Guided preference: ${guidedPreference || "some-guided"}
Food & drink preferences: ${foodDrink?.length > 0 ? foodDrink.join(", ") : "Not specified"}
Interests (ranked): ${interests?.length > 0 ? interests.join(" > ") : "Not specified"}

## ADDITIONAL NOTES
${additionalNotes || "None provided"}
`.trim();

    const systemPrompt = `You are a travel expert. Based on the traveler's inputs, suggest 3 DISTINCT itinerary themes that would appeal to them.

Each theme should:
1. Be meaningfully different from the others (not just variations of the same thing)
2. Be relevant to what they've expressed interest in
3. Have a clear, evocative name (2-4 words max)
4. Include an appropriate emoji
5. Have a short tagline (one sentence, 12-18 words) that captures the angle and pace of the theme

Examples of good theme variety:
- For "Tokyo, food lover": "🍜 Ramen Pilgrimage", "🌸 Traditional Kyoto Side Trip", "🎮 Otaku & Gaming Culture"
- For "Italy honeymoon": "💕 Romantic Classics", "🍷 Wine Country Escape", "🏖️ Amalfi Coast Bliss"
- For "Peru adventure": "🏔️ Inca Trail Trek", "🌿 Amazon Jungle Immersion", "🍽️ Culinary Lima"

Example tagline: "Water, walls, and waterfront villages — the classic Boka Bay loop at an easy pace."

The themes should feel tailored to THIS specific traveler, not generic.
${destinationRule(chosenDestination)}

Respond with ONLY a JSON array of 3 objects, each with "id" (snake_case), "name", "emoji", and "tagline" fields. No other text.`;

    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${GOOGLE_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "models/gemini-2.5-flash",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: context },
        ],
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("Google AI error:", response.status, errorText);
      
      if (response.status === 429) {
        return new Response(
          JSON.stringify({ error: "Rate limit exceeded. Please try again in a moment." }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      
      if (response.status === 402) {
        return new Response(
          JSON.stringify({ error: "AI credits exhausted. Please add more credits to continue." }),
          { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      
      throw new Error("Failed to suggest themes");
    }

    const data = await response.json();
    // OpenAI-compat endpoint, so usage arrives in OpenAI shape.
    const costs = new CostTracker();
    costs.addGeminiOpenAI("suggest_themes", "models/gemini-2.5-flash", data.usage);
    console.log("[cost] summary " + JSON.stringify(costs.summary()));
    void persistCost(costs, { function_name: "suggest-themes" });
    const content = data.choices?.[0]?.message?.content || "";
    
    console.log("Raw theme response:", content);

    // Parse JSON from response (handle markdown code blocks)
    let themes;
    try {
      const jsonMatch = content.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        themes = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error("No JSON array found in response");
      }
    } catch (parseError) {
      console.error("Failed to parse themes:", parseError);
      // Fallback themes based on interests
      themes = [
        { id: "immersive_culture", name: "Deep Cultural Dive", emoji: "🎭", tagline: "Museums, neighborhoods, and local traditions at a thoughtful, unhurried pace." },
        { id: "adventure_nature", name: "Active Explorer", emoji: "🏔️", tagline: "Trails, viewpoints, and the outdoors — an energetic loop through the region." },
        { id: "local_flavors", name: "Local Food & Vibes", emoji: "🍜", tagline: "Markets, family kitchens, and the best local tables, one bite at a time." },
      ];
    }

    // Ensure we have exactly 3 themes with required fields
    const validThemes = themes.slice(0, 3).map((t: any, i: number) => ({
      id: t.id || `theme_${i + 1}`,
      name: t.name || `Theme ${i + 1}`,
      emoji: t.emoji || ["🌟", "✨", "🎯"][i],
      tagline: t.tagline || "",
    }));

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
