// The organizer's side of a feedback link (the share-trip function): share a
// theme, and stop sharing it. Pure apart from the store and the cover lookup
// it is handed, so it is tested against the in-memory store.

import type { FeedbackStore, TripVersionRow } from "./feedbackStore.ts";
import { cleanDisplayName, mintShareToken, tripHeadline } from "./shareLink.ts";
import { ensureStopIds } from "./stopIds.ts";

export type HandlerResult = { status: number; body: Record<string, unknown> };

// variantId null: the whole trip, every option that is written out.
export type ShareTripInput =
  | { action: "share"; tripId: string; variantId: string | null; organizerName?: string | null }
  | { action: "unshare"; tripId: string; variantId: string | null };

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
export function findShareableVariant(variants: unknown, variantId: string): { index: number; variant: Json; itinerary: Json } | null {
  if (!Array.isArray(variants)) return null;
  const index = variants.findIndex(v => isObj(v) && v.id === variantId);
  if (index < 0) return null;
  const variant = variants[index] as Json;
  const itinerary = variant.structuredData;
  if (!isObj(itinerary) || !Array.isArray(itinerary.days) || itinerary.days.length === 0) return null;
  return { index, variant, itinerary };
}

/**
 * A place the trip itself pictures: its first highlight's photo, else its
 * first day's (the pictures the app looks up for a written trip). They show
 * what the plan does on its dates, so they look like the trip's season: a
 * summer trip to Whistler is a lake or a gondola, not the ski runs a search
 * for "Whistler" shows first.
 */
export function tripCoverPlace(itinerary: unknown): string | null {
  const pictures = isObj(itinerary) && isObj(itinerary.pictures) ? itinerary.pictures : null;
  if (!pictures) return null;
  for (const list of [pictures.moments, pictures.days]) {
    for (const entry of Array.isArray(list) ? list : []) {
      const placeId = isObj(entry) && isObj(entry.photo) ? entry.photo.placeId : undefined;
      if (typeof placeId === "string" && placeId) return placeId;
    }
  }
  return null;
}

const isPlacePhoto = (p: unknown): p is Json =>
  isObj(p) && typeof p.name === "string" && /^places\/[^/]+\/photos\/[^/]+$/.test(p.name) &&
  typeof p.placeId === "string" && Array.isArray(p.attributions);

/**
 * The photo on an option's card in the organizer's app, so friends see the
 * same one: the cover looked up for the option as it is named now (the app
 * keeps one only while it was found for that name and tagline; see coverKey
 * in src/lib/tripPictures.ts). Field by field, nothing else of the variant.
 */
export function optionCover(variant: unknown): { name: string; placeId: string; width?: number; height?: number; attributions: { displayName: string; uri?: string }[] } | null {
  if (!isObj(variant) || !isObj(variant.cover) || typeof variant.name !== "string" || !variant.name) return null;
  const key = JSON.stringify([variant.name, typeof variant.tagline === "string" ? variant.tagline : "", "when"]);
  const photo = variant.cover.for === key ? variant.cover.photo : null;
  if (!isPlacePhoto(photo)) return null;
  return {
    name: photo.name as string,
    placeId: photo.placeId as string,
    ...(typeof photo.width === "number" ? { width: photo.width } : {}),
    ...(typeof photo.height === "number" ? { height: photo.height } : {}),
    attributions: (photo.attributions as unknown[]).flatMap(a =>
      isObj(a) && typeof a.displayName === "string"
        ? [{ displayName: a.displayName, ...(typeof a.uri === "string" ? { uri: a.uri } : {}) }]
        : []),
  };
}

/**
 * The place a link's cover shows: the first shared option's card photo (the
 * one option on a one-plan link), so the cover matches the first card the
 * organizer and friends see; else the place saved on the link when it was
 * shared. Read when the cover is shown, so a card photo found after sharing
 * still heads the link.
 */
export function linkCoverPlace(link: { variant_id: string | null; cover_place_id: string | null }, variants: unknown, sharedIds?: string[]): string | null {
  const list = Array.isArray(variants) ? variants : [];
  const inLink = (v: unknown) => isObj(v) && (link.variant_id !== null
    ? v.id === link.variant_id
    : !sharedIds || sharedIds.includes(v.id as string));
  for (const v of list.filter(inLink)) {
    const cover = optionCover(v);
    if (cover) return cover.placeId;
  }
  return link.cover_place_id;
}

export const latestPublished = (versions: TripVersionRow[]): TripVersionRow | null =>
  [...versions].reverse().find(v => v.status === "published" || v.status === "locked") ?? null;

export type SharedOption = { variantId: string; current: TripVersionRow; minted: boolean; itinerary: unknown };

/**
 * Each option's current published version, snapshotting it as the next
 * version (v1, the first time) when it has none. Every stop needs its id
 * before that: the browser mints them before saving, and any it missed are
 * minted here and written back, so the organizer's copy and the snapshot
 * agree.
 */
