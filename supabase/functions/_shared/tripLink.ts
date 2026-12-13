// The invitee's side of a feedback link (the trip-link function). Anyone with
// the link can call it, signed in or not; the invitee is known only by the
// device token their browser sends.
//
// PRIVACY: nothing returned here may carry another participant's feedback, and
// nothing identifies the organizer beyond the first name they chose to show.
// Responses are built field by field (never by spreading a row), and the tests
// in tripLink.test.ts check the payloads.

import type { FeedbackStore, ShareLinkRow, TripVersionRow } from "./feedbackStore.ts";
import { cleanDisplayName, publicPreferences, tripHeadline } from "./shareLink.ts";
import { latestPublished, type HandlerResult } from "./shareTrip.ts";

export type TripLinkInput =
  | { action: "view"; token: string; version?: number }
  | { action: "join"; token: string; name: string }
  | { action: "preview"; token: string };

export interface TripLinkDeps {
  store: FeedbackStore;
  now?: () => Date;
}

/** Joins allowed per trip: far above any real group, low enough to blunt a flood. */
export const MAX_PARTICIPANTS = 100;

const fail = (status: number, error: string): HandlerResult => ({ status, body: { error } });

const published = (versions: TripVersionRow[]) =>
  versions.filter(v => v.status === "published" || v.status === "locked");

/** What a published changelog may show: the change and its count-based reason, nothing else. */
const publicChangelog = (changelog: unknown) =>
  Array.isArray(changelog)
    ? changelog
      .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
      .map(c => ({
        changeType: typeof c.change_type === "string" ? c.change_type : null,
        summary: typeof c.summary === "string" ? c.summary : "",
        reason: typeof c.reason === "string" ? c.reason : "",
      }))
    : [];

async function loadLink(store: FeedbackStore, token: string) {
  const link = await store.getLiveLinkByToken(token);
  if (!link) return null;
  const trip = await store.getSavedTrip(link.trip_id);
  if (!trip) return null;
  const versions = await store.listVersions(link.trip_id, link.variant_id);
  const current = latestPublished(versions);
  if (!current) return null;
  return { link, trip, versions, current };
}

const headerFor = (link: ShareLinkRow, savedTitle: string, preferences: unknown, itinerary: unknown) => {
  const { title, dates } = tripHeadline(savedTitle, preferences, itinerary);
  return { title, dates, organizerName: link.organizer_name, hasCover: !!link.cover_place_id };
};

export async function handleTripLink(
  deps: TripLinkDeps,
  deviceHash: string | null,
  input: TripLinkInput,
): Promise<HandlerResult> {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const loaded = await loadLink(store, input.token);
  if (!loaded) return fail(404, "link_not_found");
  const { link, trip, versions, current } = loaded;

  // What a link preview (iMessage, WhatsApp) shows. Read by the Vercel
  // function that renders the page's meta tags; not an open.
  if (input.action === "preview") {
    return { status: 200, body: { trip: headerFor(link, trip.title, trip.preferences, current.itinerary) } };
  }

  // The plan itself is only for people who have said who they are: until
  // this device has joined with a first name, view returns the header (whose
  // trip, where, when) and nothing of the itinerary.
  const planFor = (shown: TripVersionRow, me: { display_name: string }) => ({
    trip: {
      ...headerFor(link, trip.title, trip.preferences, current.itinerary),
      preferences: publicPreferences(trip.preferences),
    },
    version: {
      number: shown.version_number,
      isCurrent: shown.id === current.id,
      publishedAt: shown.published_at,
      itinerary: shown.itinerary,
      changelog: publicChangelog(shown.changelog),
    },
    versions: published(versions).map(v => ({ number: v.version_number, publishedAt: v.published_at })),
    me: { name: me.display_name },
  });

  if (input.action === "join") {
    if (!deviceHash) return fail(400, "device_required");
    const name = cleanDisplayName(input.name);
    if (!name) return fail(400, "name_required");
    const existing = await store.findParticipant(trip.id, deviceHash);
    if (existing) {
      if (existing.display_name !== name) await store.updateParticipant(existing.id, { display_name: name });
      return { status: 200, body: planFor(current, { display_name: name }) };
    }
    if (await store.countParticipants(trip.id) >= MAX_PARTICIPANTS) return fail(429, "group_full");
    const { row, created } = await store.insertParticipant({ trip_id: trip.id, display_name: name, device_token_hash: deviceHash });
    if (created) {
      await store.logEvent({
        name: "participant_joined",
        trip_id: trip.id,
        trip_version_id: current.id,
        version_number: current.version_number,
        inviter_id: link.created_by,
        participant_id: row.id,
        properties: { variant_id: link.variant_id },
      });
    }
    // The plan comes back with the join, so the page needn't ask again (and
    // log a second open).
    return { status: 200, body: planFor(current, row) };
  }

  // view
  const me = deviceHash ? await store.findParticipant(trip.id, deviceHash) : null;
  const shown = !me ? current
    : input.version !== undefined ? published(versions).find(v => v.version_number === input.version)
    : current;
  if (!shown) return fail(404, "version_not_found");
  if (me) await store.updateParticipant(me.id, { last_seen_at: now().toISOString() });

  await store.logEvent({
    name: "link_opened",
    trip_id: trip.id,
    trip_version_id: shown.id,
    version_number: shown.version_number,
    inviter_id: link.created_by,
    participant_id: me?.id ?? null,
    // The device hash (not the token) lets the organizer's view count
    // distinct openers who never entered a name.
    properties: { variant_id: link.variant_id, device: deviceHash, joined: !!me },
  });

  if (!me) {
    return { status: 200, body: { trip: headerFor(link, trip.title, trip.preferences, current.itinerary), version: null, versions: [], me: null } };
  }
  return { status: 200, body: planFor(shown, me) };
}
