// Scores the trips scripts/test-route-local.ts wrote, on what a traveler would
// notice first. Reads files only: no network, no keys, nothing generated.
//
//   npx -y deno run -A --no-lock --no-check --node-modules-dir=none \
//     scripts/score-trips.ts /tmp/trvln-trips [peru japan safari lisbon]
//
// Each check is a pass, a fail, or "look": the text does not settle it, so a
// person has to. A "look" never counts as a pass. Live fares and Google Maps
// restaurants are off in that script, so neither is scored.
import { placeKey, samePlace } from "../supabase/functions/_shared/planChecks.ts";

export type Verdict = "pass" | "FAIL" | "look";
export interface Check { name: string; verdict: Verdict; why: string }
interface Activity { name?: string; description?: string; duration?: string; tags?: string[] }
interface Day { title?: string; location?: string; area?: string; overview?: string; transitNote?: string; generationFailed?: boolean; periods?: { activities?: Activity[] }[] }
interface Base { location?: string; nights?: number; options?: { name?: string }[] }
export interface Trip {
  days?: Day[]; accommodation?: Base[];
  summary?: { destination?: string; highlights?: string[]; assumptions?: string[] };
  flights?: { options?: unknown[] };
}

// What each trip in test-route-local.ts asks for by name, with the names a
// plan may use for it instead.
export const ASKED: Record<string, Record<string, RegExp>> = {
  peru: {
    "Rainbow Mountain": /rainbow mountain|vinicunca/, "Humantay Lake": /humantay/, "Machu Picchu": /machu ?picchu/,
    "Huacachina": /huacachina/, "Amazon lodge": /amazon|rainforest|tambopata|puerto maldonado|iquitos|jungle/,
  },
  japan: {
    "Tokyo": /tokyo/, "Kyoto": /kyoto/, "Hiroshima": /hiroshima/, "Miyajima": /miyajima|itsukushima/,
    "Alps villages": /takayama|shirakawa|gokayama|magome|tsumago|kiso|kamikochi|(japan|japanese|northern) alps/,
  },
  safari: { "Serengeti": /serengeti/, "Ngorongoro": /ngorongoro/, "Zanzibar": /zanzibar|nungwi|kendwa|paje|jambiani|stone town/ },
  lisbon: { "Lisbon": /lisbo/, "Sintra": /sintra/ },
};

const plain = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const activities = (d: Day) => (d.periods ?? []).flatMap(p => p.activities ?? []);

/** A hotel each night, in the town that day ends in. */
function hotels(trip: Trip): Check {
  const name = "Hotel in the right town";
  const days = trip.days ?? [], bases = trip.accommodation ?? [];
  const nights = bases.flatMap(b => Array.from({ length: Math.max(0, Number(b.nights) || 0) }, () => b));
  if (nights.length !== days.length - 1) return { name, verdict: "FAIL", why: `${nights.length} nights booked for ${days.length} days` };
  const empty = bases.filter(b => !b.options?.length);
  if (empty.length) return { name, verdict: "FAIL", why: `no hotel offered in ${empty.map(b => b.location).join(", ")}` };
  // "Paracas to Huacachina" ends in Huacachina.
  const endsIn = (d?: Day) => placeKey(String(d?.location ?? "").split(/→|➝|>| to /).pop());
  const key = (b: Base) => placeKey(b.location);
  const wrong: string[] = [], unclear: string[] = [];
  nights.forEach((b, i) => {
    const town = endsIn(days[i]);
    if (samePlace(town, key(b))) return;
    const says = `day ${i + 1} is in ${days[i].location}, the hotel in ${b.location}`;
    if (bases.some(o => samePlace(key(o), town))) wrong.push(says);
    // Out and back from the same bed is a day trip; anything else may be a
    // night in a town with no hotel, or one town under two names.
    else if (!(nights[i + 1] === b || nights[i - 1] === b)) unclear.push(says);
  });
  if (wrong.length) return { name, verdict: "FAIL", why: wrong.join("; ") };
  return unclear.length ? { name, verdict: "look", why: unclear.join("; ") } : { name, verdict: "pass", why: `${nights.length} nights` };
}

