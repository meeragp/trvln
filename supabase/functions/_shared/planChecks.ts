// Checks run on the trip plan (pass 1) before anything is written from it.
// The plan prompt already asks for both properties; these catch the times the
// model slips, because the passes downstream cannot: each day writer sees only
// its own day, and the hotel pass writes exactly the bases it is given.

export interface PlanDay {
  title?: string;
  location?: string;
  area?: string;
  anchors?: string[];
  transitNote?: string;
}

export interface PlanStay {
  location?: string;
  nights?: number;
  area?: string;
  fixedStay?: string;
  [key: string]: unknown;
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "into", "near", "via",
  "walk", "visit", "explore", "tour", "stroll", "morning", "afternoon", "evening",
]);

// An anchor reads "Name, where it sits" — compare the name, not the location
// word, or two different things in the same town would look alike.
export const anchorTokens = (anchor: string) =>
  new Set(
    anchor.split(",")[0].toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
      .filter(w => w.length > 2 && !STOPWORDS.has(w)),
  );

export const sameActivity = (a: Set<string>, b: Set<string>) => {
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared) >= 0.6;
};

/** Remove an anchor that repeats one on an earlier day, keeping the first.
 *  Mutates `days`. Returns one finding per day that lost an anchor, phrased
 *  for that day's writer: it names only that day, so findingsForDays routes it
 *  nowhere else. `keep(dayIndex, anchor)` marks an anchor that must stay where
 *  it is — a multi-day event is on each of its days by design. */
export function dedupeAnchors(days: PlanDay[], keep: (dayIndex: number, anchor: string) => boolean = () => false): string[] {
  const seen: Set<string>[] = [];
  const findings: string[] = [];
  days.forEach((day, i) => {
    if (!Array.isArray(day.anchors)) return;
    const removed: string[] = [];
    day.anchors = day.anchors.filter(anchor => {
      const toks = anchorTokens(anchor);
      if (!keep(i, anchor) && seen.some(prev => sameActivity(prev, toks))) {
        removed.push(anchor);
        return false;
      }
      seen.push(toks);
      return true;
    });
    if (removed.length) {
      const list = removed.map(a => `"${a}"`).join(" and ");
      findings.push(
        `Day ${i + 1}: ${list} ${removed.length > 1 ? "are" : "is"} already on an earlier day — leave ${removed.length > 1 ? "them" : "it"} out, ` +
        `give the time to something new nearby, and retitle the day if its title names ${removed.length > 1 ? "them" : "it"}.`,
      );
    }
  });
  return findings;
}

// "Descent and lakeside rest", "Summit, descent and recovery": the way down
// from a hike, listed again as if it were a stop of its own.
const OUTING_PART = /^(the )?(summit,? (and )?)?descent\b/i;

/** Remove an activity that is only the way down from an outing earlier the
 *  same day, whose duration already covers it. Mutates and returns `days`,
 *  or an empty list when the writer returned none. */
export function dropOutingParts(days: unknown): unknown[] {
  if (!Array.isArray(days)) return [];
  for (const day of days) {
    // A bus to the trailhead is not an outing a descent could belong to.
    let outing = false;
    for (const period of Array.isArray(day?.periods) ? day.periods : []) {
      if (!Array.isArray(period?.activities)) continue;
      period.activities = period.activities.filter((a: { name?: unknown; tags?: unknown } | null) => {
        if (outing && OUTING_PART.test(String(a?.name ?? "").trim())) return false;
        if (!(Array.isArray(a?.tags) && a.tags.includes("transit"))) outing = true;
        return true;
      });
    }
  }
  return days;
}

export const placeKey = (s: unknown) =>
  String(s ?? "").split(",")[0].toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
export const samePlace = (a: string, b: string) => !!a && !!b && (a === b || a.includes(b) || b.includes(a));

const DEPARTURE = /\b(depart|departs|departure|fly home|flight home|head home|homeward)\b/i;

