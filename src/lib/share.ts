import type { ItineraryData } from "@/types/itinerary";
import { isRenderableItinerary, parseStructuredItinerary } from "@/lib/itineraryEdit";

// Shareable trip links: /trip/<token>. The token lives on the sharer's
// saved_trips row (see supabase/migrations/20261129120000_trip_shares.sql).
//
// A viewer sees what the sharer can see — no more, no less, whatever the
// viewer's own account. The saved row only ever holds content the sharer's
// entitlement delivered (locked days and bookings are redacted server-side at
// generation), so the shared page renders it as-is and never consults the
// viewer's entitlements.

export const SHARE_PATH_PREFIX = "/trip/";

export const shareUrlFor = (token: string, origin: string = window.location.origin): string =>
  `${origin}${SHARE_PATH_PREFIX}${token}`;

/** Tokens are 32 hex chars; anything else can't match a row, so skip the call. */
export const isShareToken = (token: string | undefined): token is string =>
  !!token && /^[0-9a-f]{32}$/.test(token);

export type SharedVariant = {
  id: string;
  name: string;
  emoji: string;
  tagline?: string;
  content: string;
  structuredData?: ItineraryData;
};

export type SharedTripPreferences = {
  cities?: string[];
  startDate?: string;
  endDate?: string;
  dateFlexibility?: string;
  flexibleDays?: number;
  targetMonth?: string;
  durationDays?: number;
  travelers?: string;
  groupSize?: number;
  budgetAccommodation?: number;
};

export type SharedTrip = {
  title: string;
  created_at: string;
  variants: SharedVariant[];
  preferences: SharedTripPreferences;
};

// The saved row is written by the sharer's browser, and now someone else
// renders it — so treat it as untrusted. Links are the one way a string can do
// harm in a React tree: a javascript: href runs on click.
const UNSAFE_URL = /^\s*(?:javascript|data|vbscript):/i;
const UNSAFE_MD_LINK = /\]\(\s*(?:javascript|data|vbscript):[^)]*\)/gi;

const sanitizeString = (value: string): string =>
  UNSAFE_URL.test(value) ? "#" : value.replace(UNSAFE_MD_LINK, "](#)");

export const sanitizeDeep = <T,>(value: T): T => {
  if (typeof value === "string") return sanitizeString(value) as T;
  if (Array.isArray(value)) return value.map(sanitizeDeep) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, sanitizeDeep(v)]),
    ) as T;
  }
  return value;
};

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);

/**
 * Shape the RPC payload into something safe to render: variants that have
 * content, structured data only when it passes the same renderability check
 * edits use (StructuredItinerary maps collections unguarded), unsafe links
 * neutralised.
 */
export const normalizeSharedTrip = (raw: unknown): SharedTrip | null => {
  if (!raw || typeof raw !== "object") return null;
  const r = sanitizeDeep(raw as Record<string, unknown>);
  const variants: SharedVariant[] = (Array.isArray(r.variants) ? r.variants : [])
    .filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
    .map((v, i) => {
      const content = str(v.content);
      const structured = isRenderableItinerary(v.structuredData)
        ? (v.structuredData as ItineraryData)
        : content ? parseStructuredItinerary(content) : undefined;
      return {
        id: str(v.id, `variant-${i}`),
        name: str(v.name, "Trip"),
        emoji: str(v.emoji),
        tagline: typeof v.tagline === "string" ? v.tagline : undefined,
        content,
        structuredData: structured && isRenderableItinerary(structured) ? structured : undefined,
      };
    })
    .filter(v => v.content.length > 0 || !!v.structuredData);

  const prefs = r.preferences && typeof r.preferences === "object"
    ? (r.preferences as SharedTripPreferences)
    : {};

  return {
    title: str(r.title, "A trip"),
    created_at: str(r.created_at),
    variants,
    preferences: prefs,
  };
};

/**
 * The trip as its link should show it right now. Finished styles go as they
 * are. A style still generating (first write, edit, or unlock resume) keeps
 * whatever the link already had for it — nothing, if it's new — so viewers
 * never get a half-written itinerary, and sharing never has to wait for one.
 */
export const shareableVariants = <V extends { id: string; content: string; structuredData?: unknown }>(
  variants: V[],
  loading: Record<string, boolean>,
  alreadyShared: V[] | null | undefined,
): V[] =>
  variants.map(v => {
    if (!loading[v.id]) return v;
    return alreadyShared?.find(p => p.id === v.id) ?? { ...v, content: "", structuredData: undefined };
  });
