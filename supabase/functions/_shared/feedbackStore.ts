// Data access for group feedback. The handlers (shareTrip.ts, tripLink.ts)
// depend on this interface only, so the privacy rules can be tested against
// the in-memory store in testing/memoryFeedbackStore.ts; production uses the
// Supabase-backed one below, built on the service-role client.
//
// No remote imports here (the client is passed in), so this module and its
// tests run anywhere.

export interface SavedTripRow {
  id: string;
  user_id: string;
  title: string;
  variants: unknown;
  preferences: unknown;
}

export interface ShareLinkRow {
  id: string;
  trip_id: string;
  /** The option this link shares; null for a whole-trip link (every option). */
  variant_id: string | null;
  token: string;
  organizer_name: string | null;
  cover_place_id: string | null;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
}

export type VersionStatus = "draft" | "published" | "locked";

export interface TripVersionRow {
  id: string;
  trip_id: string;
  variant_id: string;
  version_number: number;
  itinerary: unknown;
  changelog: unknown;
  status: VersionStatus;
  created_at: string;
  published_at: string | null;
}

export interface ParticipantRow {
  id: string;
  trip_id: string;
  display_name: string;
  device_token_hash: string;
  created_at: string;
  last_seen_at: string;
}

export type Sentiment = "love" | "mostly_good" | "needs_changes";
export type Reaction = "love" | "fine" | "not_for_me";
export type ReactionReason = "too_pricey" | "not_my_vibe" | "timing" | "been_there";

export interface OverallRow {
  participant_id: string;
  trip_version_id: string;
  sentiment: Sentiment;
  note: string | null;
  updated_at: string;
}

export interface VibeRow {
  participant_id: string;
  trip_version_id: string;
  vibe_key: string;
  direction: "more" | "just_right" | "less";
  updated_at: string;
}

export interface StopReactionRow {
  participant_id: string;
  trip_version_id: string;
  stop_id: string;
  reaction: Reaction;
  reasons: ReactionReason[];
  note: string | null;
  updated_at: string;
}

/** One participant's feedback on one version. */
export interface MyFeedback {
  overall: OverallRow | null;
  vibes: VibeRow[];
  stops: StopReactionRow[];
}

type Written<T> = Omit<T, "updated_at">;

export type IdeaStatus = "pending" | "ready" | "error";

/** A friend's idea: a link or a place's name, for the trip or one stop. Never shown to other friends. */
export interface InspirationRow {
  id: string;
  trip_id: string;
  trip_version_id: string;
  participant_id: string;
  stop_id: string | null;
  kind: "tiktok" | "instagram" | "maps" | "link" | "place";
  url: string | null;
  place_name: string | null;
  note: string | null;
  extracted: unknown;
  place: unknown;
  status: IdeaStatus;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export type NewIdea = Pick<InspirationRow, "trip_id" | "trip_version_id" | "participant_id" | "stop_id" | "kind" | "url" | "place_name" | "note">;
export type IdeaPatch = Partial<Pick<InspirationRow, "extracted" | "place" | "status" | "error">>;

export type ProposalStatus = "pending" | "published" | "discarded" | "superseded";

/** An AI revision of one version, and the organizer's decision on each change. */
export interface RevisionProposalRow {
  id: string;
  trip_id: string;
  base_version_id: string;
  status: ProposalStatus;
  changes: unknown;
  book_ahead_diff: unknown;
  result_version_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const EVENT_NAMES = [
  "trip_shared", "link_opened", "participant_joined", "overall_submitted",
  "vibe_submitted", "stop_reacted", "summary_viewed", "revision_requested",
  "change_accepted", "change_rejected", "version_published",
  "inspiration_added", "option_picked",
] as const;
export type EventName = typeof EVENT_NAMES[number];

export interface EventInput {
  name: EventName;
  trip_id: string;
  trip_version_id?: string | null;
  version_number?: number | null;
  inviter_id?: string | null;
  participant_id?: string | null;
  user_id?: string | null;
  properties?: Record<string, unknown>;
}

export interface FeedbackStore {
  getSavedTrip(id: string): Promise<SavedTripRow | null>;
  setSavedTripVariants(id: string, variants: unknown): Promise<void>;
  /** Turns off the trip's old all-themes link (saved_trips.share_token). */
  clearLegacyShareToken(tripId: string): Promise<void>;