// The right number of nights, booked in the wrong places: a day spent in one of
// the trip's bases while that night's hotel is in another (a live trip slept in
// the rainforest the night before flying there). A day somewhere that is no
// base is a day trip and says nothing.
function nightInWrongBase(days: PlanDay[], stays: PlanStay[]): boolean {
  const bases = stays.map(s => placeKey(s?.location));
  const nights = stays.flatMap((s, i) => Array.from({ length: Math.max(0, Math.round(Number(s?.nights) || 0)) }, () => bases[i]));
  return days.slice(0, -1).some((day, i) => {
    const key = placeKey(day?.location);
    return !!nights[i] && !samePlace(nights[i], key) && bases.some(b => samePlace(b, key));
  });
}

/** Make the stays cover every night the day plan spends somewhere. The plan
 *  counts the nights itself and occasionally drops a base — a return to an
 *  earlier city, most often — leaving nights with no hotel and a budget that
 *  prices too few. Left alone when the total is already right (one night per
 *  day, or one fewer when the last day goes home) and no night is booked in
 *  the wrong one of the trip's bases; otherwise rebuilt from the
 *  days' locations, keeping each base's chosen area. Returns null when nothing
 *  changed. */
export function reconcileStayNights(days: PlanDay[], stays: PlanStay[]): PlanStay[] | null {
  const n = days.length;
  if (n === 0) return null;
  const total = stays.reduce((sum, s) => sum + (Number.isFinite(s?.nights) ? Number(s.nights) : 0), 0);
  if ((total === n || total === n - 1) && !nightInWrongBase(days, stays)) return null;

  // Consecutive days in one place form a base.
  type Run = { key: string; location: string; area?: string; days: number };
  let runs: Run[] = [];
  for (const day of days) {
    const key = placeKey(day.location);
    const last = runs[runs.length - 1];
    if (last && samePlace(last.key, key)) last.days++;
    else runs.push({ key, location: String(day.location ?? ""), area: day.area, days: 1 });
  }
  // A single day somewhere between two days in the same place is a day trip,
  // not a night away (Lisbon › Sintra › Lisbon), unless the plan books a bed
  // there (Lima › Huacachina › Lima).
  const hasBed = (key: string) => stays.some(s => Number(s?.nights) > 0 && samePlace(placeKey(s?.location), key));
  for (let i = 1; i < runs.length - 1;) {
    if (runs[i].days === 1 && !hasBed(runs[i].key) && samePlace(runs[i - 1].key, runs[i + 1].key)) {
      runs[i - 1].days += 1 + runs[i + 1].days;
      runs.splice(i, 2);
    } else i++;
  }
  const lastDay = days[n - 1];
  if (DEPARTURE.test(`${lastDay.title ?? ""} ${lastDay.transitNote ?? ""}`)) runs[runs.length - 1].days--;
  runs = runs.filter(r => r.days > 0 && r.key);
  if (runs.length === 0) return null;

  const used = new Set<number>();
  const rebuilt = runs.map(run => {
    let i = stays.findIndex((s, k) => !used.has(k) && samePlace(placeKey(s?.location), run.key));
    // A base named differently from its days ("Douro Valley" for days in
    // Pinhão): take the next stay that matches no day at all.
    if (i < 0) {
      i = stays.findIndex((s, k) => !used.has(k) && !runs.some(r => samePlace(placeKey(s?.location), r.key)));
    }
    if (i >= 0) {
      used.add(i);
      return { ...stays[i], nights: run.days };
    }
    // A return to a base already stayed in reuses its area and stay.
    const earlier = stays.find(s => samePlace(placeKey(s?.location), run.key));
    return {
      ...(earlier ?? {}),
      location: earlier?.location ?? run.location,
      nights: run.days,
      ...(earlier?.area || run.area ? { area: earlier?.area ?? run.area } : {}),
    };
  });
  return rebuilt;
}

/** The stays for a trip given night by night: consecutive nights in one place
 *  become one base, keeping its area and any fixed stay. A null night (the
 *  last day goes home) is skipped. */
export function staysFromNights(nights: (PlanStay | null)[]): PlanStay[] {
  const out: PlanStay[] = [];
  for (const night of nights) {
    if (!night) continue;
    const last = out[out.length - 1];
    if (last && samePlace(placeKey(last.location), placeKey(night.location)) && last.fixedStay === night.fixedStay) {
      last.nights = (last.nights ?? 0) + 1;
    } else out.push({ ...night, nights: 1 });
  }
  return out;
}
