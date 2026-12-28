// The organizer's side of group feedback (the trip-feedback function): who
// has opened the theme's link, who has weighed in, every piece of feedback
// with its author, and an AI summary of it.
//
// PRIVACY: everything here is for the trip's owner only (rule 1). Every
// action checks ownership first; anyone else gets the same 404 as a trip that
// doesn't exist.

import type { FeedbackStore, InspirationRow, OverallRow, RevisionProposalRow, TripVersionRow } from "./feedbackStore.ts";
import { cleanSummary, feedbackFingerprint, type FeedbackSummary, type SummaryPerson, summaryPrompt } from "./feedbackSummary.ts";
import {
  applyChanges, bookAheadDiff, checkNames, cleanRevision, feedbackRefs, publicChangelog, revisionPrompt,
  type RevisionChange,
} from "./revision.ts";
import { applyPlanPatch, buildPlanSync, planChanges, type PlanPatch, type PlanSyncRequest, reconcilePlan } from "./planSync.ts";
import { checkRevision, type LookupPlace } from "./revisionChecks.ts";
import { ideaExtract, ideaPlace, ideaSourceText, runIdea, toSummaryIdea, type IdeaDeps } from "./inspiration.ts";
import { latestPublished, type HandlerResult } from "./shareTrip.ts";
import { tripHeadline } from "./shareLink.ts";
import { publicChangelog as changelogView, tripDestination } from "./tripLink.ts";
import { ensureStopIds, listStops, type StopRef } from "./stopIds.ts";
import { vibeSections } from "./vibeSections.ts";

type Target = { tripId: string; variantId: string };
export type OrganizerFeedbackInput =
  | ({ action: "get"; version?: number } & Target)
  | ({ action: "summary"; version?: number } & Target)
  | ({ action: "revise" } & Target)
  | ({ action: "decide"; proposalId: string; changeId?: string; all?: boolean; decision: "accepted" | "rejected" | null } & Target)
  | ({ action: "publish"; proposalId: string } & Target);

/** Calls the model; returns its raw tool input (checked here) and the model that answered. */
export type Summarize = (prompt: { system: string; user: string }) => Promise<{ raw: unknown; model: string }>;

export interface OrganizerFeedbackDeps {
  store: FeedbackStore;
  summarize?: Summarize;
  /** The revision model call: same contract as `summarize`, a different tool. */
  revise?: Summarize;
  lookupPlace?: LookupPlace;
  /** Reads friends' ideas that are still pending before a revision. */
  ideas?: IdeaDeps;
  /** Corrects the text around stops a published revision changed. Null leaves it as it is. */
  syncPlan?: (request: PlanSyncRequest) => Promise<PlanPatch | null>;
  now?: () => Date;
}

/** How long a revise waits for pending ideas before going ahead with them as pasted. */
export const IDEA_WAIT_MS = 25_000;

const fail = (status: number, error: string): HandlerResult => ({ status, body: { error } });

const published = (versions: TripVersionRow[]) =>
  versions.filter(v => v.status === "published" || v.status === "locked");

async function load(deps: OrganizerFeedbackDeps, userId: string | null, input: OrganizerFeedbackInput) {
  if (!userId) return { error: fail(401, "sign_in_required") };
  const trip = await deps.store.getSavedTrip(input.tripId);
  if (!trip || trip.user_id !== userId) return { error: fail(404, "trip_not_found") };
  const versions = published(await deps.store.listVersions(trip.id, input.variantId));
  const current = latestPublished(versions);
  if (!current) return { error: fail(404, "not_shared") };
  const version = "version" in input ? input.version : undefined;
  const shown = version === undefined ? current : versions.find(v => v.version_number === version);
  if (!shown) return { error: fail(404, "version_not_found") };

  const [participants, feedback, opens, themeLink, tripLink, ideaRows, pickRows] = await Promise.all([
    deps.store.listParticipants(trip.id),
    deps.store.listVersionFeedback(shown.id),
    deps.store.listLinkOpens(trip.id),
    deps.store.getLiveLink(trip.id, input.variantId),
    deps.store.getLiveLink(trip.id, null),
    deps.store.listVersionIdeas(shown.id),
    deps.store.listPicks(trip.id),
  ]);
  // The theme may have been shared on its own, as part of the whole trip, or both.
  const link = themeLink ?? tripLink;
  const stops = listStops(shown.itinerary);

  // Everyone with something on this version, then everyone else who joined,
  // in the order they joined.
  const people: (SummaryPerson & { id: string; joinedAt: string; lastSeenAt: string; overall: OverallRow | null })[] = participants.map(p => ({
    id: p.id,
    name: p.display_name,
    joinedAt: p.created_at,
    lastSeenAt: p.last_seen_at,
    overall: feedback.overall.find(o => o.participant_id === p.id) ?? null,
    vibes: feedback.vibes.filter(v => v.participant_id === p.id),
    stops: feedback.stops.filter(r => r.participant_id === p.id),
    ideas: ideaRows.filter(i => i.participant_id === p.id).map(toSummaryIdea),
  }));

  const themeOpens = opens.filter(o => o.properties?.variant_id === input.variantId);
  const openedDevices = new Set(themeOpens.map(o => o.properties?.device).filter(d => typeof d === "string"));
  const openedBy = new Set(themeOpens.map(o => o.participant_id).filter((x): x is string => !!x));

  // Which option each friend would pick (whole-trip links), by name, for
  // every option of the trip: the organizer weighs this theme against the rest.
  const nameOf = new Map(participants.map(p => [p.id, p.display_name]));
  const picks: { variantId: string; names: string[] }[] = [];
  for (const r of pickRows) {
    const name = nameOf.get(r.participant_id);
    if (!name) continue;
    const entry = picks.find(p => p.variantId === r.variant_id) ?? picks[picks.push({ variantId: r.variant_id, names: [] }) - 1];
    entry.names.push(name);
  }

  return { trip, versions, current, shown, people, stops, link, openedDevices, openedBy, ideaRows, picks };
}

