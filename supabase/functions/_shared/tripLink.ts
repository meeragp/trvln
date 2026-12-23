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
import {
  findShareableVariant, latestPublished, linkCoverPlace, optionCover, snapshotOptions, type HandlerResult,
} from "./shareTrip.ts";
import { listStops } from "./stopIds.ts";
import { VIBE_DIRECTIONS, vibeSections, type VibeDirection } from "./vibeSections.ts";

// variantId says which option a call is about. A whole-trip link carries
// every option, so feedback calls on it must name one; view and join may
// (the page opens on that option). On a one-option link it may only name
// that option.
type On = { token: string; variantId?: string };
export type TripLinkInput =
  | ({ action: "view"; version?: number } & On)
  | ({ action: "join"; name: string } & On)
  | { action: "preview"; token: string; variantId?: undefined }
  | ({ action: "overall"; sentiment: string; note?: string | null } & On)
  | ({ action: "vibes"; vibes: Record<string, string> } & On)
  | ({ action: "react"; stopId: string; reaction: string | null; reasons?: string[]; note?: string | null } & On)
  | ({ action: "idea"; text: string; note?: string | null; stopId?: string | null } & On)
  | ({ action: "idea_remove"; ideaId: string } & On)
  | ({ action: "ideas" } & On)
  // Which option this friend would pick; null takes it back. Whole-trip links only.
  | { action: "pick"; token: string; variantId: string | null };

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

/** One option a link carries, at its current published version. */
type LinkOption = { variantId: string; versions: TripVersionRow[]; current: TripVersionRow };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export async function loadLink(store: FeedbackStore, token: string, now: () => Date = () => new Date()) {
  const link = await store.getLiveLinkByToken(token);
  if (!link) return null;
  const trip = await store.getSavedTrip(link.trip_id);
  if (!trip) return null;
  // A whole-trip link carries every option the trip has that is written out,
  // in the trip's order. One still being written when the organizer shared
  // joins the link once it's done: the first open after that snapshots it as
  // v1, as sharing would have, so the organizer never has to share again.
  // (The saved row only ever holds finished options: one still streaming is
  // saved as it was before, or empty if it's new.)
  const wholeTrip = link.variant_id === null;
  const ids = !wholeTrip ? [link.variant_id as string]
    : (Array.isArray(trip.variants) ? trip.variants : [])
      .map(v => (isObj(v) && typeof v.id === "string" ? v.id : null))
      .filter((id): id is string => id !== null);
  const byId = new Map<string, LinkOption>();
  const unshared: string[] = [];
  for (const variantId of [...new Set(ids)]) {
    const versions = await store.listVersions(link.trip_id, variantId);
    const current = latestPublished(versions);
    if (current) byId.set(variantId, { variantId, versions, current });
    else if (wholeTrip) unshared.push(variantId);
  }
  const ready = unshared
    .map(id => findShareableVariant(trip.variants, id))
    .filter((f): f is NonNullable<typeof f> => f !== null);
  if (ready.length) {
    for (const s of await snapshotOptions(store, trip, ready, trip.user_id, now)) {
      byId.set(s.variantId, { variantId: s.variantId, versions: await store.listVersions(link.trip_id, s.variantId), current: s.current });
    }
  }
  const options = [...new Set(ids)].flatMap(id => byId.get(id) ?? []);
  if (!options.length) return null;
  return { link, trip, options, wholeTrip };
}

/** An option's name, emoji and tagline as the organizer's app shows them. Field by field: nothing else of the row. */
function optionLabel(variants: unknown, variantId: string) {
  const v = (Array.isArray(variants) ? variants : []).find(x => isObj(x) && x.id === variantId);
  const text = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");
  return {
    name: text(isObj(v) ? v.name : null, 80) || "Trip option",
    emoji: text(isObj(v) ? v.emoji : null, 16),
    tagline: text(isObj(v) ? v.tagline : null, 200) || null,
    // The organizer's card photo, so friends' cards show the same one.
    cover: optionCover(v),
  };
}

