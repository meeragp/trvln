// How one day of the itinerary is laid out on the page, worked out from the
// generated data before anything renders:
//   - what each stop is (a place, a logistics step, the departure), so its
//     card shows only the details that apply to it;
//   - the facts the generator wrote into description prose (a rating, a
//     price, opening hours), pulled out so the card shows them as details;
//   - opening-hours warnings, said once per day as a banner, with a short
//     status chip on each stop they are about;
//   - which parts of the day get a section of their own.
// It reads the stored itinerary as-is, so saved trips get the same layout.

import type { ItineraryActivity, ItineraryDay } from "@/types/itinerary";
import {
  activityNoteKey, diningNoteKey, groupAssumptions, periodNoteKey, splitSentences, withoutDayLabel,
  type AssumptionGroupId, type OrganizedAssumptions,
} from "./assumptions";
import { activityKey, diningKey, mealComesFirst } from "./dayRoute";
import { hasPlanningTalk } from "./planningTalk";

// ── What a stop is ─────────────────────────────────────────────────────────

/** place: somewhere the traveler goes for its own sake. logistics: checkout,
 *  an arrival, a bag drop. departure: the flight, or the ride to it. */
export type StopRole = "place" | "logistics" | "departure";

const LOGISTICS_NAME = /\b(check[\s-]?(out|in)|bag[\s-]?drop|drop (off )?(your |the )?(bags|luggage)|luggage|left[\s-]luggage|store (your |the )?bags|airport buffer|security)\b/i;
const ARRIVAL_NAME = /\b(arriv\w*|land(s|ing)?)\b/i;
const DEPARTURE_NAME = /\b(flights?|fly(ing)?\s+(home|out|back)|depart\w*|take-?off|head(ing)? home)\b/i;
const AIRPORT = /\b(airport|a[ée]roport)\b/i;

export function stopRole(a: Pick<ItineraryActivity, "name" | "mapQuery" | "tags">): StopRole {
  const name = a.name ?? "";
  const transit = (a.tags ?? []).includes("transit");
  if (LOGISTICS_NAME.test(name)) return "logistics";
  if (ARRIVAL_NAME.test(name)) return transit ? "logistics" : "place";
  if (DEPARTURE_NAME.test(name)) return "departure";
  if (transit && (AIRPORT.test(name) || AIRPORT.test(a.mapQuery ?? ""))) return "departure";
  return "place";
}

// A price that says there is nothing to pay. On a museum "Free" is worth
// knowing; on a checkout or a flight it is noise.
const NO_CHARGE = /^\s*(free\b.*|\$?0(\.0+)?|none|n\/?a|no (cost|charge)|[-–—]|(already )?(included|covered|booked|paid)\b.*)$/i;

/** The duration and cost worth showing for a stop of this role. */
// A duration that says nothing to plan by.
const VAGUE_DURATION = /^\s*(varies|various|variable|tbd|tba|n\/?a|depends\b.*|flexible|as long as you like)\s*$/i;

export function applicableMeta(role: StopRole, duration?: string, cost?: string): { duration?: string; cost?: string } {
  const d = duration?.trim() && !VAGUE_DURATION.test(duration) ? duration.trim() : undefined;
  const c = cost?.trim() || undefined;
  if (role === "place") return { duration: d, cost: c };
  return {
    // How long a checkout "takes" is not something to plan around.
    duration: role === "logistics" ? undefined : d,
    cost: c && !NO_CHARGE.test(c) ? c : undefined,
  };
}

// ── Facts in description prose ─────────────────────────────────────────────

