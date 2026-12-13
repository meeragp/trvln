// Checks on a proposed revision before the organizer sees it: is a new or
// moved stop open at that time of day, and is it a sane trip from the stops
// around it? Flags are advice for the organizer, not blockers. Anything that
// can't be checked says so rather than passing silently.
//
// Place facts come from an injected lookup (Google Places in the trip-feedback
// function), so this is pure and tested with a fake.

import { distanceKm } from "./geocode.ts";
import { applyChanges, type RevisionChange } from "./revision.ts";
import { listStops } from "./stopIds.ts";

/** Google Places `regularOpeningHours.periods`: day 0 is Sunday. */
export interface OpeningPeriod {
  open: { day: number; hour: number; minute?: number };
  close?: { day: number; hour: number; minute?: number };
}

export interface PlaceFacts {
  location: { lat: number; lng: number } | null;
  placeId?: string;
  /** null when Google has no hours for the place. */
  hours: OpeningPeriod[] | null;
}

export type LookupPlace = (query: string) => Promise<PlaceFacts | null>;

const WEEK = 7 * 24 * 60;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** When each part of the day is spent, in minutes after midnight. */
export const PERIOD_WINDOWS: Record<string, [number, number]> = {
  morning: [9 * 60, 12 * 60],
  afternoon: [12 * 60, 17 * 60],
  evening: [17 * 60, 22 * 60],
};

/** True when the place is open for any part of [start, end) on `weekday`. */
export function openDuring(hours: OpeningPeriod[], weekday: number, [start, end]: [number, number]): boolean {
  // Open around the clock: one period, no close.
  if (hours.some(p => !p.close)) return true;
  const ws = weekday * 24 * 60 + start;
  const we = weekday * 24 * 60 + end;
  return hours.some(p => {
    const o = p.open.day * 24 * 60 + p.open.hour * 60 + (p.open.minute ?? 0);
    let c = p.close!.day * 24 * 60 + p.close!.hour * 60 + (p.close!.minute ?? 0);
    if (c <= o) c += WEEK;
    // Compare against the window this week and, for periods that wrap past
    // Saturday night, last week's.
    return [0, WEEK].some(shift => o - shift < we && c - shift > ws);
  });
}

/** The weekday (0 = Sunday) of day `dayNumber`, given the trip's first date. */
export function weekdayOf(startDate: string | null | undefined, dayNumber: number): number | null {
  // Saved as a date ("2027-03-03") or a local-midnight timestamp ("2027-03-03T05:00:00.000Z").
  if (!startDate || !/^\d{4}-\d{2}-\d{2}/.test(startDate)) return null;
  const d = new Date(`${startDate.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + dayNumber - 1);
  return d.getUTCDay();
}

/** Rough door-to-door time for a straight-line distance on local roads. */
export const travelMinutes = (km: number) => Math.round((km * 1.3) / 35 * 60 / 5) * 5;
export const TRAVEL_FLAG_MINUTES = 45;

const duration = (min: number) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} hr${m ? ` ${m} min` : ""}` : `${m} min`;
};

/**
 * Adds flags to each change in place, and coordinates to new stops Google
 * could place. Never throws: a failed lookup becomes an "unverified" flag.
 */
export async function checkRevision(
  itinerary: unknown,
  changes: RevisionChange[],
  opts: { lookupPlace?: LookupPlace; startDate?: string | null; destination?: string; deadline?: number },
): Promise<void> {
  const checked = changes.filter(c => c.type !== "cut" && c.to);
  if (!checked.length) return;
  const before = new Map(listStops(itinerary).map(s => [s.id, s.stop]));

  // What Google knows about each place being put somewhere new.
  const facts = new Map<string, PlaceFacts | null>();
  const deadline = opts.deadline ?? Date.now() + 15_000;
  await Promise.all(checked.map(async c => {
    const old = before.get(c.stopId ?? "");
    const name = c.newStop?.name ?? c.stopName ?? "";
    const query = c.newStop?.mapQuery ?? (typeof old?.mapQuery === "string" ? old.mapQuery : null)
      ?? `${name}${opts.destination ? `, ${opts.destination}` : ""}`;
    if (!opts.lookupPlace || Date.now() > deadline - 500) {
      facts.set(c.id, null);
      return;
    }
    try {
      facts.set(c.id, await Promise.race([
        opts.lookupPlace(query),
        new Promise<null>(r => setTimeout(() => r(null), Math.max(500, deadline - Date.now()))),
      ]));
    } catch {
      facts.set(c.id, null);
    }
  }));

  for (const c of checked) {
    const f = facts.get(c.id) ?? null;
    if (c.newStop && f?.location) c.newStop.coords = { ...f.location, ...(f.placeId ? { placeId: f.placeId } : {}) };
  }

  // Neighbours are read off the plan with every change applied: the organizer
  // sees each change in the plan it was proposed for.
  const after = applyChanges(itinerary, changes).itinerary;
  const sequence = new Map<number, { id: string; name: string; coords: { lat: number; lng: number } | null }[]>();
  for (const s of listStops(after)) {
    if (s.kind === "dining" && s.stop.isPrimary === false) continue;
    const coords = s.stop.coords && typeof s.stop.coords === "object" ? s.stop.coords as { lat: number; lng: number } : null;
    const list = sequence.get(s.dayNumber) ?? [];
    list.push({ id: s.id, name: s.name, coords });
    sequence.set(s.dayNumber, list);
  }

  for (const c of checked) {
    const f = facts.get(c.id) ?? null;
    if (!f) {
      c.flags.push({ kind: "unverified", text: "Couldn't find it on Google Maps to check hours or travel time." });
      continue;
    }
    // Hours.
    const window = PERIOD_WINDOWS[c.to!.period.toLowerCase()];
    if (window) {
      if (!f.hours?.length) {
        c.flags.push({ kind: "unverified", text: "Google has no opening hours for it. Worth checking." });
      } else {
        const weekday = weekdayOf(opts.startDate, c.to!.day);
        const part = c.to!.period.toLowerCase();
        if (weekday !== null) {
          if (!openDuring(f.hours, weekday, window)) {
            c.flags.push({ kind: "hours", text: `Closed on ${DAY_NAMES[weekday]} ${part}s, per Google.` });
          }
        } else {
          const closed = DAY_NAMES.map((_, d) => d).filter(d => !openDuring(f.hours!, d, window));
          if (closed.length === 7) c.flags.push({ kind: "hours", text: `Not open in the ${part}, per Google.` });
          else if (closed.length) c.flags.push({ kind: "hours", text: `Closed ${part}s on ${closed.map(d => DAY_NAMES[d].slice(0, 3)).join(", ")}. Check the day.` });
        }
      }
    }
    // Travel to and from the stops around it.
    const day = sequence.get(c.to!.day) ?? [];
    const id = c.newStop?.id ?? c.stopId;
    const at = day.findIndex(s => s.id === id);
    const here = f.location ?? day[at]?.coords ?? null;
    if (at < 0 || !here) continue;
    const near = [
      { s: day[at - 1], where: "the stop before" },
      { s: day[at + 1], where: "the stop after" },
    ].filter(n => n.s?.coords);
    for (const n of near) {
      const min = travelMinutes(distanceKm(here, n.s!.coords!));
      if (min >= TRAVEL_FLAG_MINUTES) {
        c.flags.push({ kind: "travel", text: `About ${duration(min)} from ${n.s!.name}, ${n.where}.` });
      }
    }
  }
}
