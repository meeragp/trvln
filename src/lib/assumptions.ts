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

import type { ItineraryData } from "@/types/itinerary";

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
const INTERNAL = /\b(been|were|was) excluded\b|\bthin on\b|\bresearch (is|was) thin\b|\bin the research\b|\bitinerary uses only\b/i;

export const isInternalNote = (text: string) => INTERNAL.test(text);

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

/** Drop repeated assumptions, keeping the fuller wording of each. */
export function dedupeAssumptions(list: string[]): string[] {
  const kept: { text: string; words: Set<string> }[] = [];
  for (const raw of list) {
    const text = raw.trim();
    if (!text) continue;
    const words = tokens(text);
    const twin = kept.find(k => overlap(k.words, words) >= DUPLICATE_OVERLAP);
    if (!twin) {
      kept.push({ text, words });
    } else if (text.length > twin.text.length) {
      twin.text = text;
      twin.words = words;
    }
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

/** Where a stop's notes render: `activityNoteKey` / `diningNoteKey`. */
export const activityNoteKey = (d: number, p: number, a: number) => `${d}:${p}:a${a}`;
export const diningNoteKey = (d: number, p: number) => `${d}:${p}:dining`;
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
  for (const clause of text.split(/[,;:()—–!?]|\.\s|\s-\s/)) {
    let run: string[] = [];
    const flush = () => {
      while (run.length && LEADING_FILLER.has(run[0].toLowerCase())) run.shift();
      if (run.length === 1 && run[0].length >= 5 && !COMMON_WORDS.has(run[0].toLowerCase())) out.add(run[0]);
      for (let n = 2; n <= run.length; n++) out.add(run.slice(0, n).join(' '));
      run = [];
    };
    for (const raw of clause.trim().split(/\s+/)) {
      const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}'’-]+$/gu, '');
      if (/^\p{Lu}/u.test(word) && !/^Days?$/.test(word)) run.push(word);
      else flush();
    }
    flush();
  }
  return [...out];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const containsWord = (hay: string, needle: string) =>
  new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(needle)}($|[^\\p{L}\\p{N}])`, 'iu').test(hay);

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
export function organizeAssumptions(data: Pick<ItineraryData, 'summary' | 'days'>): OrganizedAssumptions {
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
      (period.dining ?? []).forEach(o => {
        stops.push({ day: d, key: diningNoteKey(d, p), name: o.name, text: o.name });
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

  for (const text of dedupeAssumptions(list.filter(a => !isInternalNote(a)))) {
    const kind = classifyAssumption(text);
    // Generation failures and money are about the trip as a whole.
    if (/\bregenerate\b/i.test(text) || kind === 'costs' || TRIP_WIDE.test(text)) {
      rest.push(text);
      continue;
    }
    const dayRefs = [...new Set([...text.matchAll(/\bDay\s+(\d+)\b/gi)].map(m => dayIdxByNumber.get(Number(m[1]))))]
      .filter((d): d is number => d !== undefined);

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
