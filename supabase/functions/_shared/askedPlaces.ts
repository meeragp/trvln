// The places a traveler asked for by name, followed from their request into
// the plan. A live trip for a first-timer at altitude lost two of the five
// places they had asked for without a word: the planner may judge that one
// should not go in, but it has to say so, and the traveler has to read why.
//
// Self-contained (no remote imports), so its tests run anywhere.

export interface AskedPlace {
  place: string;
  inTrip: boolean;
  /** For the traveler: why it is out and what it would take to include it. */
  leftOut?: string;
}

interface Day { title?: unknown; location?: unknown; area?: unknown; anchors?: unknown }

export function askedOf(raw: unknown): AskedPlace[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(entry => {
    const e = (entry ?? {}) as Record<string, unknown>;
    const place = typeof e.place === "string" ? e.place.trim() : "";
    if (!place) return [];
    const leftOut = typeof e.leftOut === "string" ? e.leftOut.trim() : "";
    return [{ place, inTrip: e.inTrip !== false, ...(leftOut ? { leftOut } : {}) }];
  }).slice(0, 12);
}

const words = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);

// Words that say what kind of place it is, not which one: "Humantay Lake" and
// "Laguna Humantay" are the same lake.
const KIND = new Set(("the a an of in at to and de la el del los las visit see day trip tour hike trek walk lake laguna lago mountain mount mt " +
  "montana beach beaches island islands isla dune dunes lodge stay village villages town old city park national temple ruins falls waterfall crater rainforest jungle boat").split(" "));

/** Whether a day of the plan does this. Any of a place's names will do:
 *  "Rainbow Mountain (Vinicunca)" is found as either. */
export function isPlanned(place: string, days: Day[]): boolean {
  const names = place.split(/[()/]|\sor\s/).map(words).filter(w => w.length > 0)
    .map(w => { const own = w.filter(x => !KIND.has(x)); return own.length ? own : w; });
  return days.some(d => {
    const text = new Set(words([d?.title, d?.location, d?.area, ...(Array.isArray(d?.anchors) ? d.anchors : [])]
      .filter(t => typeof t === "string").join(" ")));
    return names.some(name => name.every(w => text.has(w)));
  });
}

const missing = (asked: AskedPlace[], days: Day[]) => asked.filter(a => !isPlanned(a.place, days));

/** For the route pass, which can still put a place back. */
export function askedProblems(asked: AskedPlace[], days: Day[]): string[] {
  return missing(asked, days).map(a => a.inTrip
    ? `${a.place}: the traveler asked for it and no day seems to have it. If it is there under another name, leave it; otherwise put it in.`
    : `${a.place}: the traveler asked for it and it was left out${a.leftOut ? ` (${a.leftOut})` : ""}. Put it in if any preparation, or a gentler way of doing it, makes it work for them: a second free day, or a day for something they never asked for, is the one to give up.`);
}

/** Places asked for that the first plan has and the second has lost: a new
 *  route that takes one out would do it without a word, since the plan's own
 *  account of what is in the trip was written before. */
export const placesLost = (asked: AskedPlace[], before: Day[], after: Day[]): string[] =>
  asked.filter(a => isPlanned(a.place, before) && !isPlanned(a.place, after)).map(a => a.place);

/** What the traveler reads about anything they asked for that is not in the
 *  trip. Silent about a place the plan says it has: names differ, and a note
 *  that something is missing when it is not would be worse. */
export function leftOutNotes(asked: AskedPlace[], days: Day[]): string[] {
  return missing(asked, days).filter(a => !a.inTrip).slice(0, 4).map(a => {
    const why = a.leftOut ?? `not in these ${days.length} days. Including it would take more days, or giving up another stop.`;
    return isPlanned(a.place, [{ title: why }]) ? why : `${a.place}: ${why}`;
  });
}

/** Other notes without the ones that say again that a place was left out. One
 *  that names a day is about that day, and stays. */
export function withoutLeftOutRepeats(notes: string[], asked: AskedPlace[], days: Day[]): string[] {
  const out = missing(asked, days).filter(a => !a.inTrip);
  return notes.filter(n => /^days?\s+\d/i.test(n.trim()) || !out.some(a => isPlanned(a.place, [{ title: n }])));
}