function essentials(trip: Trip): Check {
  const name = "Flights and summary";
  const missing = [
    ...(trip.flights?.options?.length ? [] : ["no flights"]),
    ...(trip.summary?.destination && trip.summary.highlights?.length ? [] : ["no summary"]),
    ...(trip.summary?.assumptions ?? []).filter(n => /could not be (prepared|generated)/i.test(n)),
  ];
  return missing.length ? { name, verdict: "FAIL", why: missing.join("; ") } : { name, verdict: "pass", why: "both there" };
}

/** Every place asked for is on a day, or one note says why it is not. */
function requested(trip: Trip, asked: Record<string, RegExp>): Check {
  const name = "Requested places";
  const planned = plain((trip.days ?? []).flatMap(d => [d.title, d.location, ...activities(d).map(a => a.name)]).join(" | "));
  const faults: string[] = [], out: string[] = [];
  for (const [place, is] of Object.entries(asked)) {
    if (is.test(planned)) continue;
    // One about a day is about that day, not about what was left out.
    const about = (trip.summary?.assumptions ?? []).filter(n => is.test(plain(n)) && !/^days?\s+\d/i.test(n.trim()));
    out.push(place);
    if (about.length !== 1) faults.push(about.length ? `${place} explained ${about.length} times` : `${place} missing without a word`);
  }
  if (faults.length) return { name, verdict: "FAIL", why: faults.join("; ") };
  return { name, verdict: "pass", why: out.length ? `left out and explained: ${out.join(", ")}` : `all ${Object.keys(asked).length} in` };
}

const ROAD = /\b(drive|drives|driving|bus|car|van|coach|road|transfer|shuttle|taxi|minibus)\b/i;
const AIR = /\b(flight|flights|fly|flying|plane)\b/i;
const BOAT = /\b(boat|canoe|speedboat|motorboat)\b/i;
// Longer than this by road, and a hold-up can cost the flight home.
const LONG_ROAD_H = 3;

/** The longest time a text gives, in hours: "4–5 hours", "4h 30m", "90 min". */
export function hoursIn(text: string): number {
  let most = 0;
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)(?:\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?))?[\s-]*(?:hours?|hrs?|h)\b(?!\s+(?:before|ahead|early))(?:\s*(\d+)\s*(?:m|min|minutes)\b)?/gi)) {
    most = Math.max(most, Number(m[2] ?? m[1]) + Number(m[3] ?? 0) / 60);
  }
  for (const m of text.matchAll(/(\d+)[\s-]*(?:min|mins|minutes)\b/gi)) most = Math.max(most, Number(m[1]) / 60);
  return most;
}

/** A travel text in parts, one per leg. A part that names no vehicle belongs
 *  to the one before it: "Private car to Lima, 4–5 hours". */
function legsOf(text: unknown): string[] {
  const legs: string[] = [];
  for (const part of String(text ?? "").split(/[.;,]\s+|\bthen\b/).map(p => p.trim()).filter(Boolean)) {
    if (legs.length && !ROAD.test(part) && !AIR.test(part) && !BOAT.test(part)) legs[legs.length - 1] += `, ${part}`;
    else legs.push(part);
  }
  return legs;
}

/** No long road trip or lodge boat on the day of the flight home. */
function wayHome(trip: Trip): Check {
  const name = "Way home";
  const days = trip.days ?? [], last = days[days.length - 1];
  if (!last) return { name, verdict: "FAIL", why: "no days" };
  const moves = activities(last).filter(a => a.tags?.includes("transit") || ROAD.test(a.name ?? ""));
  const legs = [last.transitNote, last.overview, ...moves.flatMap(a => [a.description, `${a.name} (${a.duration ?? ""})`])].flatMap(legsOf);
  const long = legs.find(l => ROAD.test(l) && !AIR.test(l) && hoursIn(l) > LONG_ROAD_H);
  if (long) return { name, verdict: "FAIL", why: `long road trip: "${long.trim()}"` };
  const boat = legs.find(l => BOAT.test(l));
  if (boat) return { name, verdict: "FAIL", why: `boat: "${boat.trim()}"` };
  const bed = [...(trip.accommodation ?? [])].pop()?.location;
  const told = legs.some(l => (ROAD.test(l) || AIR.test(l)) && hoursIn(l) > 0);
  if (!samePlace(placeKey(bed), placeKey(last.location)) && !told) {
    return { name, verdict: "look", why: `last night in ${bed}, last day in ${last.location}, and no travel time given` };
  }
  return { name, verdict: "pass", why: `last night in ${bed}` };
}

