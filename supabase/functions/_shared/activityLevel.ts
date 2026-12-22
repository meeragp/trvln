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

// What each level means for a plan, concrete enough to pick a trail by
const LEVEL_MEANING: Record<ActivityLevel, string> = {
  easy: "EASY — gentle walks and flat trails of an hour or two, calm-water paddles, relaxed bike paths; no fitness or experience needed, and no long or steep hikes",
  moderate: "MODERATE — half-day hikes with some climbing, a few hours of kayaking or cycling; regular fitness, no technical skill",
  hard: "HARD — full-day hikes with big climbs, long paddles and rides; fit and experienced, so a short easy stroll does not count as the day's activity",
  expert: "EXPERT — summits, scrambles, technical or multi-day routes, serious water; very fit and skilled. Say what skill, gear, permits or guide each one needs, and what conditions rule it out",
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
  return `${label}. How hard its physical activities (hikes, kayaking, cycling and the like) should be: ${LEVEL_MEANING[level]}. This sets difficulty, not quantity: it is no reason to add hikes to a city trip, and anything the traveler says in their own words about difficulty or mobility wins`;
}

/** The same for the activities search. Nothing for moderate, which is what
 *  an ordinary answer already covers. */
export function activityLevelClause(adventureLevel?: string | null, activityLevel?: string | null): string {
  const level = levelFor(adventureLevel, activityLevel);
  if (!level || level === "moderate") return "";
  return ` For anything physical (hikes, paddling, cycling), the traveler wants this level: ${LEVEL_MEANING[level]}. Name options at that level and give each one's distance, elevation gain and difficulty.`;
}
