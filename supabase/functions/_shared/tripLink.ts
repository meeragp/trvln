// The invitee's side of a feedback link (the trip-link function). Anyone with
// the link can call it, signed in or not; the invitee is known only by the
// device token their browser sends.
//
// PRIVACY: nothing returned here may carry another participant's feedback, and
// nothing identifies the organizer beyond the first name they chose to show.
// Responses are built field by field (never by spreading a row), and the tests
// in tripLink.test.ts check the payloads.

import type {
  FeedbackStore, InspirationRow, ParticipantRow, Reaction, ReactionReason, Sentiment, ShareLinkRow, TripVersionRow,
} from "./feedbackStore.ts";
import {
  IDEA_NOTE_MAX, MAX_IDEAS_PER_PERSON, STALE_PENDING_MS, ideaExtract, ideaLabel, ideaPlace, parseIdea, runIdea, type IdeaDeps,
} from "./inspiration.ts";
import { cleanDisplayName, publicPreferences, tripHeadline } from "./shareLink.ts";
import { latestPublished, type HandlerResult } from "./shareTrip.ts";
import { listStops } from "./stopIds.ts";
import { VIBE_DIRECTIONS, vibeSections, type VibeDirection } from "./vibeSections.ts";

export type TripLinkInput =
  | { action: "view"; token: string; version?: number }
  | { action: "join"; token: string; name: string }
  | { action: "preview"; token: string }
  | { action: "overall"; token: string; sentiment: string; note?: string | null }
  | { action: "vibes"; token: string; vibes: Record<string, string> }
  | { action: "react"; token: string; stopId: string; reaction: string | null; reasons?: string[]; note?: string | null }
  | { action: "idea"; token: string; text: string; note?: string | null; stopId?: string | null }
  | { action: "idea_remove"; token: string; ideaId: string }
  | { action: "ideas"; token: string };

export const SENTIMENTS: readonly Sentiment[] = ["love", "mostly_good", "needs_changes"];
export const REACTIONS: readonly Reaction[] = ["love", "fine", "not_for_me"];
export const REASONS: readonly ReactionReason[] = ["too_pricey", "not_my_vibe", "timing", "been_there"];
export const NOTE_MAX = 500;

/** A free-text note as stored: control characters out (newlines kept), trimmed, capped; empty is null. */
export function cleanNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const note = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, NOTE_MAX)
    .trim();
  return note || null;
}

export interface TripLinkDeps {
  store: FeedbackStore;
  now?: () => Date;
  /** Reads ideas (video service, page fetch, model, Places). Without it, ideas stay as pasted. */
  ideas?: IdeaDeps;
  /** Runs work after the response (EdgeRuntime.waitUntil). Without it, the work is awaited. */
  background?: (work: Promise<unknown>) => void;
}

/** Where the trip goes, for looking places up near it. */
export function tripDestination(preferences: unknown, itinerary: unknown): string {
  const summary = itinerary && typeof itinerary === "object" ? (itinerary as { summary?: { destination?: unknown } }).summary : null;
  if (typeof summary?.destination === "string" && summary.destination.trim()) return summary.destination.trim().slice(0, 120);
  const cities = preferences && typeof preferences === "object" ? (preferences as { cities?: unknown }).cities : null;
  return Array.isArray(cities) ? cities.filter(c => typeof c === "string").join(", ").slice(0, 120) : "";
}

/** Joins allowed per trip: far above any real group, low enough to blunt a flood. */
export const MAX_PARTICIPANTS = 100;

const fail = (status: number, error: string): HandlerResult => ({ status, body: { error } });

const published = (versions: TripVersionRow[]) =>
  versions.filter(v => v.status === "published" || v.status === "locked");

/** What a published changelog may show: the change and its count-based reason, nothing else. */
export const publicChangelog = (changelog: unknown) =>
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

/** One of the invitee's own ideas, as their page shows it. */
const myIdea = (stopNames: Map<string, string>) => (i: InspirationRow) => {
  const ex = ideaExtract(i);
  const place = ideaPlace(i);
  return {
    id: i.id,
    stopId: i.stop_id,
    stopName: i.stop_id ? stopNames.get(i.stop_id) ?? null : null,
    kind: i.kind,
    url: i.url,
    note: i.note,
    status: i.status,
    label: ideaLabel(i),
    place: place ? { name: place.name } : null,
    summary: typeof ex.summary === "string" ? ex.summary : null,
    thumbnailUrl: typeof ex.thumbnailUrl === "string" && /^https:\/\//.test(ex.thumbnailUrl) ? ex.thumbnailUrl : null,
  };
};