type Loaded = Exclude<Awaited<ReturnType<typeof load>>, { error: HandlerResult }>;

function tallies({ people, stops, shown }: Loaded) {
  const sentiments = { love: 0, mostly_good: 0, needs_changes: 0 };
  for (const p of people) if (p.overall) sentiments[p.overall.sentiment]++;

  const sections = vibeSections(shown.itinerary);
  const vibes = sections.map(({ key }) => {
    const t = { key, more: 0, just_right: 0, less: 0 };
    for (const p of people) for (const v of p.vibes) if (v.vibe_key === key) t[v.direction]++;
    return t;
  });

  const byStop = new Map(stops.map(s => [s.id, s]));
  const stopTallies = new Map<string, {
    stopId: string; name: string; dayNumber: number; periodLabel: string;
    love: string[]; fine: string[]; notForMe: string[]; reasons: Record<string, number>;
  }>();
  for (const p of people) {
    for (const r of p.stops) {
      const stop = byStop.get(r.stop_id);
      if (!stop) continue;
      const t = stopTallies.get(r.stop_id) ?? {
        stopId: r.stop_id, name: stop.name, dayNumber: stop.dayNumber, periodLabel: stop.periodLabel,
        love: [], fine: [], notForMe: [], reasons: {},
      };
      (r.reaction === "love" ? t.love : r.reaction === "fine" ? t.fine : t.notForMe).push(p.name);
      for (const reason of r.reasons) t.reasons[reason] = (t.reasons[reason] ?? 0) + 1;
      stopTallies.set(r.stop_id, t);
    }
  }
  // Most contested first, then most loved.
  const stopList = [...stopTallies.values()].sort((a, b) =>
    b.notForMe.length - a.notForMe.length || b.love.length - a.love.length || a.dayNumber - b.dayNumber);

  return { sentiments, vibes, stops: stopList };
}

const hasAnything = (p: SummaryPerson) => !!p.overall || p.vibes.length > 0 || p.stops.length > 0 || (p.ideas?.length ?? 0) > 0;

/** An idea as the organizer sees it: with who sent it (rule 1: the organizer sees names). */
function ideaView(row: InspirationRow, people: { id: string; name: string }[], stops: StopRef[]) {
  const place = ideaPlace(row);
  const ex = ideaExtract(row);
  const stop = row.stop_id ? stops.find(s => s.id === row.stop_id) : null;
  return {
    id: row.id,
    by: people.find(p => p.id === row.participant_id)?.name ?? "",
    source: row.kind,
    sourceText: ideaSourceText(row.kind),
    url: row.url,
    label: toSummaryIdea(row).label,
    note: row.note,
    status: row.status,
    summary: typeof ex.summary === "string" ? ex.summary : null,
    thumbnailUrl: typeof ex.thumbnailUrl === "string" && /^https:\/\//.test(ex.thumbnailUrl) ? ex.thumbnailUrl : null,
    place: place ? { name: place.name, kind: place.kind ?? null, lat: place.lat ?? null, lng: place.lng ?? null } : null,
    stop: stop ? { id: stop.id, name: stop.name, dayNumber: stop.dayNumber } : row.stop_id ? { id: row.stop_id, name: null, dayNumber: null } : null,
    at: row.created_at,
  };
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The theme's itinerary as the organizer has it now (it may have edits the link doesn't show yet). */
function workingCopy(trip: { variants: unknown }, variantId: string, fallback: unknown) {
  const variants = Array.isArray(trip.variants) ? trip.variants : [];
  const index = variants.findIndex(v => isObj(v) && v.id === variantId);
  const data = index >= 0 && isObj(variants[index]) ? (variants[index] as Json).structuredData : null;
  const itinerary = isObj(data) && Array.isArray(data.days) && data.days.length ? data : fallback;
  return { index, itinerary: ensureStopIds(itinerary).itinerary };
}