const RATING = /(?:\brated\s+)?(\d(?:\.\d)?)\s?(?:★|⭐️?|-?\s?stars?\b|\/\s?5\b)(?:\s+(?:on|from)\s+(?:Google(?:\s+Maps)?|Yelp|TripAdvisor))?(?:\s*(?:\(|,|from|with|across|over|on)?\s*(\d[\d,.]*\s?k?)\+?\s+(?:Google\s+)?(?:reviews?|ratings?)\)?)?/i;
const RATED_PLAIN = /\brated\s+(\d\.\d)\b(?:\s+(?:on|by)\s+(?:Google(?:\s+Maps)?|Yelp|TripAdvisor|locals|reviewers))?/i;
const RATING_WORDS = /\b(rated|rating|ratings|reviews?|reviewers|stars?)\b|★|⭐/i;

// No `i` flag: "C$12" and "US$12" are currency, "is$" is not.
const CURRENCY = String.raw`(?:US\$|C\$|CA\$|A\$|NZ\$|MX\$|[A-Z]{1,2}\$|\$|€|£|¥|₹|(?:CAD|USD|EUR|GBP|MXN|JPY|AUD|CHF)\s?)`;
const PRICE = new RegExp(
  String.raw`${CURRENCY}\s?\d[\d,.]*(?:\s?[–-]\s?${CURRENCY}?\s?\d[\d,.]*)?(?:\s?(?:\/|per\s|a\s)(?:person|pp|head|adult|ticket|plate|bagel|dozen|night))?`,
);
const PRICE_TALK = /\b(expect|costs?|runs?|budget|about|around|roughly|entry|admission|tickets?|each|apiece|per|prices?)\b/i;

const TIME = /\b\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)(?![a-z])|\b\d{1,2}:\d{2}\b|\bnoon\b|\bmidnight\b/i;
const TIME_RANGE = /\b(\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)?\s?(?:–|-|to)\s?\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?))|\b(?:opens?|from)\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?))/i;
// "close" alone is too often "close to"; only its hours sense counts.
const HOURS_WORD = /\b(open(s|ed|ing)?|closed|closing|closes?\s+(early|at|for|on|by|before)|hours|shut)\b/i;
// "The road closes in snow" is about getting there, not opening hours.
const NOT_A_VENUE = /\b(roads?|trails?|highways?|pass(es)?|lots?|parking|bridges?|lanes?|routes?|lifts?|gondolas?|borders?)\b/i;
export const HOLIDAY = /\b(holidays?|statutory|new year'?s?|christmas|boxing day|thanksgiving|easter|good friday|jan(?:uary)?\.?\s+1(?:st)?(?!\d)|1(?:st)?\s+jan(?:uary)?|dec(?:ember)?\.?\s+(?:24|25|26|31))\b/i;

/** A sentence about when a place is open. */
export function isHoursText(text: string): boolean {
  return (HOURS_WORD.test(text) && !NOT_A_VENUE.test(text) &&
    (TIME.test(text) || HOLIDAY.test(text) || MEAL_SERVICE.test(text) || /\b(daily|every day|hours|year-round|24\/7)\b/i.test(text))) ||
    MEAL_ONLY.test(text);
}

// ── Open at the hour it is planned for ─────────────────────────────────────
// A lunch pick that opens at 5 p.m. is closed for lunch, however good it is.

const MEAL_SERVICE = /\b(for|at|during|over)\s+(breakfast|brunch|lunch|dinner)\b|\b(breakfast|brunch|lunch|dinner)\s+(service|hours)\b/i;
const MEAL_ONLY = /\b(breakfast|brunch|lunch|dinner)\s+only\b|\bonly\s+(open\s+)?(for|serves?)\s+(breakfast|brunch|lunch|dinner)\b|\bno\s+(breakfast|brunch|lunch|dinner)(\s+service)?\b/i;

/** When each meal and each part of the day happens, in minutes after midnight. */
const MEAL_WINDOWS: Record<string, [number, number]> = {
  morning: [8 * 60, 10 * 60 + 30],
  afternoon: [12 * 60, 14 * 60],
  evening: [18 * 60, 21 * 60],
};
const PERIOD_WINDOWS: Record<string, [number, number]> = {
  morning: [9 * 60, 12 * 60],
  afternoon: [12 * 60, 17 * 60],
  evening: [17 * 60, 22 * 60],
};
const MEAL_OF: Record<string, RegExp> = {
  morning: /\b(breakfast|brunch)\b/i,
  afternoon: /\b(lunch|brunch)\b/i,
  evening: /\b(dinner|supper)\b/i,
};

const CLOCK = String.raw`(\d{1,2}(?::\d{2})?\s?(?:a\.?m\.?|p\.?m\.?)|\d{1,2}:\d{2}|noon|midnight)`;
const OPENS_AT = new RegExp(String.raw`\b(?:opens?|open\s+(?:only\s+)?from|doors\s+at|from)\s+(?:at\s+)?${CLOCK}`, "i");
const CLOSES_AT = new RegExp(String.raw`\b(?:closes?|closing|until|till)\s+(?:at\s+)?${CLOCK}`, "i");
const RANGE = new RegExp(String.raw`${CLOCK}\s?(?:–|-|to)\s?${CLOCK}`, "i");

/** "5 p.m." → 1020; "17:30" → 1050; "noon" → 720. */
export function clockMinutes(text: string): number | null {
  const t = text.trim().toLowerCase();
  if (t === "noon") return 12 * 60;
  if (t === "midnight") return 24 * 60;
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s?(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]?.startsWith("p") && h < 12) h += 12;
  if (m[3]?.startsWith("a") && h === 12) h = 0;
  return h > 24 || min > 59 ? null : h * 60 + min;
}