  /** The live link for one option, or with a null variantId the trip's whole-trip link. */
  getLiveLink(tripId: string, variantId: string | null): Promise<ShareLinkRow | null>;
  getLiveLinkByToken(token: string): Promise<ShareLinkRow | null>;
  /** Inserts a live link, or returns the one a concurrent call just made. */
  insertLink(row: Omit<ShareLinkRow, "id" | "created_at" | "revoked_at">): Promise<ShareLinkRow>;
  updateLink(id: string, patch: Partial<Pick<ShareLinkRow, "organizer_name" | "cover_place_id">>): Promise<void>;
  revokeLink(id: string): Promise<void>;

  /** Every version of one theme, oldest first. */
  listVersions(tripId: string, variantId: string): Promise<TripVersionRow[]>;
  insertVersion(row: Omit<TripVersionRow, "id" | "created_at"> & { created_by?: string | null }): Promise<TripVersionRow>;

  findParticipant(tripId: string, deviceHash: string): Promise<ParticipantRow | null>;
  /** Inserts, or returns the participant a concurrent call just made for this device. */
  insertParticipant(row: Pick<ParticipantRow, "trip_id" | "display_name" | "device_token_hash">): Promise<{ row: ParticipantRow; created: boolean }>;
  updateParticipant(id: string, patch: Partial<Pick<ParticipantRow, "display_name" | "last_seen_at">>): Promise<void>;
  countParticipants(tripId: string): Promise<number>;

  getMyFeedback(participantId: string, versionId: string): Promise<MyFeedback>;
  upsertOverall(row: Written<OverallRow>): Promise<void>;
  /** Makes `rows` the participant's whole vibe check on the version. */
  replaceVibes(participantId: string, versionId: string, rows: Written<VibeRow>[]): Promise<void>;
  upsertStopReaction(row: Written<StopReactionRow>): Promise<void>;
  deleteStopReaction(participantId: string, versionId: string, stopId: string): Promise<void>;
  /** Who has given an overall take on the version, first to last. Names only. */
  listWeighedIn(versionId: string): Promise<{ participant_id: string; display_name: string }[]>;

  listParticipants(tripId: string): Promise<ParticipantRow[]>;
  listVersionFeedback(versionId: string): Promise<{
    overall: (OverallRow & { created_at: string })[];
    vibes: VibeRow[];
    stops: StopReactionRow[];
  }>;
  listLinkOpens(tripId: string): Promise<{ participant_id: string | null; properties: Record<string, unknown> }[]>;
  getSummary(versionId: string, fingerprint: string): Promise<unknown>;
  saveSummary(versionId: string, fingerprint: string, summary: unknown): Promise<void>;

  /** Inserts a pending proposal and marks the base version's other pending ones superseded. */
  insertProposal(row: Pick<RevisionProposalRow, "trip_id" | "base_version_id" | "changes" | "book_ahead_diff" | "created_by">): Promise<RevisionProposalRow>;
  /** The newest proposal on a version, whatever its status. */
  latestProposal(baseVersionId: string): Promise<RevisionProposalRow | null>;
  updateProposal(id: string, patch: Partial<Pick<RevisionProposalRow, "status" | "changes" | "book_ahead_diff" | "result_version_id">>): Promise<void>;