/** How many are going, or null when it was never said. */
function headCountOf(preferences: unknown): number | null {
  if (!isObj(preferences)) return null;
  const { travelers, groupSize } = preferences;
  if (travelers === "solo") return 1;
  if (travelers === "couple") return 2;
  return typeof travelers === "string" && travelers && typeof groupSize === "number" && groupSize > 0 ? groupSize : null;
}

/** Same stops in the same places, and the same book-ahead list. */
const planShape = (itinerary: unknown) => JSON.stringify({
  stops: listStops(itinerary).map(s => [s.id, s.name, s.dayNumber, s.periodLabel]),
  book: isObj(itinerary) && Array.isArray(itinerary.bookingChecklist)
    ? itinerary.bookingChecklist.map(b => (isObj(b) ? b.item : null)) : [],
});

/** A proposal for the organizer: each change with the feedback behind it, names included (rule 1). */
function proposalView(row: RevisionProposalRow, people: SummaryPerson[], stops: StopRef[]) {
  const refs = feedbackRefs(people, stops);
  const changes = (Array.isArray(row.changes) ? row.changes : []) as RevisionChange[];
  return {
    id: row.id,
    status: row.status,
    createdAt: row.created_at,
    changes: changes.map(c => ({
      ...c,
      refs: c.refs.map(r => {
        const now = refs.get(r.key);
        return { key: r.key, count: r.count, label: now?.label ?? r.key, names: now?.names ?? [] };
      }),
    })),
  };
}

/** A reason that can't name anyone: the fallback when one does. */
const countReason = (c: RevisionChange) => {
  const n = Math.max(1, ...c.refs.map(r => r.count));
  return `Based on feedback from ${n} ${n === 1 ? "person" : "people"}.`;
};