export async function snapshotOptions(
  store: FeedbackStore,
  trip: { id: string; variants: unknown },
  found: { index: number; variant: Json; itinerary: Json }[],
  createdBy: string,
  now: () => Date,
): Promise<SharedOption[]> {
  const withIds = found.map(f => {
    const { itinerary, minted } = ensureStopIds(f.itinerary);
    return { ...f, itinerary, minted: minted > 0 };
  });
  if (withIds.some(f => f.minted)) {
    const variants = [...(trip.variants as unknown[])];
    for (const f of withIds) if (f.minted) variants[f.index] = { ...f.variant, structuredData: f.itinerary };
    await store.setSavedTripVariants(trip.id, variants);
  }

  const shared: SharedOption[] = [];
  for (const f of withIds) {
    const variantId = f.variant.id as string;
    const versions = await store.listVersions(trip.id, variantId);
    let current = latestPublished(versions);
    if (!current) {
      const stamp = now().toISOString();
      current = await store.insertVersion({
        trip_id: trip.id,
        variant_id: variantId,
        version_number: (versions.at(-1)?.version_number ?? 0) + 1,
        itinerary: f.itinerary,
        changelog: [],
        status: "published",
        published_at: stamp,
        created_by: createdBy,
      });
    }
    shared.push({ variantId, current, minted: f.minted, itinerary: f.itinerary });
  }
  return shared;
}

/** Every option with a written-out itinerary, in the trip's order. */
function shareableVariants(variants: unknown): { index: number; variant: Json; itinerary: Json }[] {
  if (!Array.isArray(variants)) return [];
  return variants.flatMap(v => (isObj(v) && typeof v.id === "string" ? [findShareableVariant(variants, v.id)] : []))
    .filter((v): v is { index: number; variant: Json; itinerary: Json } => v !== null);
}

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

  // The options this link carries: one, or every one that is written out.
  // One still being written joins a whole-trip link once it's done (see
  // loadLink in tripLink.ts), or the next time it's shared.
  const wholeTrip = input.variantId === null;
  const found = wholeTrip
    ? shareableVariants(trip.variants)
    : [findShareableVariant(trip.variants, input.variantId as string)].filter(f => f !== null);
  if (!found.length) return fail(409, "theme_not_ready");

  const shared = await snapshotOptions(store, trip, found, userId, now);

  const organizerName = cleanDisplayName(input.organizerName);
  // The cover: the first option's card photo, else a place from the trip's
  // own pictures (the first option's, on a whole-trip link), else a search
  // for where it goes.
  const ownCover = optionCover(found[0].variant)?.placeId
    ?? tripCoverPlace(shared[0].current.itinerary) ?? tripCoverPlace(shared[0].itinerary);
  let link = await store.getLiveLink(trip.id, input.variantId);
  if (!link) {
    let coverPlaceId: string | null = ownCover;
    if (!coverPlaceId && deps.findCoverPlace) {
      // A whole-trip link is headed by where the trip goes, not one option's take on it.
      const { title } = tripHeadline(trip.title, trip.preferences, wholeTrip ? null : shared[0].current.itinerary);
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
      trip_version_id: wholeTrip ? null : shared[0].current.id,
      version_number: wholeTrip ? null : shared[0].current.version_number,
      inviter_id: userId,
      user_id: userId,
      properties: wholeTrip
        ? { scope: "trip", variant_ids: shared.map(s => s.variantId) }
        : { variant_id: input.variantId },
    });
  } else {
    // Sharing again also moves an older link onto the trip's own picture,
    // so a link made from a search (or before the pictures landed) follows.
    const patch: { organizer_name?: string; cover_place_id?: string } = {};
    if (organizerName && organizerName !== link.organizer_name) patch.organizer_name = organizerName;
    if (ownCover && ownCover !== link.cover_place_id) patch.cover_place_id = ownCover;
    if (Object.keys(patch).length) {
      await store.updateLink(link.id, patch);
      link = { ...link, ...patch };
    }
  }

  // Ids minted here come back, so the browser adopts them and its next edit
  // or save carries them.
  const minted = shared.filter(s => s.minted);
  if (wholeTrip) {
    return {
      status: 200,
      body: {
        token: link.token,
        organizerName: link.organizer_name,
        scope: "trip",
        variantIds: shared.map(s => s.variantId),
        ...(minted.length ? { itineraries: Object.fromEntries(minted.map(s => [s.variantId, s.itinerary])) } : {}),
      },
    };
  }
  return {
    status: 200,
    body: {
      token: link.token,
      organizerName: link.organizer_name,
      versionNumber: shared[0].current.version_number,
      ...(minted.length ? { itinerary: minted[0].itinerary } : {}),
    },
  };
}
