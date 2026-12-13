// summary.assumptions arrives as one flat list of sentences, written by several
// generation passes (the planner's notes, the overview, failed-day notices).
// Shown as-is it is a wall of text with no context, and the passes often say
// the same thing twice. This:
//   - drops notes about how the research went ("X was excluded", "research
//     is thin") — the traveler never saw those places and can't act on it;
//   - drops near-duplicates, keeping the fuller wording;
//   - moves a note that is about one stop or one day onto that stop or day;
//   - sorts what is left, the trip-wide notes, into groups to act on.
// It runs on the client so saved trips benefit too.

import type { BookingItem, ItineraryData } from "@/types/itinerary";

export type AssumptionGroupId = 'check' | 'book' | 'conditions' | 'costs' | 'notes';

export interface AssumptionGroup {
  id: AssumptionGroupId;
  label: string;
  items: string[];
}

const LABELS: Record<AssumptionGroupId, string> = {
  check: 'Check before you go',
  book: 'Book ahead',
  conditions: 'Weather, parking & access',
  costs: 'Costs',
  notes: 'Good to know',
};

const ORDER: AssumptionGroupId[] = ['check', 'book', 'conditions', 'costs', 'notes'];

// First match wins, so the order matters: a sentence that tells the traveler
// to confirm something is a to-do even when it is also about parking or price.
const RULES: [AssumptionGroupId, RegExp][] = [
  // Something went wrong in generation — the traveler has to act on it.
  ['check', /\bregenerate\b|could not be (generated|prepared)/i],
  ['check', /\b(confirm(ed)?|verify|verified|check(ed)?|double-check)\b|subject to change|date-sensitive/i],
  ['book', /\b(book(ed|ing)?|reserv(e|ed|ation|ations)|in advance|sells? out|tickets?)\b/i],
  ['conditions', /\b(weather|smoke|wildfire|fire|storms?|thunderstorms?|wind|winds|snow|rain|heat|chains?|closures?|closed?|close|road|parking|lots?|shuttle|traffic|seasonal|open(ing|s)?)\b/i],
  ['costs', /\b(budget|rates?|prices?|fees?|costs?|nightly|expensive|cheaper)\b|\$\d/i],
];

export function classifyAssumption(text: string): AssumptionGroupId {
  for (const [id, re] of RULES) if (re.test(text)) return id;
  return 'notes';
}

// Notes about the research rather than the trip: which places were left out
// and where sources were thin. Useful while generating, noise to a traveler.
// Both halves must match, so a traveler's note that happens to say "thin on
// shade" or "tolls were excluded" is kept.
const ABOUT_RESEARCH = /\b(research|sources?|evidence|listings?|indicators?)\b/i;
const LEFT_OUT_OR_THIN = /\b(excluded|left out|thin)\b/i;

export const isInternalNote = (text: string) => ABOUT_RESEARCH.test(text) && LEFT_OUT_OR_THIN.test(text);

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has',
  'should', 'before', 'after', 'into', 'per', 'can', 'may', 'will', 'but', 'not', 'its', 'any',
  'use', 'all', 'each', 'they', 'them', 'than', 'then', 'their', 'there', 'which', 'been',
]);

const tokens = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 2 && !STOPWORDS.has(w)),
  );

// Share of the shorter sentence's words that the longer one also has. Two
// passes restating one caveat in different words still share most of the
// nouns (place names, dates, prices), while distinct caveats share few.
function overlap(a: Set<string>, b: Set<string>): number {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size === 0) return 0;
  let shared = 0;
  for (const w of small) if (big.has(w)) shared++;
  return shared / small.size;
}

const DUPLICATE_OVERLAP = 0.6;

