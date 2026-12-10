// Pure helpers for group-feedback share links: tokens, invitee device
// identity, names, and the headline a link shows (in its preview and at the
// top of the invitee page).

/** 32 hex chars from 128 random bits: the link token. */
export const mintShareToken = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");

export const isShareToken = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

// The invitee's browser makes its own random token and sends it on every call
// (x-device-token). It is the invitee's whole identity, so only its hash is
// stored: a database leak can't be replayed as anyone's device.
export const isDeviceToken = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

export async function hashDeviceToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`trvln-device:${token}`));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export const NAME_MAX = 40;

/** A display name as typed, tidied: no control characters or runs of spaces. Null when nothing is left. */
export function cleanDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const name = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ").trim().slice(0, NAME_MAX).trim();
  return name.length > 0 ? name : null;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Trip dates are picked as local midnights in the organizer's browser and
// saved as ISO instants, so the UTC calendar day can be a day off. Rounding to
// the nearest UTC midnight recovers the picked day for any offset within ±12h.
function pickedDay(value: unknown): Date | null {
  if (typeof value !== "string" || !value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00Z`);
  const t = Date.parse(value);
  if (Number.isNaN(t)) return null;
  const d = new Date(t + 12 * 3600_000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** "Mar 3 – 9, 2027", "Mar 28 – Apr 2, 2027", "Dec 30, 2026 – Jan 3, 2027". */
export function formatTripDates(start: unknown, end: unknown): string | null {
  const s = pickedDay(start);
  if (!s) return null;
  const sm = MONTHS[s.getUTCMonth()], sd = s.getUTCDate(), sy = s.getUTCFullYear();
  const e = pickedDay(end);
  if (!e || e.getTime() <= s.getTime()) return `${sm} ${sd}, ${sy}`;
  const em = MONTHS[e.getUTCMonth()], ed = e.getUTCDate(), ey = e.getUTCFullYear();
  if (sy !== ey) return `${sm} ${sd}, ${sy} – ${em} ${ed}, ${ey}`;
  if (sm !== em) return `${sm} ${sd} – ${em} ${ed}, ${ey}`;
  return `${sm} ${sd} – ${ed}, ${ey}`;
}

export interface TripHeadline {
  /** Where the trip goes: "Lisbon". */
  title: string;
  /** When, as best known: "Mar 3 – 9, 2027", "October", "5 days". */
  dates: string | null;
}

export function tripHeadline(savedTitle: string, preferences: unknown, itinerary: unknown): TripHeadline {
  const prefs = isObj(preferences) ? preferences : {};
  const summary = isObj(itinerary) && isObj(itinerary.summary) ? itinerary.summary : {};
  const cities = Array.isArray(prefs.cities) ? prefs.cities.filter((c): c is string => typeof c === "string") : [];
  const title = str(summary.destination) ?? (cities.length ? cities.join(" & ") : undefined)
    ?? savedTitle.split(" · ")[0] ?? "A trip";
  const dates = formatTripDates(prefs.startDate, prefs.endDate)
    ?? str(prefs.targetMonth) ?? str(summary.duration) ?? null;
  return { title: title.slice(0, 120), dates };
}

/** The preference fields an invitee's view needs to render (same subset the old share RPC returned). */
export function publicPreferences(preferences: unknown): Json {
  const p = isObj(preferences) ? preferences : {};
  const keep = ["cities", "startDate", "endDate", "dateFlexibility", "flexibleDays", "durationDays", "travelers", "groupSize", "budgetAccommodation"];
  return Object.fromEntries(keep.filter(k => p[k] !== undefined && p[k] !== null).map(k => [k, p[k]]));
}