/**
 * Whether what a sentence says about a place's hours rules out the part of
 * the day it is planned for: a meal it does not serve ("dinner only", "closed
 * for lunch"), or opening after that meal or part of the day is over, or
 * closing before it starts.
 */
export function closedAtHour(text: string, periodLabel: string, kind: "activity" | "dining"): boolean {
  const part = periodLabel.toLowerCase();
  const meal = MEAL_OF[part];
  if (kind === "dining" && meal) {
    const closedFor = text.match(/\b(?:closed|shut)\s+(?:for|at|during|over)\s+(breakfast|brunch|lunch|dinner)\b|\bno\s+(breakfast|brunch|lunch|dinner)\b/i);
    if (closedFor && meal.test(closedFor[1] ?? closedFor[2])) return true;
    const only = text.match(/\b(breakfast|brunch|lunch|dinner)\s+only\b|\bonly\s+(?:open\s+)?(?:for|serves?)\s+(breakfast|brunch|lunch|dinner)\b/i);
    if (only && !meal.test(only[1] ?? only[2])) return true;
  }
  const window = (kind === "dining" ? MEAL_WINDOWS : PERIOD_WINDOWS)[part];
  if (!window) return false;
  const range = text.match(RANGE);
  let open = range ? clockMinutes(range[1]) : null;
  let close = range ? clockMinutes(range[2]) : null;
  if (open === null) { const o = text.match(OPENS_AT); open = o ? clockMinutes(o[1]) : null; }
  if (close === null) { const c = text.match(CLOSES_AT); close = c ? clockMinutes(c[1]) : null; }
  if (open !== null && close !== null && close <= open) close += 24 * 60;
  if (open !== null && open >= window[1]) return true;
  if (close !== null && close <= window[0]) return true;
  return false;
}

export interface Rating {
  value: string;
  count?: string;
}

export interface DescriptionFacts {
  /** What is left to read: the description without the facts below. */
  text: string;
  rating?: Rating;
  /** A price the description gave, for a stop with no cost of its own. */
  price?: string;
  /** The description's sentences about opening hours. */
  hours?: string;
  /** Its opening times, short: "7 a.m.–6 p.m.", "Opens 10 a.m.". */
  hoursRange?: string;
}

const tidy = (s: string) =>
  s.replace(/\s+([,.;:!?])/g, "$1").replace(/([,;:])(?=[.!?])/g, "").replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ").replace(/^[\s,;:—–-]+/, "").trim();

const endSentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

