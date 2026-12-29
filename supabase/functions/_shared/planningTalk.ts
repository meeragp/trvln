// Copy that talks about how the trip was planned rather than about the trip:
// "the bagel crawl is trimmed to a single stop", "the single bagel stop of
// this trip", "we've kept the morning light". The traveler never saw the
// longer version, so it reads as an apology for a draft they didn't ask for.
//
// The rule goes into every prompt that writes traveler-facing copy; the
// patterns check what comes back (scripts/eval-itinerary.mjs, and the client,
// which trims it out of trips already saved). Mirrored in
// src/lib/planningTalk.ts — keep the two in step (a test compares them).

export const TRAVELER_VOICE_RULE =
  `- SPEAK TO THE TRAVELER ABOUT THE TRIP, NEVER ABOUT THE PLANNING. Every name, description, overview, note and reason is read by someone on the trip, not someone reviewing how it was put together. Never say what was trimmed, cut, kept, moved, swapped or chosen over what; never call something the trip's only, single or one anything; never mention a place or activity only to say it is not included, not needed or does not suit the day; never write "we", "our", "us", "the plan" or "this itinerary". Bad: "the bagel crawl is trimmed to a single stop", "the single bagel stop of this trip", "we've kept the afternoon free". Good: "Grab a warm sesame bagel straight from the oven.", "The afternoon is free for the Old Port."`;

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
