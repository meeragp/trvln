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

// An option the traveler set aside, with why when they said. Kept in their
// preferences, so every later suggestion for this trip steers away from it.
export type PassedOption = {
  name: string;
  destination?: string[];
  tagline?: string;
  reason?: string;
};

// An option already on the traveler's screen, when asking for more.
export type CurrentOption = {
  name: string;
  destination?: string[];
  tagline?: string;
};

const describeOption = (o: { name: string; destination?: string[]; tagline?: string }) =>
  [o.name, o.destination?.length ? `(${o.destination.join(", ")})` : "", o.tagline ? `— ${o.tagline}` : ""]
    .filter(Boolean).join(" ");

// The context section listing what the traveler passed on, and why. What they
// said is the strongest signal of what they want: a reason like "too cold in
// winter" rules out every similar place, not just the one they passed on.
export function passedOnSection(passed: PassedOption[]): string {
  if (passed.length === 0) return "";
  const lines = passed.map(p => `- ${describeOption(p)}${p.reason ? `\n  Why they passed: "${p.reason}"` : "\n  (No reason given)"}`);
  return `## OPTIONS THEY ALREADY PASSED ON
${lines.join("\n")}`;
}

// The prompt section for asking for more options beside the ones on screen.
export function moreInstructions(count: number, current: CurrentOption[], passed: PassedOption[], ask: string): string {
  const onScreen = current.length > 0
    ? `They already have these options, which they are keeping:
${current.map(c => `- ${describeOption(c)}`).join("\n")}
Each new theme must be clearly different from every one of them: a different angle${current.some(c => c.destination?.length) ? " and a different destination" : ""}.`
    : "";
  return `
MORE OPTIONS: The traveler wants ${count === 1 ? "one more option" : `${count} more options`} to choose from.
${onScreen}
Everything in their inputs still applies to the new ${count === 1 ? "option" : "options"}: their notes, dates, budget and where they fly from. If they asked for an international trip, it must be international.
${passed.length > 0 ? `Never suggest an option they passed on (see OPTIONS THEY ALREADY PASSED ON), nor one that the reason they gave would rule out just the same. Read each reason as a preference about the whole trip: it rules out what it names, not everything loosely like the option.
A reason is never a reason to make the trip farther, longer or pricier to get to: the new option must be no harder to reach from where they fly from than the options they have already seen. If they passed on one as too far, the new one must be closer.` : ""}
${ask ? `What they asked for in the new option, in their words: "${ask}". Honour it, within their logistics.` : ""}
Always answer with exactly ${count === 1 ? "one theme" : `${count} themes`}, never an empty array: if no option fits everything perfectly, suggest the closest fit.
`.replace(/\n{2,}/g, "\n");
}

// The prompt section asking for a destination per theme. Empty when the
// traveler named their own.
export function destinationInstructions(pickDestinations: boolean, chosen: string[] | null, count = 3): string {
  if (!pickDestinations) return "";
  const placement = chosen
    ? `Theme 1 MUST be set in ${chosen.join(", ")} — that destination is already chosen and being researched; use exactly that string for its "destination". Themes 2 and 3 must each be set in a different destination that suits this traveler just as well: different from theme 1 and from each other.`
    : count === 1
      ? "The theme must be set in a destination that suits this traveler."
      : `Each of the ${count} themes must be set in a different destination that suits this traveler.`;
  return `
DESTINATIONS: The traveler named no destination, so each theme is a separate trip to a separate place. ${placement}
- Every destination must fit the traveler's logistics: their departure city and flight budget, the trip length, and the season they travel in.
- ${ADVISORY_RULE}
- A theme's name and tagline describe its own destination only — never another theme's.
- Name each destination concretely, the way the trip moves. A trip based in one place is a city: "Chiang Mai, Thailand". A trip that moves through an area (a trek, a road trip, island hopping) is the region plus the anchor towns that bound it: "Torres del Paine, Chile (Puerto Natales to Refugio Grey)". Never a continent or a vague area.
`;
}

export function responseFormat(pickDestinations: boolean, count = 3): string {
  const objects = count === 1 ? "1 object" : `${count} objects`;
  return pickDestinations
    ? `Respond with ONLY a JSON array of ${objects}, each with "id" (snake_case), "name", "emoji", "tagline", and "destination" (an array of 1-2 destination strings) fields. No other text.`
    : `Respond with ONLY a JSON array of ${objects}, each with "id" (snake_case), "name", "emoji", and "tagline" fields. No other text.`;
}

// A theme id not already used by an option on screen: the client keys each
// option's state by its id, so a repeat would merge two options into one.
export function uniqueId(id: string, taken: Set<string>): string {
  if (!taken.has(id)) return id;
  let n = 2;
  while (taken.has(`${id}_${n}`)) n++;
  return `${id}_${n}`;
}

// The card shows the emoji before the name, so a name the model wrote with
// its emoji in front ("🌵 Desert Canyons") would show it twice.
function themeName(name: unknown, emoji: unknown, i: number): string {
  if (typeof name !== "string" || !name.trim()) return `Theme ${i + 1}`;
  const trimmed = name.trim();
  if (typeof emoji === "string" && emoji && trimmed.startsWith(emoji)) {
    return trimmed.slice(emoji.length).trim() || trimmed;
  }
  return trimmed;
}

// `raw` is the model's parsed array, or null when it could not be parsed.
// More options for a trip (`count` and `taken` set) get no generic fallbacks:
// one would repeat an option or ignore what the traveler said, so nothing is
// better, and the caller says it couldn't find one.
export function finalizeThemes(
  raw: unknown[] | null,
  opts: { pickDestinations: boolean; chosen: string[] | null; count?: number; taken?: Set<string> },
): Theme[] {
  const count = opts.count ?? 3;
  const taken = new Set(opts.taken ?? []);
  const parsed = Array.isArray(raw) && raw.length > 0;
  if (!parsed && opts.taken) return [];
  const source = parsed ? raw : FALLBACK_THEMES;
  return source.slice(0, count).map((value, i) => {
    const t = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const id = uniqueId(typeof t.id === "string" && t.id ? t.id.slice(0, 80) : `theme_${i + 1}`, taken);
    taken.add(id);
    const theme: Theme = {
      id,
      name: themeName(t.name, t.emoji, i),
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

// The theme's section of generate-itinerary's prompt: what the theme is, and
// what the traveler asked of it from its card before it was written.
export function themeContextFor(theme?: { name?: string; emoji?: string; note?: string } | null): string {
  if (!theme?.name) return "";
  let context = `## ${theme.emoji || "🌟"} THEME: ${theme.name.toUpperCase()}
This itinerary MUST embody the "${theme.name}" theme throughout.
- Every activity, restaurant, and experience should reinforce this theme
- Make bold choices that fit this specific angle on the trip
- This theme should make this itinerary feel DISTINCTLY different from other possible versions
- The theme should influence: which neighborhoods to visit, which activities to prioritize, dining choices, timing of activities, and overall vibe`;
  const note = theme.note?.trim();
  if (note) {
    context += `

The traveler saw this theme before it was planned and asked, in their words: "${note}"
Plan this version of the trip with that in mind. Where it conflicts with the theme, their ask wins.`;
  }
  return context;
}