const COMMON = new Set("the and for with from into your you day days trip before after that this are not can will have has its out any all per one two about more than when where which there here them they their over under early late take carry ask".split(" "));
const content = (n: string) => new Set(plain(n).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !COMMON.has(w)));

/** Pairs of notes that say much the same. Kept apart from the generator's own
 *  test for it, so that one cannot hide the other's mistakes. */
export function repeats(notes: string[]): [number, number][] {
  const sets = notes.map(content), out: [number, number][] = [];
  for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) {
    const small = Math.min(sets[i].size, sets[j].size);
    if (small && [...sets[i]].filter(w => sets[j].has(w)).length / small >= 0.5) out.push([i + 1, j + 1]);
  }
  return out;
}

function notes(trip: Trip): Check {
  const name = "Notes";
  const list = trip.summary?.assumptions ?? [], twice = repeats(list);
  const why = [`${list.length} notes`, ...twice.map(([a, b]) => `${a} and ${b} overlap`)].join("; ");
  if (list.length < 3 || list.length > 6) return { name, verdict: "FAIL", why };
  return { name, verdict: twice.length ? "look" : "pass", why };
}

function time(log: string): Check {
  const name = "Under 150 seconds";
  const total = Number(log.match(/^\[timing\] summary \{.*"total":(\d+)/m)?.[1]);
  if (!total) return { name, verdict: "look", why: "no total in the log" };
  return { name, verdict: total < 150_000 ? "pass" : "FAIL", why: `${(total / 1000).toFixed(1)}s` };
}

export const score = (trip: Trip, asked: Record<string, RegExp>, log: string): Check[] =>
  [hotels(trip), essentials(trip), requested(trip, asked), wayHome(trip), notes(trip), time(log)];

/** What the route pass did, from the log: not scored, but it explains a score. */
export function routePass(log: string): string {
  const lines = log.split("\n").filter(l => /^\[route\] (?!asked|problems)/.test(l)).map(l => l.slice(8));
  const ms = log.match(/^\[timing\] route \{"ms":(\d+)/m)?.[1];
  return [ms ? `answered in ${(Number(ms) / 1000).toFixed(1)}s` : "no answer logged", ...lines].join("; ");
}

if (import.meta.main) {
  const [dir, ...only] = Deno.args;
  if (!dir) {
    console.error("Usage: score-trips.ts <dir> [peru japan safari lisbon]");
    Deno.exit(2);
  }
  let bad = false;
  for (const name of only.length ? only : Object.keys(ASKED)) {
    const read = (ext: string) => Deno.readTextFile(`${dir}/${name}.${ext}`).catch(() => "");
    const [json, log] = [await read("json"), await read("log")];
    if (!json || !ASKED[name]) {
      console.log(`\n${name}: no trip in ${dir}`);
      bad = true;
      continue;
    }
    const trip: Trip = JSON.parse(json);
    const checks = score(trip, ASKED[name], log);
    console.log(`\n${name}: ${checks.filter(c => c.verdict === "pass").length}/${checks.length}`);
    (trip.days ?? []).forEach((d, i) => console.log(`  Day ${i + 1} | ${d.location} | ${d.title}${d.generationFailed ? " (NOT WRITTEN)" : ""}`));
    for (const c of checks) console.log(`  ${c.verdict.padEnd(4)}  ${c.name}: ${c.why}`);
    console.log(`  Route check: ${routePass(log)}`);
    if (checks.some(c => c.verdict === "FAIL")) bad = true;
  }
  Deno.exit(bad ? 1 : 0);
}
