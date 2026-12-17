// Mirrors supabase/functions/_shared/planningTalk.ts (the edge functions
// cannot import from src): copy that talks about how the trip was planned
// rather than about the trip. The generator is told not to write it; this
// finds it, and the day view trims it out of trips saved before the rule.
// src/lib/planningTalk.test.ts checks the two copies agree.

export interface PlanningTalkPattern {
  label: string;
  re: RegExp;
}

export const PLANNING_TALK: PlanningTalkPattern[] = [
  { label: "trimmed", re: /\btrim(?:med|s|ming)?\b/i },
  { label: "the trip's only", re: /\b(?:this|the)\s+(?:trip|itinerary|plan|day)['’]s\s+(?:only|single|one|lone)\b/i },
  {
    label: "the only … of this trip",
    re: /\b(?:only|single|lone|one)\s+[\p{L}-]+(?:\s+[\p{L}-]+)?\s+(?:stop|meal|visit|pick|outing)s?\s+(?:of|on|in|for)\s+(?:this|the)\s+(?:trip|itinerary|plan)\b/iu,
  },
  { label: "we / our", re: /\b(?:we(?:['’](?:ve|re|ll|d))?|our|ours)\b/i },
  // Lowercase only: "US$12" is a currency.
  { label: "us", re: /\bus\b/ },
  { label: "the plan / this itinerary", re: /\b(?:the|this|your)\s+(?:plan|itinerary)\b/i },
  { label: "cut / kept to", re: /\b(?:cut|dropped|swapped|pared|narrowed|kept)\s+(?:down\s+)?(?:to|out|in|for|from)\b/i },
  { label: "slotted", re: /\bslotted\b/i },
];

/** The planning-talk phrases in a piece of copy, as written. */
export function findPlanningTalk(text: string): string[] {
  if (!text) return [];
  return PLANNING_TALK.flatMap(({ re }) => {
    const m = text.match(re);
    return m ? [m[0]] : [];
  });
}

export const hasPlanningTalk = (text: string) => PLANNING_TALK.some(({ re }) => re.test(text));
