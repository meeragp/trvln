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

// What each level means for a plan, concrete enough to pick a trail by. Hard
// and expert differ by technical skill, not by length: a tough overnight hike
// with no scrambling is hard.
const LEVEL_MEANING: Record<ActivityLevel, string> = {
  easy: "EASY — gentle walks and flat trails of an hour or two, calm-water paddles, relaxed bike paths; no fitness or experience needed, and no long or steep hikes",
  moderate: "MODERATE — half-day hikes with some climbing, a few hours of kayaking or cycling; regular fitness, no technical skill",
  hard: "HARD — full-day hikes with big climbs, long paddles and rides; fit and experienced, so a short easy stroll does not count as the day's activity. Nothing technical: no scrambling, exposed ridges or climbing gear. Overnight and hut-to-hut hikes fit this level, but plan a night on the trail only if the traveler asks for one, chose a backcountry atmosphere, or is on a trekking trip",
  expert: "EXPERT — scrambles, exposed ridges, technical summits and routes, serious water, for a day or several; very fit and skilled. The same rule holds for nights on the trail: only if they ask for one, chose a backcountry atmosphere, or are on a trekking trip. Say what skill, gear or permits each one needs and what conditions rule it out, and say plainly whether the plan is to go with a guide or on their own: a day called guided is written as guided, and a route is never called non-technical if it needs scrambling or a helmet",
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