export async function handleOrganizerFeedback(
  deps: OrganizerFeedbackDeps,
  userId: string | null,
  input: OrganizerFeedbackInput,
): Promise<HandlerResult> {
  let loaded = await load(deps, userId, input);
  if ("error" in loaded) return loaded.error!;

  // Before a revision, finish reading any idea still pending (its background
  // run may have been dropped), for up to IDEA_WAIT_MS; the rest go in as pasted.
  const pendingIdeas = loaded.ideaRows.filter(i => i.status === "pending");
  if (input.action === "revise" && deps.ideas && pendingIdeas.length) {
    const destination = tripDestination(loaded.trip.preferences, loaded.current.itinerary);
    const runs = Promise.all(pendingIdeas.map(row => runIdea(deps.store, row, destination, deps.ideas!)));
    await Promise.race([runs, new Promise(resolve => setTimeout(resolve, IDEA_WAIT_MS))]);
    const again = await load(deps, userId, input);
    if ("error" in again) return again.error!;
    loaded = again;
  }
  const { trip, versions, current, shown, people, stops, link, openedDevices, openedBy, ideaRows, picks } = loaded;
  const withFeedback = people.filter(hasAnything);
  const fingerprint = await feedbackFingerprint(withFeedback);

  if (input.action === "revise" || input.action === "decide" || input.action === "publish") {
    return await revision(deps, userId!, input, loaded, withFeedback);
  }

  if (input.action === "summary") {
    if (!withFeedback.length) return { status: 200, body: { summary: null, reason: "no_feedback" } };
    let summary = await deps.store.getSummary(shown.id, fingerprint) as FeedbackSummary | null;
    if (!summary) {
      if (!deps.summarize) return fail(503, "summary_unavailable");
      const { title } = tripHeadline(trip.title, trip.preferences, shown.itinerary);
      const prompt = summaryPrompt(title, link?.organizer_name ?? null, withFeedback, stops);
      const names = withFeedback.map(p => p.name);
      // One retry for an answer that didn't fit the shape.
      for (let attempt = 0; attempt < 2 && !summary; attempt++) {
        const { raw } = await deps.summarize(prompt);
        summary = cleanSummary(raw, names);
      }
      if (!summary) return fail(502, "summary_failed");
      await deps.store.saveSummary(shown.id, fingerprint, summary);
    }
    await deps.store.logEvent({
      name: "summary_viewed",
      trip_id: trip.id,
      trip_version_id: shown.id,
      version_number: shown.version_number,
      inviter_id: trip.user_id,
      user_id: userId,
      properties: { variant_id: input.variantId, people: withFeedback.length },
    });
    return { status: 200, body: { summary } };
  }

  // get
  const cached = withFeedback.length ? await deps.store.getSummary(shown.id, fingerprint) : null;
  const pending = shown.id === current.id ? await deps.store.latestProposal(current.id) : null;
  return {
    status: 200,
    body: {
      version: {
        number: shown.version_number,
        isCurrent: shown.id === current.id,
        publishedAt: shown.published_at,
        // What this version changed from the one before (empty for the first).
        changelog: changelogView(shown.changelog),
      },
      versions: versions.map(v => ({ number: v.version_number, publishedAt: v.published_at })),
      linkToken: link?.token ?? null,
      counts: {
        opened: openedDevices.size,
        joined: people.length,
        weighedIn: people.filter(p => p.overall).length,
      },
      people: people.map(p => ({
        name: p.name,
        joinedAt: p.joinedAt,
        lastSeenAt: p.lastSeenAt,
        openedThisTheme: openedBy.has(p.id) || hasAnything(p),
        overall: p.overall ? { sentiment: p.overall.sentiment, note: p.overall.note, at: p.overall.updated_at } : null,
        vibes: Object.fromEntries(p.vibes.map(v => [v.vibe_key, v.direction])),
        stops: p.stops
          .map(r => {
            const stop = stops.find(s => s.id === r.stop_id);
            return stop && {
              stopId: r.stop_id, name: stop.name, dayNumber: stop.dayNumber,
              reaction: r.reaction, reasons: r.reasons, note: r.note,
            };
          })
          .filter(Boolean),
      })),
      tallies: tallies(loaded),
      ideas: ideaRows.map(r => ideaView(r, people, stops)),
      // Who would pick which option, when friends compared the whole trip.
      picks,
      summary: cached ?? null,
      hasFeedback: withFeedback.length > 0,
      proposal: pending?.status === "pending" ? proposalView(pending, withFeedback, stops) : null,
    },
  };
}

