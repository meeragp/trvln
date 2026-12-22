// How hard an "Active" trip should be. The form asks with a slider that shows
// only while Active is picked, because active means a flat lakeside walk to one
// traveler and a summit day to another.
//
// The ids mirror src/lib/activityLevel.ts, which holds the wording the
// traveler sees on the form. Change the two together.

export const ACTIVITY_LEVELS = ["easy", "moderate", "hard", "expert"] as const;
export type ActivityLevel = typeof ACTIVITY_LEVELS[number];

const ADVENTURE_LABELS: Record<string, string> = {
  none: "Relaxed",
  family: "Family-friendly",
  active: "Active",
  adrenaline: "Adrenaline junky",
};

// What each level means, concrete enough to pick a trail by. Hard and expert
// differ by how difficult the ground is, not by length: a tough overnight hike
// on a good trail is hard.
const LEVEL_MEANING: Record<ActivityLevel, string> = {
  easy: "EASY — gentle walks and flat trails of an hour or two, calm-water paddles, relaxed bike paths; no fitness or experience needed",
  moderate: "MODERATE — half-day hikes with some climbing, a few hours of kayaking or cycling; regular fitness, no technical skill",
  hard: "HARD — full-day hikes with big climbs, long paddles and rides, overnight or hut-to-hut routes; fit and experienced, but nothing technical or exposed",
  expert: "EXPERT — the most difficult trails: very steep, rough, exposed or technical routes, serious water; very fit and skilled. Scrambling is welcome but not required",
};

export const activityLevelOf = (value: unknown): ActivityLevel | null =>
  (ACTIVITY_LEVELS as readonly unknown[]).includes(value) ? value as ActivityLevel : null;

/** The level that applies to this trip: null unless Active is picked, since
 *  the slider is hidden (and may hold an old answer) under anything else. */
const levelFor = (adventureLevel?: string | null, activityLevel?: string | null): ActivityLevel | null =>
  adventureLevel === "active" ? activityLevelOf(activityLevel) : null;

/** The adventure level as a prompt says it, with how hard "Active" is. Empty
 *  when the trip has none, so each prompt keeps its own fallback. */
export function adventureLabelFor(adventureLevel?: string | null, activityLevel?: string | null): string {
  if (!adventureLevel) return "";
  const label = ADVENTURE_LABELS[adventureLevel] ?? adventureLevel;
  const level = levelFor(adventureLevel, activityLevel);
  if (!level) return label;
  return `${label}. Physical activities (hikes, kayaking, cycling and the like) should be ${LEVEL_MEANING[level]}. This sets difficulty, not quantity, so it adds no hikes to a city trip, and the traveler's own words about difficulty or mobility win over it`;
}

/** What hard and expert ask of a whole itinerary, for the call that plans one.
 *  Empty for the gentler levels, which need no minimum. */
export function activityPlanRule(adventureLevel?: string | null, activityLevel?: string | null): string {
  const level = levelFor(adventureLevel, activityLevel);
  if (level !== "hard" && level !== "expert") return "";
  return `On an outdoor trip, most full days have one main outing that is truly ${level.toUpperCase()}. Town walks, paved paths and famous easy viewpoints only fill in around it; lighter days are for arrival, recovery or time on the water. Say what skill and gear each big outing needs and whether it is guided, and end its description with when to call it off, worded "Skip it in" plus the bad conditions ("Skip it in rain, snow or high wind."). Plan a night on the trail only if they ask for one, chose a backcountry atmosphere, or are on a trekking trip.`;
}

/** The same check for the plan review, which can name a harder route in time
 *  for the day writers to use it. */
export function activityReviewCheck(adventureLevel?: string | null, activityLevel?: string | null): string {
  const level = levelFor(adventureLevel, activityLevel);
  if (level !== "hard" && level !== "expert") return "";
  return `**Too easy** — on an outdoor trip, if fewer than half of the full days have a main outing that is truly ${level.toUpperCase()}, report this first: take the easiest day that is not for arrival, recovery or water, and name one specific ${level.toUpperCase()} route near its area, used on no other day, to replace its main activity and its title.`;
}

/** The same for the activities search. Nothing for moderate, which is what
 *  an ordinary answer already covers. */
export function activityLevelClause(adventureLevel?: string | null, activityLevel?: string | null): string {
  const level = levelFor(adventureLevel, activityLevel);
  if (!level || level === "moderate") return "";
  return ` For anything physical (hikes, paddling, cycling), the traveler wants this level: ${LEVEL_MEANING[level]}. Name options at that level and give each one's distance, elevation gain and difficulty.`;
}