  /** Ideas: insertIdea, a friend's own (listMyIdeas), all of a version's (organizer only). */
  insertIdea(row: NewIdea): Promise<InspirationRow>;
  listMyIdeas(participantId: string, versionId: string): Promise<InspirationRow[]>;
  listVersionIdeas(versionId: string): Promise<InspirationRow[]>;
  updateIdea(id: string, patch: IdeaPatch): Promise<void>;
  /** Deletes only if the idea is this participant's; returns whether it did. */
  deleteMyIdea(participantId: string, id: string): Promise<boolean>;

  /** Which option a friend would pick (whole-trip links). Never shown to other friends. */
  getPick(participantId: string): Promise<string | null>;
  /** A null variantId takes the pick back. */
  setPick(participantId: string, tripId: string, variantId: string | null): Promise<void>;
  /** Every pick on the trip: the organizer's eyes only. */
  listPicks(tripId: string): Promise<{ participant_id: string; variant_id: string }[]>;

  logEvent(event: EventInput): Promise<void>;
}

// ── Supabase implementation ──────────────────────────────────────────────────

// The slice of supabase-js this needs, typed loosely so this file has no
// import of it (the functions pass their service-role client in).
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = { from: (table: string) => any };

const UNIQUE_VIOLATION = "23505";

async function one<T>(query: PromiseLike<{ data: T | null; error: { message: string; code?: string } | null }>): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

export function supabaseFeedbackStore(db: Client): FeedbackStore {
  const store: FeedbackStore = {
    getSavedTrip: id =>
      one(db.from("saved_trips").select("id, user_id, title, variants, preferences").eq("id", id).maybeSingle()),

    async setSavedTripVariants(id, variants) {
      const { error } = await db.from("saved_trips").update({ variants }).eq("id", id);
      if (error) throw new Error(error.message);
    },

    async clearLegacyShareToken(tripId) {
      const { error } = await db.from("saved_trips").update({ share_token: null }).eq("id", tripId);
      if (error) throw new Error(error.message);
    },

    getLiveLink: (tripId, variantId) => {
      const q = db.from("share_links").select("*").eq("trip_id", tripId);
      return one((variantId === null ? q.is("variant_id", null) : q.eq("variant_id", variantId))
        .is("revoked_at", null).maybeSingle());
    },

    getLiveLinkByToken: token =>
      one(db.from("share_links").select("*").eq("token", token).is("revoked_at", null).maybeSingle()),

    async insertLink(row) {
      const { data, error } = await db.from("share_links").insert(row).select("*").single();
      if (error?.code === UNIQUE_VIOLATION) {
        const existing = await store.getLiveLink(row.trip_id, row.variant_id);
        if (existing) return existing;
      }
      if (error) throw new Error(error.message);
      return data;
    },

    async updateLink(id, patch) {
      const { error } = await db.from("share_links").update(patch).eq("id", id);
      if (error) throw new Error(error.message);
    },

    async revokeLink(id) {
      const { error } = await db.from("share_links").update({ revoked_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error(error.message);
    },

    async listVersions(tripId, variantId) {
      const rows = await one(db.from("trip_versions").select("*").eq("trip_id", tripId).eq("variant_id", variantId)
        .order("version_number", { ascending: true }));
      return (rows ?? []) as TripVersionRow[];
    },

    async insertVersion(row) {
      const { data, error } = await db.from("trip_versions").insert(row).select("*").single();
      // Two opens of a whole-trip link can both snapshot an option that just
      // joined it: the second finds the first's version and uses that.
      if (error?.code === UNIQUE_VIOLATION) {
        const existing = await one(db.from("trip_versions").select("*").eq("trip_id", row.trip_id)
          .eq("variant_id", row.variant_id).eq("version_number", row.version_number).maybeSingle());
        if (existing) return existing as TripVersionRow;
      }
      if (error) throw new Error(error.message);
      return data as TripVersionRow;
    },

    findParticipant: (tripId, deviceHash) =>
      one(db.from("participants").select("*").eq("trip_id", tripId).eq("device_token_hash", deviceHash).maybeSingle()),

    async insertParticipant(row) {
      const { data, error } = await db.from("participants").insert(row).select("*").single();
      if (error?.code === UNIQUE_VIOLATION) {
        const existing = await store.findParticipant(row.trip_id, row.device_token_hash);
        if (existing) return { row: existing, created: false };
      }
      if (error) throw new Error(error.message);
      return { row: data, created: true };
    },

    async updateParticipant(id, patch) {
      const { error } = await db.from("participants").update(patch).eq("id", id);
      if (error) throw new Error(error.message);
    },

    async countParticipants(tripId) {
      const { count, error } = await db.from("participants").select("id", { count: "exact", head: true }).eq("trip_id", tripId);
      if (error) throw new Error(error.message);
      return count ?? 0;
    },

    async getMyFeedback(participantId, versionId) {
      const by = (table: string) =>
        db.from(table).select("*").eq("participant_id", participantId).eq("trip_version_id", versionId);
      const [overall, vibes, stops] = await Promise.all([
        one(by("feedback_overall").maybeSingle()),
        one(by("feedback_vibe")),
        one(by("feedback_stop")),
      ]);
      return {
        overall: (overall ?? null) as OverallRow | null,
        vibes: (vibes ?? []) as VibeRow[],
        stops: (stops ?? []) as StopReactionRow[],
      };
    },
    async upsertOverall(row) {
      const { error } = await db.from("feedback_overall")
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "participant_id,trip_version_id" });
      if (error) throw new Error(error.message);
    },
    async replaceVibes(participantId, versionId, rows) {
      const keep = rows.map(r => r.vibe_key);
      let del = db.from("feedback_vibe").delete().eq("participant_id", participantId).eq("trip_version_id", versionId);
      if (keep.length) del = del.not("vibe_key", "in", `(${keep.join(",")})`);
      const { error: delError } = await del;
      if (delError) throw new Error(delError.message);
      if (!rows.length) return;
      const now = new Date().toISOString();
      const { error } = await db.from("feedback_vibe")
        .upsert(rows.map(r => ({ ...r, updated_at: now })), { onConflict: "participant_id,trip_version_id,vibe_key" });
      if (error) throw new Error(error.message);
    },
    async upsertStopReaction(row) {
      const { error } = await db.from("feedback_stop")
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "participant_id,trip_version_id,stop_id" });
      if (error) throw new Error(error.message);
    },
    async deleteStopReaction(participantId, versionId, stopId) {
      const { error } = await db.from("feedback_stop").delete()
        .eq("participant_id", participantId).eq("trip_version_id", versionId).eq("stop_id", stopId);
      if (error) throw new Error(error.message);
    },
    async listWeighedIn(versionId) {
      const rows = await one(db.from("feedback_overall")
        .select("participant_id, created_at, participants(display_name)")
        .eq("trip_version_id", versionId)
        .order("created_at", { ascending: true }));
      return ((rows ?? []) as { participant_id: string; participants: { display_name: string } | null }[])
        .map(r => ({ participant_id: r.participant_id, display_name: r.participants?.display_name ?? "" }));
    },
    async listParticipants(tripId) {
      const rows = await one(db.from("participants").select("*").eq("trip_id", tripId).order("created_at", { ascending: true }));
      return (rows ?? []) as ParticipantRow[];
    },
    async listVersionFeedback(versionId) {
      const all = (table: string) => one(db.from(table).select("*").eq("trip_version_id", versionId).order("created_at", { ascending: true }));
      const [overall, vibes, stops] = await Promise.all([all("feedback_overall"), all("feedback_vibe"), all("feedback_stop")]);
      return {
        overall: (overall ?? []) as (OverallRow & { created_at: string })[],
        vibes: (vibes ?? []) as VibeRow[],
        stops: (stops ?? []) as StopReactionRow[],
      };
    },
    async listLinkOpens(tripId) {
      const rows = await one(db.from("events").select("participant_id, properties")
        .eq("trip_id", tripId).eq("name", "link_opened")
        .order("created_at", { ascending: false }).limit(5000));
      return (rows ?? []) as { participant_id: string | null; properties: Record<string, unknown> }[];
    },
    async getSummary(versionId, fingerprint) {
      const row = await one(db.from("feedback_summaries").select("summary")
        .eq("trip_version_id", versionId).eq("feedback_fingerprint", fingerprint).maybeSingle()) as { summary: unknown } | null;
      return row?.summary ?? null;
    },
    async saveSummary(versionId, fingerprint, summary) {
      const { error } = await db.from("feedback_summaries")
        .upsert({ trip_version_id: versionId, feedback_fingerprint: fingerprint, summary }, { onConflict: "trip_version_id,feedback_fingerprint", ignoreDuplicates: true });
      if (error) throw new Error(error.message);
    },
    async insertProposal(row) {
      const { error: supersedeError } = await db.from("revision_proposals")
        .update({ status: "superseded", updated_at: new Date().toISOString() })
        .eq("base_version_id", row.base_version_id).eq("status", "pending");
      if (supersedeError) throw new Error(supersedeError.message);
      const data = await one(db.from("revision_proposals").insert(row).select("*").single());
      return data as RevisionProposalRow;
    },
    async latestProposal(baseVersionId) {
      const row = await one(db.from("revision_proposals").select("*").eq("base_version_id", baseVersionId)
        .order("created_at", { ascending: false }).limit(1).maybeSingle());
      return (row ?? null) as RevisionProposalRow | null;
    },
    async updateProposal(id, patch) {
      const { error } = await db.from("revision_proposals").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error(error.message);
    },
    async insertIdea(row) {
      const data = await one(db.from("inspiration").insert(row).select("*").single());
      return data as InspirationRow;
    },
    async listMyIdeas(participantId, versionId) {
      const rows = await one(db.from("inspiration").select("*")
        .eq("participant_id", participantId).eq("trip_version_id", versionId).order("created_at", { ascending: true }));
      return (rows ?? []) as InspirationRow[];
    },
    async listVersionIdeas(versionId) {
      const rows = await one(db.from("inspiration").select("*").eq("trip_version_id", versionId).order("created_at", { ascending: true }));
      return (rows ?? []) as InspirationRow[];
    },
    async updateIdea(id, patch) {
      const { error } = await db.from("inspiration").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error(error.message);
    },
    async deleteMyIdea(participantId, id) {
      const rows = await one(db.from("inspiration").delete().eq("id", id).eq("participant_id", participantId).select("id"));
      return ((rows ?? []) as unknown[]).length > 0;
    },
    async getPick(participantId) {
      const row = await one(db.from("trip_picks").select("variant_id").eq("participant_id", participantId).maybeSingle()) as { variant_id: string } | null;
      return row?.variant_id ?? null;
    },
    async setPick(participantId, tripId, variantId) {
      const { error } = variantId === null
        ? await db.from("trip_picks").delete().eq("participant_id", participantId)
        : await db.from("trip_picks").upsert(
          { participant_id: participantId, trip_id: tripId, variant_id: variantId, updated_at: new Date().toISOString() },
          { onConflict: "participant_id" },
        );
      if (error) throw new Error(error.message);
    },
    async listPicks(tripId) {
      const rows = await one(db.from("trip_picks").select("participant_id, variant_id").eq("trip_id", tripId)
        .order("updated_at", { ascending: true }));
      return (rows ?? []) as { participant_id: string; variant_id: string }[];
    },
    // Instrumentation must never break the action it records.
    async logEvent(event) {
      try {
        const { error } = await db.from("events").insert({ properties: {}, ...event });
        if (error) console.error(`[events] ${event.name} not logged: ${error.message}`);
      } catch (e) {
        console.error(`[events] ${event.name} not logged:`, e instanceof Error ? e.message : e);
      }
    },
  };
  return store;
}
