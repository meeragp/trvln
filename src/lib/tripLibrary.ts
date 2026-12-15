// The trips page: every trip the user has generated, sorted into what they
// kept (saved or shared) and the rest (history), with who each shared trip
// went to and how many of them have weighed in.
import { coverKey } from "@/lib/tripPictures";
import type { PlacePhoto } from "@/types/itinerary";

export type ShareStatus = "live" | "off" | null;

export interface TripPerson {
  name: string;
  weighedIn: boolean;
}

export interface TripTheme {
  name: string;
  emoji: string;
  tagline?: string;
}

export interface TripSummary {
  id: string;
  title: string;
  /** The title in two parts: "Oaxaca, Mexico" and "Dec 2026 – Jan 2027". */
  place: string;
  when: string;
  /** The photo that stands for the trip, when one has been found. */
  photo: PlacePhoto | null;
  createdAt: string;
  /** When the user last opened it from Your trips; null if they never have. */
  openedAt: string | null;
  /** Bookmarked by the user. Unsaved trips were recorded as they were made. */
  saved: boolean;
  shareToken: string | null;
  themes: TripTheme[];
  shareStatus: ShareStatus;
  people: TripPerson[];
  lastReplyAt: string | null;
}

export type TripTab = "saved" | "shared" | "all";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const isPhoto = (v: unknown): v is PlacePhoto =>
  isObject(v) && typeof v.name === "string" && !!v.name && typeof v.placeId === "string" &&
  (v.attributions === undefined || Array.isArray(v.attributions));

const asPhoto = (v: unknown): PlacePhoto | null =>
  isPhoto(v) ? { ...v, attributions: Array.isArray(v.attributions) ? v.attributions : [] } : null;

/**
 * The trip's photo: its first option's, in the order the trip chooser shows
 * them. An option's own cover counts only if it was found for that option's
 * name and tagline (ids repeat across trips); else its first highlight's.
 */
export function tripPhoto(themes: unknown[]): PlacePhoto | null {
  for (const t of themes) {
    if (!isObject(t)) continue;
    const cover = isObject(t.cover) ? t.cover : null;
    if (cover && cover.for === coverKey({ name: str(t.name), tagline: str(t.tagline) || undefined })) {
      const photo = asPhoto(cover.photo);
      if (photo) return photo;
    }
    const photo = asPhoto(t.photo);
    if (photo) return photo;
  }
  return null;
}

/** "Oaxaca, Mexico · Dec 2026 – Jan 2027" → place and when. A title without dates is all place. */
export function splitTitle(title: string): { place: string; when: string } {
  const at = title.lastIndexOf(" · ");
  if (at <= 0) return { place: title, when: "" };
  return { place: title.slice(0, at), when: title.slice(at + 3) };
}

/** A row from list_my_trips, checked field by field: jsonb comes back untyped. */
export function normalizeTripRow(row: unknown): TripSummary | null {
  if (!isObject(row) || typeof row.id !== "string") return null;
  const status = row.share_status === "live" || row.share_status === "off" ? row.share_status : null;
  const title = str(row.title) || "Untitled trip";
  return {
    id: row.id,
    title,
    ...splitTitle(title),
    photo: tripPhoto(asArray(row.themes)),
    createdAt: str(row.created_at),
    openedAt: typeof row.opened_at === "string" ? row.opened_at : null,
    saved: row.saved !== false,
    shareToken: typeof row.share_token === "string" ? row.share_token : null,
    themes: asArray(row.themes)
      .filter(isObject)
      .map(t => ({ name: str(t.name), emoji: str(t.emoji), ...(str(t.tagline) ? { tagline: str(t.tagline) } : {}) }))
      .filter(t => t.name),
    shareStatus: status,
    people: asArray(row.people)
      .filter(isObject)
      .map(p => ({ name: str(p.name).trim(), weighedIn: p.weighedIn === true }))
      .filter(p => p.name),
    lastReplyAt: typeof row.last_reply_at === "string" ? row.last_reply_at : null,
  };
}

/** A trip the user meant to keep: bookmarked, or sent to friends. */
export const isKept = (t: TripSummary) => t.saved || t.shareStatus !== null;

export interface TripSections {
  /** Cards at the top of the tab. */
  main: TripSummary[];
  /** The quieter list under it (All only): trips made but never kept. */
  history: TripSummary[];
}

export function sectionsFor(trips: TripSummary[], tab: TripTab): TripSections {
  if (tab === "saved") return { main: trips.filter(t => t.saved), history: [] };
  if (tab === "shared") return { main: trips.filter(t => t.shareStatus !== null), history: [] };
  return { main: trips.filter(isKept), history: trips.filter(t => !isKept(t)) };
}

export function tabCounts(trips: TripSummary[]): Record<TripTab, number> {
  return {
    saved: trips.filter(t => t.saved).length,
    shared: trips.filter(t => t.shareStatus !== null).length,
    all: trips.length,
  };
}

/** Saved when there is anything saved; otherwise everything, so history shows. */
export const defaultTab = (trips: TripSummary[]): TripTab =>
  trips.some(t => t.saved) ? "saved" : "all";

/** "Ana", "Ana and Ben", "Ana, Ben and Cy", "Ana, Ben and 3 others". */
export function namesList(names: string[], max = 3): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  if (names.length <= max) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const shown = names.slice(0, max - 1);
  const rest = names.length - shown.length;
  return `${shown.join(", ")} and ${rest} others`;
}

export interface CrewLine {
  /** "Shared with Ana and Ben", or "Shared" before anyone has joined. */
  headline: string;
  /** "1 of 2 weighed in", "Everyone's weighed in", "Waiting for replies"... */
  detail: string;
  /** Everyone who joined has given their take. */
  complete: boolean;
  /** At least one link is still on. */
  live: boolean;
}

/** How a shared trip is going, in a line for its card. Null when never shared. */
export function crewLine(trip: Pick<TripSummary, "shareStatus" | "people">): CrewLine | null {
  if (!trip.shareStatus) return null;
  const live = trip.shareStatus === "live";
  const n = trip.people.length;
  if (n === 0) {
    return live
      ? { headline: "Shared", detail: "Waiting for replies", complete: false, live }
      : { headline: "Was shared", detail: "Link turned off", complete: false, live };
  }
  const weighed = trip.people.filter(p => p.weighedIn).length;
  const complete = weighed === n;
  const progress = complete
    ? n === 1 ? "Weighed in" : "Everyone's weighed in"
    : weighed === 0 ? "No replies yet" : `${weighed} of ${n} weighed in`;
  return {
    headline: `Shared with ${namesList(trip.people.map(p => p.name))}`,
    detail: live ? progress : `${progress} · link turned off`,
    complete,
    live,
  };
}

/** When the trip was last looked at: opened from Your trips, else when it was made (and on screen). */
export const lastOpened = (trip: Pick<TripSummary, "openedAt" | "createdAt">): string =>
  trip.openedAt && trip.openedAt > trip.createdAt ? trip.openedAt : trip.createdAt;