// Drop the parentheticals that pass `test`, wherever they are.
const withoutParens = (s: string, test: (inner: string) => boolean, found: string[]) =>
  s.replace(/\s*\(([^()]*)\)/g, (whole, inner: string) => (test(inner) ? (found.push(inner), "") : whole));

// "Browse the stalls, open daily from 7 a.m." → "Browse the stalls." The
// first sentence says what the traveler does, so it is trimmed, never dropped.
function withoutTrailingClause(sentence: string, test: (tail: string) => boolean, found: string[]): string {
  const body = sentence.replace(/[.!?]$/, "");
  const re = /\s[—–-]\s|;\s|,\s/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const head = body.slice(0, m.index);
    const tail = body.slice(m.index + m[0].length);
    if (head.trim().split(/\s+/).length >= 3 && test(tail)) {
      found.push(tail + (sentence.match(/[.!?]$/)?.[0] ?? ""));
      return endSentence(head);
    }
  }
  return sentence;
}

function readRating(text: string): Rating | undefined {
  const m = text.match(RATING);
  if (m) return { value: m[1], ...(m[2] ? { count: m[2].replace(/\s/g, "") } : {}) };
  const p = text.match(RATED_PLAIN);
  return p ? { value: p[1] } : undefined;
}
const hasRating = (s: string) => RATING.test(s) || RATED_PLAIN.test(s);

/**
 * Take ratings, prices and opening hours out of a description, so the card can
 * show them as details instead of sentences.
 */
export function descriptionFacts(description: string): DescriptionFacts {
  const facts: DescriptionFacts = { text: "" };
  const hours: string[] = [];
  const prices: string[] = [];
  const kept: string[] = [];

  splitSentences(description ?? "").forEach((raw, i) => {
    let s = raw;
    const first = i === 0;

    // Ratings: "(4.6★, 7,000 reviews)", "rated 4.7 stars on Google".
    if (hasRating(s)) {
      facts.rating ??= readRating(s);
      s = withoutParens(s, hasRating, []);
      if (hasRating(s)) {
        if (!first) return;
        s = s.replace(new RegExp(String.raw`(?:,?\s*(?:and|with)\s+)?(?:an?\s+)?` + RATING.source + String.raw`(?:\s+rating)?`, "i"), "")
          .replace(RATED_PLAIN, "");
      } else if (!first && RATING_WORDS.test(s) && s.split(/\s+/).length <= 6) {
        return;
      }
    }

    // Prices: "(C$12)", "Expect about C$2 a bagel."
    const priceIn = (t: string) => PRICE.test(t);
    s = withoutParens(s, priceIn, prices);
    if (!first && priceIn(s) && (PRICE_TALK.test(s) || s.split(/\s+/).length <= 8)) {
      prices.push(s);
      return;
    }

    // Opening hours: "Open daily 7 a.m.–6 p.m.", "Closed on New Year's Day."
    s = withoutParens(s, isHoursText, hours);
    if (isHoursText(s)) {
      if (!first) {
        hours.push(s);
        return;
      }
      s = withoutTrailingClause(s, isHoursText, hours);
    }

    // Talk about how the plan was made ("the bagel crawl trimmed to a single
    // stop"), from trips written before the generator was told not to.
    if (hasPlanningTalk(s)) {
      if (!first) return;
      s = withoutTrailingClause(s, hasPlanningTalk, []);
    }

    s = tidy(s);
    if (s.replace(/[.!?]/g, "").trim()) kept.push(endSentence(s.charAt(0).toUpperCase() + s.slice(1)));
  });

  facts.text = kept.join(" ");
  const price = prices.map(p => p.match(PRICE)?.[0]).find(Boolean);
  if (price) facts.price = price.trim();
  if (hours.length) {
    facts.hours = hours.map(h => tidy(h)).join(" ");
    const r = facts.hours.match(TIME_RANGE);
    if (r) facts.hoursRange = r[1] ? r[1].replace(/\s?(?:-|to)\s?/, "–") : `Opens ${r[2]}`;
  }
  return facts;
}