// PRIVACY: an invitee's own feedback, and nothing of anyone else's.
const stopNamesOf = (itinerary: unknown) => new Map(listStops(itinerary).map(s => [s.id, s.name]));

async function mineFor(store: FeedbackStore, participantId: string, version: TripVersionRow) {
  const [{ overall, vibes, stops }, mineIdeas] = await Promise.all([
    store.getMyFeedback(participantId, version.id),
    store.listMyIdeas(participantId, version.id),
  ]);
  return {
    overall: overall ? { sentiment: overall.sentiment, note: overall.note } : null,
    vibes: Object.fromEntries(vibes.map(v => [v.vibe_key, v.direction])),
    stops: Object.fromEntries(stops.map(r => [r.stop_id, { reaction: r.reaction, reasons: r.reasons, note: r.note }])),
    ideas: mineIdeas.map(myIdea(stopNamesOf(version.itinerary))),
  };
}

// PRIVACY: who has weighed in, by first name, and how many have joined. No
// sentiments, notes or reactions: that is for the organizer only.
async function statusFor(store: FeedbackStore, tripId: string, versionId: string) {
  const [weighedIn, joined] = await Promise.all([store.listWeighedIn(versionId), store.countParticipants(tripId)]);
  return { weighedIn: weighedIn.length, joined, names: weighedIn.map(w => w.display_name) };
}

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
  const planFor = async (shown: TripVersionRow, me: Pick<ParticipantRow, "id" | "display_name">) => ({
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
    feedback: {
      // Feedback goes on the current version only; earlier ones are history.
      open: shown.id === current.id,
      vibeSections: vibeSections(shown.itinerary).map(({ key, examples }) => ({ key, examples })),
      mine: await mineFor(store, me.id, shown),
      status: await statusFor(store, trip.id, shown.id),
    },
  });

  if (input.action === "join") {
    if (!deviceHash) return fail(400, "device_required");
    const name = cleanDisplayName(input.name);
    if (!name) return fail(400, "name_required");
    const existing = await store.findParticipant(trip.id, deviceHash);
    if (existing) {
      if (existing.display_name !== name) await store.updateParticipant(existing.id, { display_name: name });
      return { status: 200, body: await planFor(current, { id: existing.id, display_name: name }) };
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
    return { status: 200, body: await planFor(current, row) };
  }

  if (input.action === "idea" || input.action === "idea_remove" || input.action === "ideas") {
    const me = deviceHash ? await store.findParticipant(trip.id, deviceHash) : null;
    if (!me) return fail(403, "join_first");
    const destination = tripDestination(trip.preferences, current.itinerary);
    const later = (work: Promise<unknown>) => (deps.background ? (deps.background(work), Promise.resolve()) : work);
    const run = (row: InspirationRow) => runIdea(store, row, destination, deps.ideas ?? {});
    let mine = await store.listMyIdeas(me.id, current.id);

    if (input.action === "idea") {
      const parsed = parseIdea(typeof input.text === "string" ? input.text : "");
      if (!parsed) return fail(400, "invalid_idea");
      const stopId = input.stopId ?? null;
      if (stopId !== null && !listStops(current.itinerary).some(st => st.id === stopId)) return fail(400, "unknown_stop");
      const same = mine.find(i =>
        i.stop_id === stopId &&
        (parsed.url ? i.url === parsed.url : (i.place_name ?? "").toLowerCase() === (parsed.placeName ?? "").toLowerCase()));
      if (!same) {
        if (mine.length >= MAX_IDEAS_PER_PERSON) return fail(429, "too_many_ideas");
        const note = (cleanNote(input.note) ?? cleanNote(parsed.rest))?.slice(0, IDEA_NOTE_MAX).trim() || null;
        const row = await store.insertIdea({
          trip_id: trip.id, trip_version_id: current.id, participant_id: me.id, stop_id: stopId,
          kind: parsed.kind, url: parsed.url, place_name: parsed.placeName, note,
        });
        await store.logEvent({
          name: "inspiration_added",
          trip_id: trip.id,
          trip_version_id: current.id,
          version_number: current.version_number,
          inviter_id: link.created_by,
          participant_id: me.id,
          properties: { variant_id: link.variant_id, kind: parsed.kind, stop_id: stopId, has_note: !!note },
        });
        mine = [...mine, row];
        await later(run(row).then(done => { mine = mine.map(i => (i.id === done.id ? done : i)); }));
      }
    } else if (input.action === "idea_remove") {
      if (typeof input.ideaId !== "string" || !mine.some(i => i.id === input.ideaId)) return fail(404, "idea_not_found");
      await store.deleteMyIdea(me.id, input.ideaId);
      mine = mine.filter(i => i.id !== input.ideaId);
    } else {
      // Polling while ideas are read. One that has sat pending too long was
      // probably dropped when a function instance stopped: run it again.
      const stale = mine.filter(i => i.status === "pending" && now().getTime() - Date.parse(i.updated_at) > STALE_PENDING_MS);
      for (const row of stale) {
        await store.updateIdea(row.id, {});
        await later(run(row).then(done => { mine = mine.map(i => (i.id === done.id ? done : i)); }));
      }
    }
    return { status: 200, body: { ideas: mine.map(myIdea(stopNamesOf(current.itinerary))) } };
  }

  if (input.action === "overall" || input.action === "vibes" || input.action === "react") {
    const me = deviceHash ? await store.findParticipant(trip.id, deviceHash) : null;
    if (!me) return fail(403, "join_first");
    const keyed = {
      trip_id: trip.id,
      trip_version_id: current.id,
      version_number: current.version_number,
      inviter_id: link.created_by,
      participant_id: me.id,
    };
    const before = await store.getMyFeedback(me.id, current.id);

    if (input.action === "overall") {
      const sentiment = SENTIMENTS.find(x => x === input.sentiment);
      if (!sentiment) return fail(400, "invalid_sentiment");
      const note = cleanNote(input.note);
      await store.upsertOverall({ participant_id: me.id, trip_version_id: current.id, sentiment, note });
      await store.logEvent({
        name: "overall_submitted", ...keyed,
        properties: { variant_id: link.variant_id, sentiment, has_note: !!note, edit: !!before.overall },
      });
    } else if (input.action === "vibes") {
      const offered = new Set(vibeSections(current.itinerary).map(v => v.key as string));
      const entries = Object.entries(input.vibes ?? {});
      if (entries.length > offered.size) return fail(400, "invalid_vibes");
      const rows = [];
      for (const [key, direction] of entries) {
        if (!offered.has(key) || !VIBE_DIRECTIONS.includes(direction as VibeDirection)) return fail(400, "invalid_vibes");
        rows.push({ participant_id: me.id, trip_version_id: current.id, vibe_key: key, direction: direction as VibeDirection });
      }
      await store.replaceVibes(me.id, current.id, rows);
      await store.logEvent({
        name: "vibe_submitted", ...keyed,
        properties: { variant_id: link.variant_id, count: rows.length, edit: before.vibes.length > 0 },
      });
    } else {
      if (!listStops(current.itinerary).some(st => st.id === input.stopId)) return fail(400, "unknown_stop");
      const had = before.stops.some(r => r.stop_id === input.stopId);
      if (input.reaction === null) {
        if (had) await store.deleteStopReaction(me.id, current.id, input.stopId);
      } else {
        const reaction = REACTIONS.find(x => x === input.reaction);
        if (!reaction) return fail(400, "invalid_reaction");
        // Reasons and a note only explain a "not for me".
        const notForMe = reaction === "not_for_me";
        const reasons = notForMe ? REASONS.filter(r => (input.reasons ?? []).includes(r)) : [];
        const note = notForMe ? cleanNote(input.note) : null;
        await store.upsertStopReaction({
          participant_id: me.id, trip_version_id: current.id, stop_id: input.stopId, reaction, reasons, note,
        });
      }
      if (input.reaction !== null || had) {
        await store.logEvent({
          name: "stop_reacted", ...keyed,
          properties: { variant_id: link.variant_id, stop_id: input.stopId, reaction: input.reaction, edit: had },
        });
      }
    }

    return {
      status: 200,
      body: { mine: await mineFor(store, me.id, current), status: await statusFor(store, trip.id, current.id) },
    };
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
  return { status: 200, body: await planFor(shown, me) };
}
