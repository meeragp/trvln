import {
  applyPlanPatch, buildPlanSync, planChanges, reconcilePictures, reconcilePlan, withCurrency,
  type PlanChange, type PlanPatch, type PlanSyncRequest,
} from "../../supabase/functions/_shared/planSync.ts";
import { activityNoteKey, diningNoteKey, organizeAssumptions } from "@/lib/assumptions";
import { distanceKm } from "@/lib/dayRoute";
import { isMapUrl, webUrl } from "@/lib/trailLink";
import type { DiningOption, GeoPoint, ItineraryActivity, ItineraryData } from "@/types/itinerary";

// A swapped stop becomes part of the trip itself, not of the card it was
// swapped on: every tab, the options compared, the saved trip and anything
// shared or edited afterwards read the same plan. The rules for what follows a
// stop are the server's too (supabase/functions/_shared/planSync.ts).

export { applyPlanPatch, buildPlanSync, planChanges, reconcilePictures };
export type { PlanChange, PlanPatch, PlanSyncRequest };

/** Which stop, and what it was called when the swap was asked for. */
export interface StopSpot {
  dayIdx: number;
  periodIdx: number;
  kind: "activity" | "dining";
  itemIdx: number;
  name: string;
}

export interface StopReplacement {
  name: string;
  description: string;
  price?: string;
  duration?: string;
  url?: string;
  coords?: GeoPoint;
}

type Stop = ItineraryActivity | DiningOption;
const listAt = (data: ItineraryData, d: number, p: number, kind: StopSpot["kind"]): Stop[] => {
  const period = data.days[d]?.periods?.[p];
  return (kind === "activity" ? period?.activities : period?.dining) ?? [];
};

/** The stop where it was, or wherever an edit has since put it. */
function findStop(data: ItineraryData, spot: StopSpot): StopSpot | null {
  if (listAt(data, spot.dayIdx, spot.periodIdx, spot.kind)[spot.itemIdx]?.name === spot.name) return spot;
  for (let d = 0; d < data.days.length; d++) {
    for (let p = 0; p < (data.days[d].periods ?? []).length; p++) {
      const itemIdx = listAt(data, d, p, spot.kind).findIndex(s => s.name === spot.name);
      if (itemIdx >= 0) return { ...spot, dayIdx: d, periodIdx: p, itemIdx };
    }
  }
  return null;
}

/** Notes shown on this stop. One of several wordings of a caveat is shown, so
 *  look again until none is left to take its place. */
function notesOn(data: ItineraryData, at: StopSpot): string[] {
  const key = (at.kind === "activity" ? activityNoteKey : diningNoteKey)(at.dayIdx, at.periodIdx, at.itemIdx);
  const out: string[] = [];
  let left = data.summary.assumptions ?? [];
  for (;;) {
    const found = organizeAssumptions({ ...data, summary: { ...data.summary, assumptions: left } }).byStop.get(key);
    if (!found?.length) return out;
    out.push(...found);
    left = left.filter(a => !found.includes(a.trim()));
  }
}

// A lookup by name can land on the same name in another city.
const FAR_KM = 150;
function plausible(coords: GeoPoint | undefined, data: ItineraryData, dayIdx: number): GeoPoint | undefined {
  if (!coords || !Number.isFinite(coords.lat) || !Number.isFinite(coords.lng)) return undefined;
  const others = (data.days[dayIdx].periods ?? [])
    .flatMap(p => [...(p.activities ?? []), ...(p.dining ?? [])]).flatMap(s => (s.coords ? [s.coords] : []));
  return others.length && others.every(o => distanceKm(o, coords) > FAR_KM) ? undefined : coords;
}

/**
 * The trip with one stop replaced, and everything that spoke of the old stop
 * brought into line. Returns `data` itself when the stop is no longer there.
 */
export function swapStop(data: ItineraryData, spot: StopSpot, to: StopReplacement, headCount: number | null): ItineraryData {
  const at = findStop(data, spot);
  if (!at) return data;
  const old = listAt(data, at.dayIdx, at.periodIdx, at.kind)[at.itemIdx];
  const coords = plausible(to.coords, data, at.dayIdx);
  const price = to.price && withCurrency(to.price, ("cost" in old ? old.cost : "priceRange" in old ? old.priceRange : "") ?? "", data);
  // Built from nothing: the old stop's id, tags, links and pin are not the new one's.
  const own = webUrl(to.url);
  const stop: Stop = at.kind === "activity"
    ? {
      name: to.name, description: to.description,
      ...(price ? { cost: price } : {}),
      ...(to.duration ? { duration: to.duration } : {}),
      ...(own && !isMapUrl(own) ? { bookingUrl: own } : {}),
      ...(coords ? { coords } : {}),
    }
    : {
      name: to.name, description: to.description,
      ...(price ? { priceRange: price } : {}),
      ...(own ? { url: own } : {}),
      ...((old as DiningOption).isPrimary !== undefined ? { isPrimary: (old as DiningOption).isPrimary } : {}),
      ...(coords ? { coords } : {}),
    };
  const field = at.kind === "activity" ? "activities" : "dining";
  const next: ItineraryData = {
    ...data,
    days: data.days.map((day, d) => (d !== at.dayIdx ? day : {
      ...day,
      periods: day.periods.map((period, p) => (p !== at.periodIdx ? period : {
        ...period, [field]: (period[field] as Stop[]).map((s, i) => (i === at.itemIdx ? stop : s)),
      })),
    })),
  };
  return reconcilePlan(data, next, { headCount, notes: notesOn(data, at) });
}

/** Ask for corrections to the text around changed stops. Null on any failure. */
export async function fetchPlanPatch(request: PlanSyncRequest, headers: Record<string, string>): Promise<PlanPatch | null> {
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/sync-itinerary`, {
      method: "POST", headers, body: JSON.stringify(request),
    });
    if (!response.ok) return null;
    const { patch } = await response.json();
    // The server already checked it; only its shape matters here.
    return patch && Array.isArray(patch.days) && Array.isArray(patch.removeNotes) && Array.isArray(patch.removeBookings) ? patch : null;
  } catch {
    return null;
  }
}
