// How hard an "Active" trip should be: the stops on the slider that shows on
// the Vibe step while Active is picked. The ids mirror
// supabase/functions/_shared/activityLevel.ts, which tells the planner what
// each one means. Change the two together.

export const ACTIVITY_LEVELS = [
  { id: 'easy', label: 'Easy', example: 'Gentle walks, flat trails and calm-water kayaking. No experience needed.' },
  { id: 'moderate', label: 'Moderate', example: 'Half-day hikes with some climbing, a few hours of kayaking or cycling.' },
  { id: 'hard', label: 'Hard', example: 'Big climbs and long days, overnight hikes included. Tough, but no scrambling.' },
  { id: 'expert', label: 'Expert', example: 'Scrambles, exposed ridges and technical routes. You have the skills and the gear.' },
] as const;

export type ActivityLevel = typeof ACTIVITY_LEVELS[number]['id'];

export const DEFAULT_ACTIVITY_LEVEL: ActivityLevel = 'moderate';

/** The slider stop for a level. Trips saved before it existed have none. */
export function activityLevelIndex(level?: string | null): number {
  const i = ACTIVITY_LEVELS.findIndex(l => l.id === level);
  return i >= 0 ? i : ACTIVITY_LEVELS.findIndex(l => l.id === DEFAULT_ACTIVITY_LEVEL);
}
