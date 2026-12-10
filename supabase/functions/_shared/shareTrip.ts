// The organizer's side of a feedback link (the share-trip function): share a
// theme, and stop sharing it. Pure apart from the store and the cover lookup
// it is handed, so it is tested against the in-memory store.

import type { FeedbackStore, TripVersionRow } from "./feedbackStore.ts";
import { cleanDisplayName, mintShareToken, tripHeadline } from "./shareLink.ts";
import { ensureStopIds } from "./stopIds.ts";

export type HandlerResult = { status: number; body: Record<string, unknown> };

export type ShareTripInput =
  | { action: "share"; tripId: string; variantId: string; organizerName?: string | null }
  | { action: "unshare"; tripId: string; variantId: string };

export interface ShareTripDeps {
  store: FeedbackStore;
  /** A Google place id with photos for the destination, or null. Best-effort. */
  findCoverPlace?: (query: string) => Promise<string | null>;
  now?: () => Date;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const fail = (status: number, error: string): HandlerResult => ({ status, body: { error } });

/** A theme with a written-out itinerary (the only kind that can be shared for feedback). */
function findShareableVariant(variants: unknown, variantId: string): { index: number; variant: Json; itinerary: Json } | null {
  if (!Array.isArray(variants)) return null;
  const index = variants.findIndex(v => isObj(v) && v.id === variantId);
  if (index < 0) return null;
  const variant = variants[index] as Json;
  const itinerary = variant.structuredData;
  if (!isObj(itinerary) || !Array.isArray(itinerary.days) || itinerary.days.length === 0) return null;
  return { index, variant, itinerary };
}

export const latestPublished = (versions: TripVersionRow[]): TripVersionRow | null =>
  [...versions].reverse().find(v => v.status === "published" || v.status === "locked") ?? null;

export async function handleShareTrip(
  deps: ShareTripDeps,
  userId: string | null,
  input: ShareTripInput,
): Promise<HandlerResult> {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  if (!userId) return fail(401, "sign_in_required");

  const trip = await store.getSavedTrip(input.tripId);
  // Someone else's trip reads as missing, not forbidden: no probing for ids.
  if (!trip || trip.user_id !== userId) return fail(404, "trip_not_found");

  if (input.action === "unshare") {
    const link = await store.getLiveLink(trip.id, input.variantId);
    if (link) await store.revokeLink(link.id);
    // "Stop sharing" also turns off the trip's old all-themes link, which no
    // longer has a switch of its own in the app.
    await store.clearLegacyShareToken(trip.id);
    return { status: 200, body: { ok: true } };
  }

  const found = findShareableVariant(trip.variants, input.variantId);
  if (!found) return fail(409, "theme_not_ready");

  // Every stop needs its id before v1 is snapshotted. The browser mints them
  // before saving; any it missed are minted here and written back, so the
  // organizer's copy and the snapshot agree.
  const { itinerary, minted } = ensureStopIds(found.itinerary);
  if (minted) {
    const variants = [...(trip.variants as unknown[])];
    variants[found.index] = { ...found.variant, structuredData: itinerary };
    await store.setSavedTripVariants(trip.id, variants);
  }

  const versions = await store.listVersions(trip.id, input.variantId);
  let current = latestPublished(versions);
  if (!current) {
    const stamp = now().toISOString();
    current = await store.insertVersion({
      trip_id: trip.id,
      variant_id: input.variantId,
      version_number: (versions.at(-1)?.version_number ?? 0) + 1,
      itinerary,
      changelog: [],
      status: "published",
      published_at: stamp,
      created_by: userId,
    });
  }

  const organizerName = cleanDisplayName(input.organizerName);
  let link = await store.getLiveLink(trip.id, input.variantId);
  if (!link) {
    let coverPlaceId: string | null = null;
    if (deps.findCoverPlace) {
      const { title } = tripHeadline(trip.title, trip.preferences, current.itinerary);
      coverPlaceId = await deps.findCoverPlace(title).catch(() => null);
    }
    link = await store.insertLink({
      trip_id: trip.id,
      variant_id: input.variantId,
      token: mintShareToken(),
      organizer_name: organizerName,
      cover_place_id: coverPlaceId,
      created_by: userId,
    });
    await store.logEvent({
      name: "trip_shared",
      trip_id: trip.id,
      trip_version_id: current.id,
      version_number: current.version_number,
      inviter_id: userId,
      user_id: userId,
      properties: { variant_id: input.variantId },
    });
  } else if (organizerName && organizerName !== link.organizer_name) {
    await store.updateLink(link.id, { organizer_name: organizerName });
    link = { ...link, organizer_name: organizerName };
  }

  return {
    status: 200,
    body: {
      token: link.token,
      organizerName: link.organizer_name,
      versionNumber: current.version_number,
      // Only when ids were minted here: the browser adopts them, so its next
      // edit or save carries them.
      ...(minted ? { itinerary } : {}),
    },
  };
}
