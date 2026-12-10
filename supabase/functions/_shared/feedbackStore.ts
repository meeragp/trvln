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
  variant_id: string;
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

export const EVENT_NAMES = [
  "trip_shared", "link_opened", "participant_joined", "overall_submitted",
  "vibe_submitted", "stop_reacted", "summary_viewed", "revision_requested",
  "change_accepted", "change_rejected", "version_published",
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

  getLiveLink(tripId: string, variantId: string): Promise<ShareLinkRow | null>;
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

    getLiveLink: (tripId, variantId) =>
      one(db.from("share_links").select("*").eq("trip_id", tripId).eq("variant_id", variantId)
        .is("revoked_at", null).maybeSingle()),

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
      const data = await one(db.from("trip_versions").insert(row).select("*").single());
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
