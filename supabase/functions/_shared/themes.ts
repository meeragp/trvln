// Shaping suggest-themes' output.
//
// When the traveler names no destination, each theme is its own trip to its
// own place, and the destination travels with the theme to generate-itinerary
// so the itinerary is researched where its title says it goes. The first
// theme is set where the batch's shared research (research-trip) resolved, so
// the itinerary generated up front keeps reusing that research; the other two
// are researched for their own destinations when opened.

import { sameDestination } from "./research.ts";
import { ADVISORY_RULE } from "./travelAdvisory.ts";

export type Theme = {
  id: string;
  name: string;
  emoji: string;
  tagline: string;
  // Only when the traveler named no destination.
  destination?: string[];
  // Set where research-trip resolved, so it can use the batch's research.
  sharesResearch?: boolean;
};

export const FALLBACK_THEMES: Omit<Theme, "destination" | "sharesResearch">[] = [
  { id: "immersive_culture", name: "Deep Cultural Dive", emoji: "🎭", tagline: "Museums, neighborhoods, and local traditions at a thoughtful, unhurried pace." },
  { id: "adventure_nature", name: "Active Explorer", emoji: "🏔️", tagline: "Trails, viewpoints, and the outdoors — an energetic loop through the region." },
  { id: "local_flavors", name: "Local Food & Vibes", emoji: "🍜", tagline: "Markets, family kitchens, and the best local tables, one bite at a time." },
];

const parseDestination = (value: unknown): string[] | undefined => {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  const clean = list
    .filter((d): d is string => typeof d === "string")
    .map(d => d.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 2);
  return clean.length > 0 ? clean : undefined;
};

// The prompt section asking for a destination per theme. Empty when the
// traveler named their own.
export function destinationInstructions(pickDestinations: boolean, chosen: string[] | null): string {
  if (!pickDestinations) return "";
  const placement = chosen
    ? `Theme 1 MUST be set in ${chosen.join(", ")} — that destination is already chosen and being researched; use exactly that string for its "destination". Themes 2 and 3 must each be set in a different destination that suits this traveler just as well: different from theme 1 and from each other.`
    : "Each of the 3 themes must be set in a different destination that suits this traveler.";
  return `
DESTINATIONS: The traveler named no destination, so each theme is a separate trip to a separate place. ${placement}
- Every destination must fit the traveler's logistics: their departure city and flight budget, the trip length, and the season they travel in.
- ${ADVISORY_RULE}
- A theme's name and tagline describe its own destination only — never another theme's.
- Name each destination concretely, the way the trip moves. A trip based in one place is a city: "Chiang Mai, Thailand". A trip that moves through an area (a trek, a road trip, island hopping) is the region plus the anchor towns that bound it: "Torres del Paine, Chile (Puerto Natales to Refugio Grey)". Never a continent or a vague area.
`;
}

export function responseFormat(pickDestinations: boolean): string {
  return pickDestinations
    ? `Respond with ONLY a JSON array of 3 objects, each with "id" (snake_case), "name", "emoji", "tagline", and "destination" (an array of 1-2 destination strings) fields. No other text.`
    : `Respond with ONLY a JSON array of 3 objects, each with "id" (snake_case), "name", "emoji", and "tagline" fields. No other text.`;
}

// `raw` is the model's parsed array, or null when it could not be parsed.
export function finalizeThemes(
  raw: unknown[] | null,
  opts: { pickDestinations: boolean; chosen: string[] | null },
): Theme[] {
  const parsed = Array.isArray(raw) && raw.length > 0;
  const source = parsed ? raw : FALLBACK_THEMES;
  return source.slice(0, 3).map((value, i) => {
    const t = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const theme: Theme = {
      id: typeof t.id === "string" && t.id ? t.id : `theme_${i + 1}`,
      name: typeof t.name === "string" && t.name ? t.name : `Theme ${i + 1}`,
      emoji: typeof t.emoji === "string" && t.emoji ? t.emoji : ["🌟", "✨", "🎯"][i],
      tagline: typeof t.tagline === "string" ? t.tagline : "",
    };
    if (!opts.pickDestinations) return theme;

    const { chosen } = opts;
    // The generic fallbacks fit anywhere, so they all stay where the research is.
    const destination = chosen && (i === 0 || !parsed) ? chosen : parseDestination(t.destination);
    if (destination) theme.destination = destination;
    if (destination && chosen && sameDestination(destination, chosen)) {
      theme.destination = chosen;
      theme.sharesResearch = true;
    }
    return theme;
  });
}
