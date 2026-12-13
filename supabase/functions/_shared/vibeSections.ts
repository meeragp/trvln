// The vibe check's sections, derived from an itinerary's stops. Itineraries
// carry no vibe field, so each stop is sorted by its kind, its free-form tags
// and (failing those) keywords in its name and description. A section is only
// offered when the plan has a stop in it: no asking "more nightlife?" of a
// trip with none.
//
// Pure, so the same mapping serves the invitee page now and the revision
// prompt (M4) later.

import { listStops, type StopRef } from "./stopIds.ts";

export const VIBE_KEYS = ["food", "culture", "outdoors", "nightlife", "downtime"] as const;
export type VibeKey = typeof VIBE_KEYS[number];
// For most sections "more" and "less" mean more or less of it. Food is the
// exception: meals are fixed, so its scale is casual ("less") to special
// ("more"). Anything reading vibe answers (the revision prompt) must say so.
export const VIBE_DIRECTIONS = ["more", "just_right", "less"] as const;
export type VibeDirection = typeof VIBE_DIRECTIONS[number];

export const isVibeKey = (v: unknown): v is VibeKey => typeof v === "string" && (VIBE_KEYS as readonly string[]).includes(v);

// Checked in this order; the first section with a matching word wins. Words
// match whole tags, or whole words in the name and description.
const WORDS: [VibeKey, string[]][] = [
  ["nightlife", ["nightlife", "bar", "bars", "club", "clubs", "live music", "cocktail", "cocktails", "mezcal", "pub", "speakeasy", "dancing"]],
  ["food", ["food", "culinary", "market", "wine", "tasting", "cooking class", "street food", "brewery"]],
  ["outdoors", ["nature", "hiking", "hike", "adventure", "active", "beach", "park", "outdoors", "outdoor", "trail", "garden", "kayak", "surf", "viewpoint"]],
  ["culture", ["cultural", "culture", "museum", "history", "historic", "architecture", "educational", "art", "gallery", "cathedral", "church", "temple", "ruins", "monument"]],
  ["downtime", ["relax", "relaxing", "spa", "leisure", "wander", "stroll", "free time", "downtime", "rest", "hammam", "pool"]],
];

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
const hasWord = (text: string, word: string) =>
  new RegExp(`(^|[^a-z])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(text);

/** The one section a stop counts toward. */
export function vibeOf(stop: Pick<StopRef, "kind" | "stop" | "periodLabel">): VibeKey {
  const tags = Array.isArray(stop.stop.tags)
    ? stop.stop.tags.filter((t): t is string => typeof t === "string").map(norm)
    : [];
  const text = norm(`${stop.stop.name ?? ""} ${stop.stop.description ?? ""}`);
  // Drinks after dark are nightlife even when the model tagged them "food"
  // (an activity; dinner at a wine bar is still dinner).
  if (stop.kind === "activity" && /evening|night/i.test(stop.periodLabel) && WORDS[0][1].some(w => hasWord(text, w) || tags.includes(w))) return "nightlife";
  if (stop.kind === "dining") return "food";
  for (const [key, words] of WORDS) if (tags.some(t => words.includes(t))) return key;
  for (const [key, words] of WORDS) if (words.some(w => hasWord(text, w))) return key;
  return "downtime";
}

export interface VibeSection {
  key: VibeKey;
  /** A few of the section's stops, for "e.g." lines under the question. */
  examples: string[];
  stopCount: number;
}

/** The sections this itinerary has stops in, in VIBE_KEYS order. */
export function vibeSections(itinerary: unknown): VibeSection[] {
  const by = new Map<VibeKey, string[]>();
  for (const stop of listStops(itinerary)) {
    const key = vibeOf(stop);
    by.set(key, [...(by.get(key) ?? []), stop.name]);
  }
  return VIBE_KEYS.filter(k => by.has(k)).map(key => {
    const names = by.get(key)!;
    return { key, examples: [...new Set(names)].slice(0, 3), stopCount: names.length };
  });
}
