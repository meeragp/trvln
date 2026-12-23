// Five short trip wishes for the home screen, written fresh for each calendar
// date and never shown on another. Slight variations on an earlier wish are
// fine; the same wish is not.
//
// Self-contained (no remote imports) so its tests run anywhere. The function
// passes in the store and the model call.

export const OPEN_COUNT = 3;
export const GROUP_COUNT = 2;
export const WISH_COUNT = OPEN_COUNT + GROUP_COUNT;
/** Longest wish that fits on one line on a phone. */
export const MAX_WISH_LENGTH = 30;
const ATTEMPTS = 3;
const DAY_MS = 86_400_000;

// Shows the model the voice. Never returned as wishes themselves.
const EXAMPLES = {
  open: ["Japan, beyond Tokyo", "Two weeks by train", "Dark skies and hot springs"],
  group: ["8 friends from 3 cities", "Three generations, one house"],
};

export interface WishStore {
  /** The day's wishes in order, or [] if none are written yet. */
  forDay(day: string): Promise<string[]>;
  /** The latest wishes, so the model can steer away from them. */
  recent(limit: number): Promise<string[]>;
  /** Which of these keys any day has already used. */
  usedKeys(keys: string[]): Promise<string[]>;
  /** Saves all five or none. False if the day or any wish was already taken. */
  save(day: string, wishes: { wish: string; key: string }[]): Promise<boolean>;
}

export type WriteWishes = (prompt: { system: string; user: string }) => Promise<string>;

// Holidays the prompt asks to avoid, dropped here if one slips through.
const HOLIDAY = /\b(christmas|xmas|new year'?s?|nye|thanksgiving|easter(?! island)|hanukkah|halloween|valentine'?s?|holiday season|festive)\b/i;

/** Two wishes that differ only in case, spacing or punctuation are the same. */
export const wishKey = (wish: string) =>
  wish.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");

/** Whether a traveler could be on this date now, somewhere in the world. Keeps
 *  callers from having wishes written for arbitrary dates. */
export function isCurrentDay(day: string, now: number): boolean {
  const start = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== day) return false;
  // Local dates run from UTC-12 to UTC+14.
  return now >= start - 14 * 3_600_000 && now < start + DAY_MS + 12 * 3_600_000;
}

export const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

// The prompt leaves the date out on purpose: given one, the model writes about
// whatever holiday is nearest.
export function buildWishPrompt(recent: string[]) {
  return {
    system: `You write the short trip wishes on a travel planning app's home screen. A traveler who doesn't know where to go taps one to start planning.

Each wish:
- is 3 to 6 words and at most ${MAX_WISH_LENGTH} characters, including spaces
- carries something to plan with: a place, a pace, a season, a budget, a length or who is going
- sounds like a person talking, not an advert
- starts with a capital, has no full stop, quotes, emoji or dashes
- is a trip a real person could take, suitable for everyone
- is specific and a little playful, never generic ("Family holiday by the coast" is too plain)
- works any time of year: no holidays, no dates, nothing about how soon the trip is. A season or month is fine now and then, in at most one or two of the list

"open" wishes suit anyone. "group" wishes say who is going: friends, a family, couples, a celebration.
Vary the kind of trip across the list: nature, food, cities, culture, rest, adventure.

The voice, as examples only (do not return these):
open: ${EXAMPLES.open.join(" | ")}
group: ${EXAMPLES.group.join(" | ")}

Return only JSON: {"open": [10 wishes], "group": [8 wishes]}`,
    user: `Write a new set of wishes.${recent.length
      ? `\n\nAlready used. A fresh variation is fine, the same wish is not:\n${recent.join("\n")}`
      : ""}`,
  };
}

/** The usable wishes in the model's answer: right length, clean, no doubles. */
export function readWishes(text: string): { open: string[]; group: string[] } {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) ?? {};
  } catch { /* unreadable: no wishes, and the caller tries again */ }
  const seen = new Set([...EXAMPLES.open, ...EXAMPLES.group].map(wishKey));
  const clean = (list: unknown) =>
    (Array.isArray(list) ? list : [])
      .filter((w): w is string => typeof w === "string")
      .map(w => w.trim().replace(/\s+/g, " ").replace(/\.$/, ""))
      .filter(w => {
        const key = wishKey(w);
        if (!key || w.length > MAX_WISH_LENGTH || /[—–"<>{}]/.test(w) || HOLIDAY.test(w.replace(/’/g, "'")) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  return { open: clean(raw.open), group: clean(raw.group) };
}

/** The day's five wishes: the saved ones, or new ones written and saved now.
 *  Null if they couldn't be written. */
export async function wishesForDay(store: WishStore, write: WriteWishes, day: string): Promise<string[] | null> {
  const saved = await store.forDay(day);
  if (saved.length === WISH_COUNT) return saved;

  const avoid = await store.recent(200);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const { open, group } = readWishes(await write(buildWishPrompt(avoid)));
    const used = new Set(await store.usedKeys([...open, ...group].map(wishKey)));
    const fresh = (list: string[]) => list.filter(w => !used.has(wishKey(w)));
    const [a, b, c] = fresh(open);
    const [x, y] = fresh(group);
    if (c && y) {
      // Group trips sit between the open ones, so a crew sees the app is for
      // them too.
      const wishes = [a, x, b, y, c];
      if (await store.save(day, wishes.map(wish => ({ wish, key: wishKey(wish) })))) return wishes;
      // Someone else opened the app at the same moment and saved first.
      const theirs = await store.forDay(day);
      if (theirs.length === WISH_COUNT) return theirs;
    }
    avoid.push(...open, ...group);
  }
  return null;
}