async function revision(
  deps: OrganizerFeedbackDeps,
  userId: string,
  input: Extract<OrganizerFeedbackInput, { action: "revise" | "decide" | "publish" }>,
  loaded: Loaded,
  withFeedback: Loaded["people"],
): Promise<HandlerResult> {
  const { store } = deps;
  const { trip, current, stops, link, people } = loaded;
  const event = {
    trip_id: trip.id,
    trip_version_id: current.id,
    version_number: current.version_number,
    inviter_id: trip.user_id,
    user_id: userId,
  };
  const names = people.map(p => p.name);
  const working = workingCopy(trip, input.variantId, current.itinerary);
  const destination = isObj(working.itinerary) && isObj(working.itinerary.summary) && typeof working.itinerary.summary.destination === "string"
    ? working.itinerary.summary.destination : "";

  if (input.action === "revise") {
    if (!withFeedback.length) return fail(409, "no_feedback");
    if (!deps.revise) return fail(503, "revision_unavailable");
    const { title, dates } = tripHeadline(trip.title, trip.preferences, working.itinerary);
    const refs = feedbackRefs(withFeedback, stops);
    const base = { tripTitle: title, dates, organizer: link?.organizer_name ?? null, itinerary: working.itinerary, people: withFeedback, stops };
    const exempt = [destination, title];

    // Up to two tries: again if the answer was unusable or named someone.
    let changes: RevisionChange[] | null = null;
    let retryNote: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { raw } = await deps.revise(revisionPrompt({ ...base, retryNote }));
      if (!isObj(raw) || !Array.isArray(raw.changes)) {
        retryNote = "Your last answer didn't come through. Call the tool once with a `changes` list.";
        continue;
      }
      const cleaned = cleanRevision(raw, working.itinerary, refs);
      const named = checkNames(cleaned, names, exempt);
      changes = cleaned.filter(c => !named.includes(c.id));
      if (!named.length) break;
      // Rule 3: reject, regenerate once, then drop whatever still names someone.
      retryNote = "Your last answer named a person in a reason or description. Cite feedback by count only and never name anyone.";
      console.warn(`[revision] ${named.length} change(s) named a participant; ${attempt === 0 ? "regenerating" : "dropped"}`);
    }
    if (!changes) return fail(502, "revision_failed");
    changes.forEach((c, i) => { c.id = `c${i + 1}`; });

    const startDate = isObj(trip.preferences) && typeof trip.preferences.startDate === "string" ? trip.preferences.startDate : null;
    await checkRevision(working.itinerary, changes, { lookupPlace: deps.lookupPlace, startDate, destination });

    await store.logEvent({
      ...event, name: "revision_requested",
      properties: { variant_id: input.variantId, changes: changes.length, people: withFeedback.length },
    });
    if (!changes.length) return { status: 200, body: { proposal: null, reason: "no_changes" } };
    const row = await store.insertProposal({
      trip_id: trip.id, base_version_id: current.id, changes, book_ahead_diff: null, created_by: userId,
    });
    return { status: 200, body: { proposal: proposalView(row, withFeedback, stops) } };
  }

  const row = await store.latestProposal(current.id);
  if (!row || row.id !== input.proposalId || row.status !== "pending") return fail(409, "proposal_stale");
  const changes = (Array.isArray(row.changes) ? row.changes : []) as RevisionChange[];

  if (input.action === "decide") {
    const targets = input.all ? changes : changes.filter(c => c.id === input.changeId);
    if (!targets.length) return fail(404, "change_not_found");
    for (const c of targets) {
      if (c.decision === input.decision) continue;
      c.decision = input.decision;
      if (input.decision) {
        await store.logEvent({
          ...event, name: input.decision === "accepted" ? "change_accepted" : "change_rejected",
          properties: { variant_id: input.variantId, proposal_id: row.id, change_id: c.id, change_type: c.type, bulk: !!input.all },
        });
      }
    }
    await store.updateProposal(row.id, { changes });
    return { status: 200, body: { proposal: proposalView({ ...row, changes }, withFeedback, stops) } };
  }

  // publish
  const accepted = changes.filter(c => c.decision === "accepted");
  if (!accepted.length) return fail(409, "nothing_accepted");
  // Rule 3, again at the door: someone may have joined since the proposal.
  for (const id of checkNames(accepted, names, [destination])) {
    const c = accepted.find(x => x.id === id)!;
    c.reason = countReason(c);
  }
  const stillNamed = new Set(checkNames(accepted, names, [destination]));
  const { itinerary: revised, applied, skipped } = applyChanges(working.itinerary, accepted.filter(c => !stillNamed.has(c.id)));
  if (!applied.length) return fail(409, "nothing_to_apply");

  // The highlights, day titles, notes, bookings and budget follow the stops
  // before anyone sees the new version.
  let itinerary = reconcilePlan(working.itinerary, revised, { headCount: headCountOf(trip.preferences) });
  if (deps.syncPlan) {
    const request = buildPlanSync(itinerary, planChanges(working.itinerary, revised));
    const patch = request.changes.length ? await deps.syncPlan(request).catch(() => null) : null;
    if (patch) itinerary = applyPlanPatch(itinerary, request, patch);
  }

  const changelog: Record<string, unknown>[] = publicChangelog(applied);
  if (planShape(working.itinerary) !== planShape(current.itinerary)) {
    changelog.push({
      change_type: "edit",
      summary: `Other updates from ${link?.organizer_name ?? "the organizer"}`,
      reason: "",
      stop_id: null,
    });
  }
  const now = (deps.now ?? (() => new Date()))().toISOString();
  const next = await store.insertVersion({
    trip_id: trip.id,
    variant_id: input.variantId,
    version_number: current.version_number + 1,
    itinerary,
    changelog,
    status: "published",
    published_at: now,
    created_by: userId,
  });
  const diff = bookAheadDiff(working.itinerary, itinerary);
  await store.updateProposal(row.id, { status: "published", result_version_id: next.id, changes, book_ahead_diff: diff });
  if (working.index >= 0) {
    const variants = [...(trip.variants as unknown[])];
    variants[working.index] = { ...(variants[working.index] as Json), structuredData: itinerary };
    await store.setSavedTripVariants(trip.id, variants);
  }
  await store.logEvent({
    ...event,
    trip_version_id: next.id,
    version_number: next.version_number,
    name: "version_published",
    properties: { variant_id: input.variantId, from_version: current.version_number, proposal_id: row.id, changes: applied.length },
  });
  return {
    status: 200,
    body: {
      versionNumber: next.version_number,
      itinerary,
      changelog,
      bookAhead: diff,
      skipped: [...skipped, ...stillNamed],
    },
  };
}