// A whole-trip link is headed by where the trip goes, not by one option's
// take on it, and says how many options there are.
const headerFor = (link: ShareLinkRow, savedTitle: string, preferences: unknown, variants: unknown, options: LinkOption[]) => {
  const wholeTrip = link.variant_id === null;
  const { title, dates } = tripHeadline(savedTitle, preferences, wholeTrip ? null : options[0].current.itinerary);
  return {
    title, dates, organizerName: link.organizer_name,
    hasCover: !!linkCoverPlace(link, variants, options.map(o => o.variantId)),
    ...(wholeTrip ? { optionCount: options.length } : {}),
  };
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
  const loaded = await loadLink(store, input.token, now);
  if (!loaded) return fail(404, "link_not_found");
  const { link, trip, options, wholeTrip } = loaded;
  const header = () => headerFor(link, trip.title, trip.preferences, trip.variants, options);

  // What a link preview (iMessage, WhatsApp) shows. Read by the Vercel
  // function that renders the page's meta tags; not an open.
  if (input.action === "preview") {
    return { status: 200, body: { trip: header() } };
  }

  const findParticipant = () => (deviceHash ? store.findParticipant(trip.id, deviceHash) : Promise.resolve(null));

  if (input.action === "pick") {
    if (!wholeTrip) return fail(400, "not_a_trip_link");
    const me = await findParticipant();
    if (!me) return fail(403, "join_first");
    if (input.variantId !== null && !options.some(o => o.variantId === input.variantId)) return fail(400, "unknown_option");
    const before = await store.getPick(me.id);
    if (before !== input.variantId) {
      await store.setPick(me.id, trip.id, input.variantId);
      await store.logEvent({
        name: "option_picked",
        trip_id: trip.id,
        inviter_id: link.created_by,
        participant_id: me.id,
        properties: { variant_id: input.variantId, from: before, via: "trip" },
      });
    }
    return { status: 200, body: { myPick: input.variantId } };
  }

  // Which option this call is about. On a whole-trip link, view and join open
  // on the one asked for, else this friend's pick, else the first; feedback
  // must say which option it is for.
  const asked = input.variantId;
  let option: LinkOption | undefined;
  if (asked !== undefined) {
    option = options.find(o => o.variantId === asked);
    if (!option) return fail(404, "option_not_found");
  } else if (!wholeTrip) {
    option = options[0];
  } else if (input.action === "view" || input.action === "join") {
    const me = input.action === "view" ? await findParticipant() : null;
    const pick = me ? await store.getPick(me.id) : null;
    option = options.find(o => o.variantId === pick) ?? options[0];
  } else {
    return fail(400, "option_required");
  }
  const { variantId, versions, current } = option;
  // Instrumentation says which link a friend came in by.
  const via = wholeTrip ? { via: "trip" } : {};

  // The plan itself is only for people who have said who they are: until
  // this device has joined with a first name, view returns the header (whose
  // trip, where, when) and nothing of the itinerary.
  const planFor = async (shown: TripVersionRow, me: Pick<ParticipantRow, "id" | "display_name">) => ({
    trip: {
      ...header(),
      preferences: publicPreferences(trip.preferences),
    },
    // A whole-trip link: every option, to compare and pick between, with
    // whether this friend has weighed in on each and which they'd pick. Their
    // own feedback only, as everywhere here.
    ...(wholeTrip ? { options: await optionsFor(me.id) } : {}),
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

  async function optionsFor(participantId: string) {
    const pick = await store.getPick(participantId);
    return {
      active: variantId,
      myPick: options.some(o => o.variantId === pick) ? pick : null,
      list: await Promise.all(options.map(async o => ({
        id: o.variantId,
        ...optionLabel(trip.variants, o.variantId),
        versionNumber: o.current.version_number,
        itinerary: o.current.itinerary,
        weighedIn: !!(await store.getMyFeedback(participantId, o.current.id)).overall,
      }))),
    };
  }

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
        properties: { variant_id: variantId, ...via },
      });
    }
    // The plan comes back with the join, so the page needn't ask again (and
    // log a second open).
    return { status: 200, body: await planFor(current, row) };
  }

  if (input.action === "idea" || input.action === "idea_remove" || input.action === "ideas") {
    const me = await findParticipant();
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
          properties: { variant_id: variantId, ...via, kind: parsed.kind, stop_id: stopId, has_note: !!note },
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
    const me = await findParticipant();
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
        properties: { variant_id: variantId, ...via, sentiment, has_note: !!note, edit: !!before.overall },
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
        properties: { variant_id: variantId, ...via, count: rows.length, edit: before.vibes.length > 0 },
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
          properties: { variant_id: variantId, ...via, stop_id: input.stopId, reaction: input.reaction, edit: had },
        });
      }
    }

    return {
      status: 200,
      body: { mine: await mineFor(store, me.id, current), status: await statusFor(store, trip.id, current.id) },
    };
  }

  // view
  const me = await findParticipant();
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
    properties: { variant_id: variantId, ...via, device: deviceHash, joined: !!me },
  });

  if (!me) {
    return { status: 200, body: { trip: header(), version: null, versions: [], me: null } };
  }
  return { status: 200, body: await planFor(shown, me) };
}