// What tells two notes apart when they share a template: the places, dates,
// prices and day numbers in them ("Lisbon: we moved a suggested stay…" and
// "Porto: we moved a suggested stay…"; "Day 4 could not be generated" and
// "Day 6 could not be generated").
const identifiers = (text: string): Set<string> =>
  new Set(
    [...text.matchAll(/\p{Lu}[\p{L}'’-]*|\d+/gu)]
      .map(m => m[0].toLowerCase())
      .filter(w => w !== 'day' && w !== 'days'),
  );

interface Kept { text: string; words: Set<string>; ids: Set<string> }

// The same caveat in other words shares most of its wording AND most of its
// names and numbers. A note with no names or numbers is judged on wording.
const sameCaveat = (a: Kept, b: Kept) =>
  overlap(a.words, b.words) >= DUPLICATE_OVERLAP &&
  (a.ids.size === 0 && b.ids.size === 0 ? true : overlap(a.ids, b.ids) >= DUPLICATE_OVERLAP);

/** Drop repeated assumptions, keeping the fuller wording of each. */
export function dedupeAssumptions(list: string[]): string[] {
  const kept: Kept[] = [];
  for (const raw of list) {
    const text = raw.trim();
    if (!text) continue;
    const note = { text, words: tokens(text), ids: identifiers(text) };
    const twin = kept.find(k => sameCaveat(k, note));
    if (!twin) kept.push(note);
    else if (text.length > twin.text.length) Object.assign(twin, note);
  }
  return kept.map(k => k.text);
}

function group(list: string[]): AssumptionGroup[] {
  const byId = new Map<AssumptionGroupId, string[]>();
  for (const text of list) {
    const id = classifyAssumption(text);
    byId.set(id, [...(byId.get(id) ?? []), text]);
  }
  return ORDER.filter(id => byId.has(id)).map(id => ({ id, label: LABELS[id], items: byId.get(id)! }));
}

/** Group a trip's assumptions for display; empty groups are left out. */
export function groupAssumptions(list: string[] | undefined): AssumptionGroup[] {
  if (!list || list.length === 0) return [];
  return group(dedupeAssumptions(list.filter(a => !isInternalNote(a))));
}

// ── Placing notes on the day they belong to ──────────────────────────────

// ── Sentences ────────────────────────────────────────────────────────────

// A full stop that ends an abbreviation rather than a sentence: "D.L.",
// "U.S.", "a.m.", "e.g.", a lone initial, and the usual short titles.
const ABBREVIATION = /(?:^|\s)(?:(?:\p{L}\.){2,}|\p{Lu}\.|(?:Mt|St|Dr|Mr|Mrs|Ms|Ft|Pt|Rd|Ave|Blvd|No|vs|approx)\.)$/u;

/** Split text into sentences: at a full stop, ! or ? followed by a capital,
 *  except after an abbreviation ("D.L. Bliss", "8 a.m. Then", "Mt. Tallac"). */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.trim().split(/(?<=[.!?])\s+(?=\p{Lu})/u)) {
    if (out.length && ABBREVIATION.test(out[out.length - 1])) out[out.length - 1] += ` ${piece}`;
    else out.push(piece);
  }
  return out;
}

// ── Showing a note on its stop ───────────────────────────────────────────
// When a stop carries a note, the note is the one place its practical
// caveat (book, confirm, fee, access) is said. These take the same caveat
// out of the description and the price, which the generator used to repeat.

// A sentence about arranging the visit rather than the visit itself.
const LOGISTICS = /\b(book(ed|ing)?|reserv(e|ed|ation|ations)|confirm(ed)?|verify|ticket office|in advance|advance (booking|coordination|reservation)|the research|sources?)\b/i;

/** The description without its booking or confirming sentences. The first
 *  sentence, which says what the traveler does, is always kept. */
export function withoutLogistics(description: string): string {
  const sentences = splitSentences(description);
  if (sentences.length < 2) return description;
  return [sentences[0], ...sentences.slice(1).filter(s => !LOGISTICS.test(s))].join(' ');
}

/** The price without trailing advice: "~MXN 100–150/person; confirm current
 *  fee at the gate" → "~MXN 100–150/person". Ranges ("100–150") stay whole. */
export function priceOnly(cost: string): string {
  const m = cost.match(/^(.*?)(?:;|\s[—–-]\s|\s\()(.*)$/);
  return m && m[1].trim() && /\b(confirm|verify|check|subject to)\b/i.test(m[2]) ? m[1].trim() : cost;
}

/** On the day it names, a note's "Day 3:" (or "Day 3 and Day 6:") label
 *  says nothing new. */
export function withoutDayLabel(text: string): string {
  const t = text.replace(/^Days?\s+\d+(?:\s*(?:,|and|&)\s*(?:Day\s+)?\d+)*\s*:\s*/i, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Where a stop's notes render: `activityNoteKey` / `diningNoteKey`. */
export const activityNoteKey = (d: number, p: number, a: number) => `${d}:${p}:a${a}`;
export const diningNoteKey = (d: number, p: number, i: number) => `${d}:${p}:dine${i}`;
export const periodNoteKey = (d: number, p: number) => `${d}:${p}`;

export interface OrganizedAssumptions {
  /** Trip-wide notes, grouped. */
  summary: AssumptionGroup[];
  /** Notes on one activity or meal, by activityNoteKey / diningNoteKey. */
  byStop: Map<string, string[]>;
  /** Notes on one part of a day, by periodNoteKey. */
  byPeriod: Map<string, string[]>;
  /** Notes on a whole day, by day index. */
  byDay: Map<number, string[]>;
  /** Day indexes that carry any placed note, in order. */
  placedDays: number[];
}

// Single capitalised words that name nothing in particular.
const COMMON_WORDS = new Set([
  'accommodation', 'daytime', 'dinner', 'lunch', 'breakfast', 'morning', 'afternoon', 'evening',
  'park', 'parks', 'beach', 'trail', 'lake', 'state', 'forest', 'service', 'visitor', 'center',
  'summer', 'winter', 'spring', 'autumn', 'wildfire', 'weather', 'plan', 'plans', 'note',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october',
  'november', 'december', 'there', 'these', 'those', 'while', 'their', 'where', 'every',
]);
const LEADING_FILLER = new Set(['the', 'a', 'an', 'at', 'in', 'on']);

/** Place names in a sentence: runs of capitalised words ("Christy Hill",
 *  "Taylor Creek Visitor Center"), as each run's prefixes so a shorter stop
 *  name still matches ("Taylor Creek"). */
export function namedPlaces(text: string): string[] {
  const out = new Set<string>();
  for (const sentence of splitSentences(text)) {
    // "Day 3: Kayak rentals…", "Whole trip: Wildfire…" — the sentence proper
    // starts after the label, so its first word is capitalised for grammar.
    const labelled = /^[^:.]{1,30}:\s/.test(sentence);
    sentence.split(/[,;:()—–]|\s-\s/).forEach((clause, clauseIdx) => {
      let run: string[] = [];
      let runAtSentenceStart = false;
      const flush = () => {
        while (run.length && LEADING_FILLER.has(run[0].toLowerCase())) run.shift();
        // Every sentence starts with a capital, so one capitalised word there
        // ("Kayak rentals…", "Parking fills…") says nothing about a place.
        if (run.length === 1 && !runAtSentenceStart && run[0].length >= 5 && !COMMON_WORDS.has(run[0].toLowerCase())) {
          out.add(run[0]);
        }
        for (let n = 2; n <= run.length; n++) out.add(run.slice(0, n).join(' '));
        // The first word of a sentence may be capitalised only for grammar
        // ("Reserve Sand Harbor…", "Visit Emerald Bay…"), so the run without
        // it is tried too.
        if (runAtSentenceStart) for (let n = 3; n <= run.length; n++) out.add(run.slice(1, n).join(' '));
        run = [];
      };
      clause.trim().split(/\s+/).forEach((raw, wordIdx) => {
        const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}'’-]+$/gu, '');
        if (/^\p{Lu}/u.test(word) && !/^Days?$/.test(word)) {
          if (run.length === 0) runAtSentenceStart = wordIdx === 0 && (clauseIdx === 0 || (labelled && clauseIdx === 1));
          run.push(word);
        } else flush();
      });
      flush();
    });
  }
  return [...out];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Dots are ignored on both sides, so "D.L Bliss" (as namedPlaces reads it)
// finds "D.L. Bliss State Park" and "St Helena" finds "St. Helena".
const containsWord = (hay: string, needle: string) => {
  const n = needle.replace(/\./g, '');
  return n.length > 0 &&
    new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n)}($|[^\\p{L}\\p{N}])`, 'iu').test(hay.replace(/\./g, ''));
};

// A note about the whole trip that merely mentions a day in passing
// ("…can cancel any outdoor activity; the Day 7 drive…") stays in the summary.
const TRIP_WIDE = /\b(any|every|all)\s+(outdoor\s+)?(activit|day|stop|plan|hike|trail)/i;

const PERIOD_WORDS: [RegExp, string][] = [
  [/\b(breakfast|morning)\b/i, 'morning'],
  [/\b(lunch|afternoon)\b/i, 'afternoon'],
  [/\b(dinner|evening|night)\b/i, 'evening'],
];

interface Stop { day: number; key: string; text: string; name: string }

/** Split a trip's assumptions into trip-wide groups and notes placed on the
 *  stop, part of a day, or day they are about. */
// ── Notes the Bookings tab already covers ────────────────────────────────
// Reservations belong in Bookings. The pass that writes the notes cannot see
// the checklist (they are written side by side), so it sometimes repeats an
// item: "Day 6: Reserve Sand Harbor vehicle entry…" beside the checklist's
// "Sand Harbor vehicle entry reservation (Day 6)".

// A note that tells the traveler to arrange something: the verbs, not the
// nouns, so "confirm the reservation window" or "kayak rentals are run by…"
// is not an instruction to book.
const BOOKING_ACTION = /\b(reserve|reserving|book|buy|buying|purchase|rent|renting)\b|\bget (a|an|your) (permit|ticket|pass)/i;

// Words every checklist item shares, which say nothing about which item it is.
const BOOKING_FILLER = new Set([
  'day', 'night', 'book', 'reserv', 'reservation', 'ahead', 'month', 'week', 'per', 'person',
  'trip', 'round', 'one', 'way', 'nonstop', 'entry', 'ticket', 'permit', 'pass', 'rate',
  'dinner', 'lunch', 'breakfast', 'table', 'meal', 'tour', 'visit', 'slot',
]);

// Rough stems, so "rental" meets "rent" and "flights" meets "flight".
const stem = (w: string) => w.replace(/(ations?|als?|ings?|ed|es|s)$/, '') || w;
const stems = (text: string, skip: Set<string>) =>
  new Set([...tokens(text)].map(stem).filter(w => w.length > 1 && !BOOKING_FILLER.has(w) && !skip.has(w)));

// Nearly all of the item's name: sharing a place ("Sand Harbor") is not
// enough when the item is about something else there (its timed entry, not
// its kayak rentals).
const BOOKING_COVERED = 0.75;

/** The note asks the traveler to book, reserve, buy or rent something, and
 *  most of what names one checklist item is in it. `areaWords` (the
 *  destination's and each day's town) are left out of the comparison. */
export function coveredByBooking(note: string, checklist: Pick<BookingItem, 'item'>[], areaWords: Set<string> = new Set()): boolean {
  if (!BOOKING_ACTION.test(note) || checklist.length === 0) return false;
  const noteWords = stems(note, areaWords);
  return checklist.some(({ item }) => {
    // "(Day 7 kayak morning)" says when, not what.
    const itemWords = stems((item ?? '').replace(/\([^)]*\)/g, ' '), areaWords);
    if (itemWords.size < 2) return false;
    let shared = 0;
    for (const w of itemWords) if (noteWords.has(w)) shared++;
    return shared / itemWords.size >= BOOKING_COVERED;
  });
}

export function organizeAssumptions(
  data: Pick<ItineraryData, 'summary' | 'days'> & { bookingChecklist?: Pick<BookingItem, 'item'>[] },
): OrganizedAssumptions {
  const result: OrganizedAssumptions = {
    summary: [], byStop: new Map(), byPeriod: new Map(), byDay: new Map(), placedDays: [],
  };
  const list = data.summary.assumptions;
  if (!list || list.length === 0) return result;

  const stops: Stop[] = [];
  data.days.forEach((day, d) => {
    (day.periods ?? []).forEach((period, p) => {
      period.activities.forEach((a, i) => {
        stops.push({ day: d, key: activityNoteKey(d, p, i), name: a.name, text: `${a.name} ${a.mapQuery ?? ''}` });
      });
      (period.dining ?? []).forEach((o, i) => {
        stops.push({ day: d, key: diningNoteKey(d, p, i), name: o.name, text: o.name });
      });
    });
  });
  // The destination and each day's town are mentioned everywhere; matching
  // on them would pin a note to whichever stop happens to carry the name.
  const areas = [data.summary.destination, ...data.days.map(d => d.location)].filter(Boolean).join(' | ');
  const dayIdxByNumber = new Map(data.days.map((d, i) => [d.dayNumber, i]));

  const add = (map: Map<string, string[]> | Map<number, string[]>, key: string | number, text: string) => {
    const m = map as Map<string | number, string[]>;
    m.set(key, [...(m.get(key) ?? []), text]);
  };
  const placedDays = new Set<number>();
  const rest: string[] = [];

  const areaWords = new Set([...tokens(areas)].map(stem));
  const covered = (a: string) => coveredByBooking(a, data.bookingChecklist ?? [], areaWords);

  for (const text of dedupeAssumptions(list.filter(a => !isInternalNote(a) && !covered(a)))) {
    const kind = classifyAssumption(text);
    // A note about several days ("Days 2, 3, and 4", "Day 3 and Day 6")
    // belongs to none of them alone. Counted from the text, not from the
    // stops: a locked day has none, and would otherwise lose the note.
    const dayNumbers = new Set([...text.matchAll(/\bDay\s+(\d+)\b/gi)].map(m => Number(m[1])));
    const severalDays = dayNumbers.size > 1 || /\bDays\s+\d/i.test(text);
    // Generation failures and money are about the trip as a whole.
    if (/\bregenerate\b/i.test(text) || kind === 'costs' || TRIP_WIDE.test(text) || severalDays) {
      rest.push(text);
      continue;
    }
    const dayRefs = [...dayNumbers].map(n => dayIdxByNumber.get(n)).filter((d): d is number => d !== undefined);

    const names = namedPlaces(text).filter(n => !containsWord(areas, n));
    let matches = stops.filter(s =>
      names.some(n => containsWord(s.text, n)) ||
      (s.name.trim().length >= 6 && containsWord(text, s.name.trim())),
    );
    if (dayRefs.length) matches = matches.filter(s => dayRefs.includes(s.day));

    const matchDays = new Set(matches.map(s => s.day));
    if (matchDays.size === 1) {
      add(result.byStop, matches[0].key, text);
      placedDays.add(matches[0].day);
      continue;
    }
    if (matchDays.size === 0 && dayRefs.length === 1) {
      const d = dayRefs[0];
      const word = PERIOD_WORDS.find(([re]) => re.test(text))?.[1];
      const p = word ? (data.days[d].periods ?? []).findIndex(pd => pd.label.toLowerCase() === word) : -1;
      if (p >= 0) add(result.byPeriod, periodNoteKey(d, p), text);
      else add(result.byDay, d, text);
      placedDays.add(d);
      continue;
    }
    rest.push(text);
  }

  result.summary = group(rest);
  result.placedDays = [...placedDays].sort((a, b) => a - b);
  return result;
}
