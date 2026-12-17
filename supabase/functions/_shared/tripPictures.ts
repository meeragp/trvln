// What the add-trip-pictures function asks the model for, and how its answer
// is shaped before any photo is looked up. Kept apart from the function so it
// can be tested without a network.
//
// The trip chooser compares trips by what the traveler will see and what each
// moment asks of them. For a finished trip the model rewrites its highlights
// as short moments, and for each moment and each day says:
//   - effort: what it asks of the traveler, in plain facts (an early start,
//     hours on foot or in a vehicle, altitude, cold). Facts, not a verdict:
//     whether a 4:30am start is worth the geysers is the traveler's call;
//   - place: the one findable place whose photo shows it, or null;
//   - for a day spent getting somewhere, where from and to, and how.
// It also says which day, and which stop on it, each moment is, so the page
// can link a highlight to where it is planned. A highlight no day contains
// (the overview is written alongside the days, and the two can drift) is
// dropped rather than shown as part of the trip.

export type DayInput = {
  dayNumber: number;
  title: string;
  location: string;
  transitNote?: string;
  overview?: string;
  stops: string[];
  meals?: string[];
};

export type TravelMode = "flight" | "drive" | "train" | "bus" | "boat" | "walk";
export type Travel = { from: string; to: string; mode: TravelMode };

// dayNumber and stop say where the trip plans the moment: the stop is copied
// from that day's stops or meals, and null when the moment is the day as a
// whole (or the answer named no stop the day has).
export type MomentPlan = { title: string; effort: string; place: string | null; dayNumber: number | null; stop: string | null };
export type DayPlan = { dayNumber: number; effort: string; place: string | null; travel: Travel | null };

export const MAX_MOMENTS = 5;

const MODES: TravelMode[] = ["flight", "drive", "train", "bus", "boat", "walk"];

export function buildPrompt(destination: string, highlights: string[], days: DayInput[]): string {
  const dayLines = days.map(d => JSON.stringify({
    day: d.dayNumber,
    title: d.title,
    location: d.location,
    ...(d.transitNote ? { transit: d.transitNote } : {}),
    ...(d.overview ? { overview: d.overview } : {}),
    ...(d.stops.length ? { stops: d.stops } : {}),
    ...(d.meals?.length ? { meals: d.meals } : {}),
  })).join("\n");

  return `A traveler is choosing between a few trips. This is one of them: ${destination}.

Its highlights, in order:
${highlights.slice(0, MAX_MOMENTS).map((h, i) => `${i + 1}. ${h}`).join("\n")}

Its days:
${dayLines}

Return a JSON object:
{
  "moments": [ { "title": string, "effort": string, "place": string | null, "day": number | null, "stop": string | null } ],
  "days": [ { "day": number, "effort": string, "place": string | null, "travel": { "from": string, "to": string, "mode": "flight" | "drive" | "train" | "bus" | "boat" | "walk" } | null } ]
}

moments: exactly one per highlight above, in the same order.
- title: that highlight in at most 7 words. Keep its proper nouns; drop filler. Same meaning, never a new claim.
- day: the number of the day above whose plan contains it — in its title, overview, stops or meals. When several do, the day it is most about. null when no day above contains it: the highlight names a place or activity the days never visit or do. Judge by the days, not by the highlight's wording; the same place under a shorter or longer name counts.
- stop: the one entry of that day's stops or meals that it is, copied exactly as written there. null when it is the day as a whole rather than one stop, or when day is null.

days: exactly one per day above.

effort (moments and days): what it asks of the traveler, as 1 to 3 short plain facts joined by " · ". Choose from: an early start (only before 7am; give the time if the plan states one, like "4:30am pickup"), a long time on foot or in a vehicle ("6 hours walking", "full day, mostly in the car"), the highest altitude when it is above 2,500 m (rounded to the nearest 100 m, written "4,300 m"), cold or heat when it is notable ("below freezing at dawn"), a basic overnight ("basic refuge, no heating"). When nothing is demanding, say so in a few words ("Easy · short walks"). State only what the plan says or what is well established about the place; leave a fact out rather than guess. No adjectives like "epic" or "challenging", no advice, no sentences.

place (moments and days): the one real place whose photo best shows it — a natural site, viewpoint, landmark, ruin, lake, trail, hot spring, old town or square — written the way a Google Maps search finds it, with its region and country ("Laguna Miscanti, Antofagasta, Chile"). Never a tour company, hotel, restaurant, shop, airport or station. A day's place is the sight the day is about. null when there is no such place: a day spent travelling, a rest day, or a moment that happens nowhere in particular.

travel: only for a day spent mainly getting from one place to another (arriving, leaving, a long transfer); otherwise null. from and to are short place names ("New York", "San Pedro de Atacama"); on the day the trip starts or ends, from or to may be "Home". mode is how most of that distance is covered.

Plain text, no markdown, no emoji.`;
}

const text = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";

const place = (v: unknown): string | null => {
  const p = text(v, 160);
  return p && !/^(null|none|n\/a)$/i.test(p) ? p : null;
};

function travel(v: unknown): Travel | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  const from = text(t.from, 60);
  const to = text(t.to, 60);
  const mode = MODES.find(m => m === t.mode);
  return from && to && mode ? { from, to, mode } : null;
}

/** The model's answer, shaped: one moment per highlight (dropping any it left
 *  blank, and any it says no day contains) and one entry per known day. */
export function shapeAnswer(
  answer: unknown,
  highlights: string[],
  tripDays: { dayNumber: number; stops?: string[]; meals?: string[] }[],
): { moments: MomentPlan[]; days: DayPlan[] } {
  const a = answer && typeof answer === "object" ? answer as Record<string, unknown> : {};
  const rawMoments = Array.isArray(a.moments) ? a.moments : [];
  const dayNumbers = tripDays.map(d => d.dayNumber);
  const moments = highlights.slice(0, MAX_MOMENTS).flatMap((h, i) => {
    const m = rawMoments[i] && typeof rawMoments[i] === "object" ? rawMoments[i] as Record<string, unknown> : {};
    const title = text(m.title, 90) || text(h, 90);
    if (!title) return [];
    // An explicit null is the model saying no day has it: not part of the
    // trip. A missing or unknown day number is a weak answer, not that
    // verdict, so the moment stays, linked to nothing.
    if (rawMoments[i] && "day" in m && m.day === null) return [];
    const day = typeof m.day === "number" ? tripDays.find(d => d.dayNumber === m.day) : undefined;
    const stopText = day ? text(m.stop, 200) : "";
    const stop = stopText
      ? [...(day!.stops ?? []), ...(day!.meals ?? [])].find(s => s.toLowerCase() === stopText.toLowerCase()) ?? null
      : null;
    return [{ title, effort: text(m.effort, 120), place: place(m.place), dayNumber: day?.dayNumber ?? null, stop }];
  });

  const byDay = new Map<number, Record<string, unknown>>();
  for (const d of Array.isArray(a.days) ? a.days : []) {
    if (d && typeof d === "object" && typeof (d as Record<string, unknown>).day === "number") {
      byDay.set((d as Record<string, unknown>).day as number, d as Record<string, unknown>);
    }
  }
  const days = dayNumbers.flatMap(n => {
    const d = byDay.get(n);
    if (!d) return [];
    return [{ dayNumber: n, effort: text(d.effort, 120), place: place(d.place), travel: travel(d.travel) }];
  });
  return { moments, days };
}
