// Scores a finished trip on what a traveler would trip over: a night with no
// hotel in that town, a place they asked for gone without a word, a long road
// before the flight home. Reads only the itinerary, so it costs nothing to run.
//
// It does not judge whether the order of the route is a good one for this
// place and this traveler. That takes someone who knows the place.
import { isPlanned } from "../supabase/functions/_shared/askedPlaces.ts";
import { placeKey, samePlace } from "../supabase/functions/_shared/planChecks.ts";

export type Status = "pass" | "look" | "fail";
export interface Check { name: string; status: Status; detail: string }
export interface CheckOptions {
  /** Places the traveler asked for; "Amazon / Tambopata" is one place by two names. */
  asked?: string[];
  seconds?: number;
  noFlight?: boolean;
}

interface Day {
  dayNumber?: number; title?: string; location?: string; transitNote?: string; generationFailed?: boolean;
  periods?: { activities?: { name?: string }[] }[];
}
export interface Trip {
  days?: Day[];
  accommodation?: { location?: string; nights?: number }[];
  flights?: { options?: unknown[] };
  summary?: { vibeSummary?: string; highlights?: unknown[]; assumptions?: string[] };
  budget?: { items?: unknown[] };
}

export const TIME_LIMIT_S = 150;
const TIGHT_S = 130;
const NOTES_GOAL = 6;
const NOTES_MAX = 8;
const LONG_ROAD_H = 3;

const activities = (d: Day) => (d.periods ?? []).flatMap(p => p.activities ?? []).map(a => a.name ?? "");

function days(trip: Trip): Check {
  const list = trip.days ?? [];
  const failed = list.filter(d => d.generationFailed).map(d => d.dayNumber);
  if (!list.length) return { name: "days", status: "fail", detail: "no days" };
  return failed.length ? { name: "days", status: "fail", detail: `not written: ${failed.join(", ")}` } : { name: "days", status: "pass", detail: `${list.length} planned` };
}

function hotels(trip: Trip): Check {
  const name = "hotels";
  const list = trip.days ?? [];
  const nights = (trip.accommodation ?? []).flatMap(a => Array.from({ length: Math.max(0, Math.round(Number(a.nights) || 0)) }, () => a.location ?? ""));
  const bases = (trip.accommodation ?? []).map(a => placeKey(a.location));
  const wrong: string[] = [], unsure: string[] = [];
  list.slice(0, -1).forEach((d, i) => {
    const at = placeKey(d.location), hotel = nights[i];
    if (!hotel) wrong.push(`night ${i + 1} (${d.location}) has no hotel`);
    else if (!samePlace(at, placeKey(hotel))) {
      // A day in one of the trip's own bases should sleep there. Between two
      // nights in the same hotel it may be a day trip; otherwise it is odd.
      if (bases.some(b => samePlace(b, at))) wrong.push(`night ${i + 1} is in ${hotel}, but the day is in ${d.location}`);
      else unsure.push(`day ${i + 1} is in ${d.location}, hotel in ${hotel}: fine only as a day trip`);
    }
  });
  if (nights.length > list.length) wrong.push(`${nights.length} nights booked for ${list.length} days`);
  if (wrong.length) return { name, status: "fail", detail: wrong.join("; ") };
  return unsure.length ? { name, status: "look", detail: unsure.join("; ") } : { name, status: "pass", detail: `${list.length - 1} nights, each in that day's town` };
}

function details(trip: Trip, noFlight: boolean): Check {
  const gone = [
    ...(noFlight || trip.flights?.options?.length ? [] : ["flights"]),
    ...(trip.summary?.vibeSummary && trip.summary.highlights?.length ? [] : ["summary"]),
    ...(trip.budget?.items?.length ? [] : ["budget"]),
  ];
  return gone.length ? { name: "details", status: "fail", detail: `missing: ${gone.join(", ")}` } : { name: "details", status: "pass", detail: "flights, summary and budget present" };
}

function askedFor(trip: Trip, asked: string[]): Check {
  const name = "asked for";
  const plan = (trip.days ?? []).map(d => ({ title: d.title, location: d.location, anchors: activities(d) }));
  const notes = trip.summary?.assumptions ?? [];
  const silent: string[] = [], out: string[] = [];
  for (const place of asked) {
    if (isPlanned(place, plan)) continue;
    const label = place.split("/")[0].trim();
    const said = notes.filter(n => isPlanned(place, [{ title: n }])).length;
    if (said === 0) silent.push(label);
    else out.push(`${label} (${said === 1 ? "explained once" : `in ${said} notes`})`);
  }
  if (silent.length) return { name, status: "fail", detail: `gone without a word: ${silent.join(", ")}${out.length ? `; left out: ${out.join(", ")}` : ""}` };
  return out.length ? { name, status: "look", detail: `left out: ${out.join(", ")}` } : { name, status: "pass", detail: `all ${asked.length} in the trip` };
}

const ROAD = /\b(bus|coach|road|drive|driving|car|van|transfer|taxi)\b/i;

const LEG = /\b(bus|coach|road|drive|driving|car|van|transfer|taxi|fly|flight|train|boat|walk|hike|tour|run|layover)\b/gi;