// ── Opening hours: one banner, a chip per stop ─────────────────────────────

export type HoursStatus = "open" | "changed" | "closed";

export interface HoursChip {
  status: HoursStatus;
  /** "Open Jan 1", "Hours may change", "Closed". */
  label: string;
  /** The sentence the status was read from. */
  detail: string;
}

const CLOSED = /\b(closed|shut|won'?t (be )?open|does(?:n'?t| not) open|not open)\b/i;
const MAYBE = /\b(may|might|could|possibly|likely|probably)\b/i;
const CHANGED = /\b(reduced|shorter|limited|early|vary|varies|varied|special|modified|holiday hours|check|confirm|verify|uncertain|unclear|call ahead)\b/i;
const OPEN = /\bopen(s)?\b/i;

/** What a sentence says about whether a place is open. */
export function hoursStatus(text: string): HoursStatus | null {
  // "Many stalls close early or stay shut" is not a place that is closed.
  if (CLOSED.test(text) && !MAYBE.test(text) && !CHANGED.test(text)) return "closed";
  if (MAYBE.test(text) || CHANGED.test(text) || CLOSED.test(text)) return "changed";
  if (OPEN.test(text)) return "open";
  return null;
}

const HOLIDAY_DATES: [RegExp, string][] = [
  [/\bnew year'?s?\s+eve\b|\bdec(?:ember)?\.?\s+31\b/i, "Dec 31"],
  [/\bnew year'?s?\b|\bjan(?:uary)?\.?\s+1(?:st)?(?!\d)|\b1(?:st)?\s+jan(?:uary)?\b/i, "Jan 1"],
  [/\bchristmas\s+eve\b|\bdec(?:ember)?\.?\s+24\b/i, "Dec 24"],
  [/\bchristmas\b|\bdec(?:ember)?\.?\s+25\b/i, "Dec 25"],
  [/\bboxing\s+day\b|\bdec(?:ember)?\.?\s+26\b/i, "Dec 26"],
];

/** The calendar date a holiday mention names ("New Year's Day" → "Jan 1"). */
export function holidayDate(text: string): string | undefined {
  return HOLIDAY_DATES.find(([re]) => re.test(text))?.[1];
}

export function chipFor(status: HoursStatus, detail: string, dateLabel?: string): HoursChip {
  const label = status === "open" ? (dateLabel ? `Open ${dateLabel}` : "Open")
    : status === "closed" ? "Closed" : "Hours may change";
  return { status, label, detail };
}

const norm = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

// How a note names a stop: its whole name, or its first two words when those
// are distinctive enough ("Jean-Talon" for "Jean-Talon Market").
function nameKeys(name: string): string[] {
  const words = norm(name).split(" ").filter(Boolean);
  const keys = [words.join(" ")];
  if (words.length > 2) keys.push(words.slice(0, 2).join(" "));
  return keys.filter(k => k.replace(/ /g, "").length >= 6);
}
const mentions = (text: string, name: string) => {
  const hay = ` ${norm(text)} `;
  return nameKeys(name).some(k => hay.includes(` ${k} `));
};

// The part of a note about one stop: "Jean-Talon is open on New Year's Day,
// but most Plateau cafés close early" says one thing about each.
function clauseAbout(text: string, name: string): string {
  const clauses = text.split(/;\s|,\s*(?:but|while|whereas|and)\s|\s(?:but|while|whereas)\s|(?<=[.!?])\s/i);
  return clauses.find(c => mentions(c, name)) ?? text;
}

export interface DayBanner {
  id: AssumptionGroupId;
  label: string;
  items: string[];
}

export interface DayStopRef {
  /** Route key (activityKey / diningKey): how the card and the map name it. */
  key: string;
  kind: "activity" | "dining";
  periodLabel: string;
  name: string;
  description: string;
}

export interface DayNotesView {
  /** At most one banner per kind of note, opening hours first. */
  banners: DayBanner[];
  /** Notes on one part of the day, by period index, hours notes removed. */
  periodNotes: Map<number, string[]>;
  /** Notes on one stop, by route key, hours notes removed. */
  stopNotes: Map<string, string[]>;
  /** An opening-hours status per stop, by route key. */
  chips: Map<string, HoursChip>;
  /** Stops not to suggest, by route key: closed that day, or at the hour
   *  they are planned for. */
  closed: Set<string>;
}

export function dayStopRefs(day: ItineraryDay, dayIdx: number): (DayStopRef & { noteKey: string })[] {
  const refs: (DayStopRef & { noteKey: string })[] = [];
  (day.periods ?? []).forEach((period, p) => {
    (period.activities ?? []).forEach((a, i) => refs.push({
      key: activityKey(dayIdx, p, i), kind: "activity", periodLabel: period.label, noteKey: activityNoteKey(dayIdx, p, i), name: a.name, description: a.description ?? "",
    }));
    (period.dining ?? []).forEach((o, i) => refs.push({
      key: diningKey(dayIdx, p, i), kind: "dining", periodLabel: period.label, noteKey: diningNoteKey(dayIdx, p, i), name: o.name, description: o.description ?? "",
    }));
  });
  return refs;
}

/**
 * Sort one day's notes for display. An opening-hours note is shown only as a
 * status chip on the stop it is about — never as a banner, in a part of the
 * day, or at a card's foot — and a stop it says is closed then is not shown.
 *
 * @param dateLabel The day's calendar date ("Jan 1"), when the trip has fixed
 *   dates. Without it, a holiday the notes name supplies the date.
 */
export function organizeDayNotes(
  day: ItineraryDay,
  dayIdx: number,
  notes: OrganizedAssumptions,
  opts: { dateLabel?: string } = {},
): DayNotesView {
  const refs = dayStopRefs(day, dayIdx);
  const hoursNotes: string[] = [];
  const otherDayNotes: string[] = [];
  const periodNotes = new Map<number, string[]>();
  const stopNotes = new Map<string, string[]>();
  // Hours text per stop, strongest source first: a note on the stop, a day
  // note naming it, its own description.
  const stopHours = new Map<string, string[]>();
  const addHours = (key: string, text: string) => stopHours.set(key, [...(stopHours.get(key) ?? []), text]);

  for (const n of notes.byDay.get(dayIdx) ?? []) (isHoursText(n) ? hoursNotes : otherDayNotes).push(withoutDayLabel(n));
  (day.periods ?? []).forEach((_, p) => {
    const kept: string[] = [];
    for (const n of notes.byPeriod.get(periodNoteKey(dayIdx, p)) ?? []) {
      if (isHoursText(n)) hoursNotes.push(withoutDayLabel(n));
      else kept.push(n);
    }
    if (kept.length) periodNotes.set(p, kept);
  });
  for (const ref of refs) {
    const kept: string[] = [];
    for (const n of notes.byStop.get(ref.noteKey) ?? []) {
      if (isHoursText(n)) addHours(ref.key, withoutDayLabel(n));
      else kept.push(n);
    }
    if (kept.length) stopNotes.set(ref.key, kept);
  }
  for (const n of hoursNotes) {
    for (const ref of refs) if (mentions(n, ref.name)) addHours(ref.key, clauseAbout(n, ref.name));
  }
  const fromDescription = new Map<string, string>();
  for (const ref of refs) {
    const h = descriptionFacts(ref.description).hours;
    if (h) fromDescription.set(ref.key, h);
  }

  const allHoursText = [...hoursNotes, ...[...stopHours.values()].flat(), ...fromDescription.values()].join(" ");
  const holiday = HOLIDAY.test(allHoursText);
  const dateLabel = opts.dateLabel ?? (holiday ? holidayDate(allHoursText) : undefined);

  const chips = new Map<string, HoursChip>();
  for (const ref of refs) {
    const said = stopHours.get(ref.key) ?? [];
    for (const text of said) {
      const status = hoursStatus(text);
      if (status) { chips.set(ref.key, chipFor(status, text, dateLabel)); break; }
    }
    if (chips.has(ref.key)) continue;
    const own = fromDescription.get(ref.key);
    const status = own ? hoursStatus(own) : null;
    // Regular opening times are a detail, not a warning; on a holiday, or
    // when the place is shut, they are the thing to know.
    if (own && status && (holiday || status !== "open")) chips.set(ref.key, chipFor(status, own, dateLabel));
  }

  // Closed that day, or at the hour it is planned for: not a suggestion.
  const closed = new Set<string>();
  for (const ref of refs) {
    if (chips.get(ref.key)?.status === "closed") closed.add(ref.key);
    const said = [...(stopHours.get(ref.key) ?? []), fromDescription.get(ref.key) ?? ""];
    if (said.some(t => t && closedAtHour(t, ref.periodLabel, ref.kind))) closed.add(ref.key);
  }

  const banners: DayBanner[] = groupAssumptions(otherDayNotes).map(g => ({ id: g.id, label: g.label, items: g.items }));
  return { banners, periodNotes, stopNotes, chips, closed };
}

// ── Which parts of the day get a section ───────────────────────────────────

export type SectionItem =
  | { kind: "activity"; periodIdx: number; itemIdx: number }
  | { kind: "dining"; periodIdx: number };

export interface DaySection {
  /** The period whose heading the section carries. */
  periodIdx: number;
  label: string;
  /** In visit order; may include items from a neighbouring period folded in. */
  items: SectionItem[];
  /** Periods whose notes show in this section. */
  notePeriods: number[];
}

/**
 * One section per part of the day that has something in it. A part holding
 * only the departure (the flight, the ride to the airport) is not a part of
 * the day worth a heading: it closes the section before it (or opens the
 * next, when it comes first). The visit order is unchanged.
 */
export function daySections(day: ItineraryDay, dayIdx = 0, skip: ReadonlySet<string> = new Set()): DaySection[] {
  const sections: DaySection[] = [];
  let carried: { items: SectionItem[]; notePeriods: number[] } | null = null;

  (day.periods ?? []).forEach((period, p) => {
    const shown = (period.activities ?? []).map((a, i) => ({ a, i })).filter(({ i }) => !skip.has(activityKey(dayIdx, p, i)));
    const acts: SectionItem[] = shown.map(({ i }) => ({ kind: "activity", periodIdx: p, itemIdx: i }));
    const meal: SectionItem[] = (period.dining ?? []).some((_, i) => !skip.has(diningKey(dayIdx, p, i)))
      ? [{ kind: "dining", periodIdx: p }] : [];
    const items = mealComesFirst(period.label) ? [...meal, ...acts] : [...acts, ...meal];
    const departureOnly = meal.length === 0 && acts.length > 0 && shown.every(({ a }) => stopRole(a) === "departure");

    if (items.length === 0 || departureOnly) {
      const prev = sections[sections.length - 1];
      if (prev) {
        prev.items.push(...items);
        prev.notePeriods.push(p);
      } else {
        carried = { items: [...(carried?.items ?? []), ...items], notePeriods: [...(carried?.notePeriods ?? []), p] };
      }
      return;
    }
    sections.push({
      periodIdx: p,
      label: period.label,
      items: [...(carried?.items ?? []), ...items],
      notePeriods: [...(carried?.notePeriods ?? []), p],
    });
    carried = null;
  });

  // A day of nothing but the departure still shows it, under its own heading.
  if (sections.length === 0 && carried) {
    const c = carried as { items: SectionItem[]; notePeriods: number[] };
    if (c.items.length) {
      const p = c.items[0].periodIdx;
      sections.push({ periodIdx: p, label: day.periods[p].label, items: c.items, notePeriods: c.notePeriods });
    }
  }
  return sections;
}