/** The longest road leg a note gives in hours; "4-5 hours" counts as 5. Each
 *  duration belongs to the word right after it ("an 8 hour flight"), else to
 *  the last way of travelling named before it ("Coach to Ica (4-5 hours)"). */
export function longestRoadHours(text: string): number {
  let most = 0;
  for (const sentence of text.split(/\.\s/)) {
    for (const m of sentence.matchAll(/(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*-?\s*(?:hours?|hrs?|h)\b/gi)) {
      const after = sentence.slice(m.index + m[0].length);
      if (/^\s*(before|early|ahead)\b/i.test(after)) continue;
      const next = after.match(/^\s+(?:by\s+)?(\w+)/)?.[1] ?? "";
      const leg = next.match(LEG)?.[0] ?? sentence.slice(0, m.index).match(LEG)?.at(-1) ?? "";
      if (ROAD.test(leg)) most = Math.max(most, Number(m[2] ?? m[1]));
    }
  }
  return most;
}

function lastDay(trip: Trip): Check {
  const name = "last day";
  const list = trip.days ?? [];
  const last = list[list.length - 1];
  if (!last || list.length < 2) return { name, status: "pass", detail: "nothing to check" };
  const text = `${last.title ?? ""}. ${last.transitNote ?? ""}`;
  if (/\bnext (morning|day)\b/i.test(text)) return { name, status: "fail", detail: "speaks of a day after the trip ends" };
  const hours = longestRoadHours(text);
  if (hours >= LONG_ROAD_H) return { name, status: "fail", detail: `up to ${hours} hours by road before the flight home` };
  if (/\bboat\b/i.test(text)) return { name, status: "fail", detail: "a boat before the flight home" };
  const slept = list[list.length - 2].location ?? "";
  const moved = !samePlace(placeKey(slept), placeKey(last.location));
  if (moved && /\b(night|evening) before\b/i.test(text)) {
    return { name, status: "fail", detail: `says the traveler is already in ${last.location}, but the last night is in ${slept}` };
  }
  // The note may leave the hours out; the days there and back give them.
  if (moved && ROAD.test(text) && !/\bfly\b(?! home)/i.test(text)) {
    const there = Math.max(0, ...list.filter(d => samePlace(placeKey(d.location), placeKey(slept))).map(d => longestRoadHours(d.transitNote ?? "")));
    if (there >= LONG_ROAD_H) return { name, status: "fail", detail: `by road from ${slept} before the flight home; another day puts that at up to ${there} hours` };
  }
  if (/\bfly\b[^.]*\bto\b[^.]*\b(then|fly home|flight home|connect)/i.test(text) || moved) {
    return { name, status: "look", detail: `wakes in ${slept}, leaves from ${last.location}: ${last.transitNote || last.title}` };
  }
  return { name, status: "pass", detail: `wakes in ${slept}, where the trip ends` };
}

const COMMON = new Set("the a an and or of to in on at for is are be it its with from by as so if you your not no but than that this which day days about each both one two before after check confirm".split(" "));
const noteWords = (n: string) => new Set(n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter(w => w.length > 2 && !COMMON.has(w)));

function notes(trip: Trip): Check {
  const list = trip.summary?.assumptions ?? [];
  const repeats: string[] = [];
  const sets = list.map(noteWords);
  for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) {
    const shared = [...sets[i]].filter(w => sets[j].has(w)).length;
    if (shared >= 5 && shared / Math.min(sets[i].size, sets[j].size) >= 0.4) repeats.push(`${i + 1} and ${j + 1}`);
  }
  const status = list.length > NOTES_MAX ? "fail" : list.length > NOTES_GOAL || repeats.length ? "look" : "pass";
  return { name: "notes", status, detail: `${list.length} (goal: ${NOTES_GOAL} or fewer)${repeats.length ? `; much the same: ${repeats.join(", ")}` : ""}` };
}

export function checkTrip(trip: Trip, opts: CheckOptions = {}): Check[] {
  const { asked = [], seconds, noFlight = false } = opts;
  return [
    days(trip), hotels(trip), details(trip, noFlight),
    ...(asked.length ? [askedFor(trip, asked)] : []),
    ...(noFlight ? [] : [lastDay(trip)]),
    notes(trip),
    ...(seconds === undefined ? [] : [{
      name: "time", status: (seconds >= TIME_LIMIT_S ? "fail" : seconds >= TIGHT_S ? "look" : "pass") as Status, detail: `${Math.round(seconds)}s of ${TIME_LIMIT_S}s`,
    }]),
  ];
}

export function report(label: string, checks: Check[]): string {
  const count = (s: Status) => checks.filter(c => c.status === s).length;
  const mark = { pass: "ok  ", look: "LOOK", fail: "FAIL" };
  return [`${label}: ${count("pass")} of ${checks.length} ok, ${count("look")} to look at, ${count("fail")} failed`,
    ...checks.map(c => `  ${mark[c.status]}  ${c.name.padEnd(9)}  ${c.detail}`)].join("\n");
}
