-- Group feedback on itineraries: share links, versions, participants, the
-- three kinds of feedback, revision proposals, and the event log.
--
-- Access model. Every table here has RLS on and NO policies, so anon and
-- authenticated get nothing and only the service role (edge functions) can
-- read or write. The privacy rules (an invitee never sees another invitee's
-- feedback; published revision reasons never name anyone) live in one place,
-- the edge functions under supabase/functions/{share-trip,trip-link,...}, and
-- are covered by tests in supabase/functions/_shared/*.test.ts.
--
-- A "trip" is a saved_trips row. One trip holds several theme variants, and
-- each variant is shared, versioned and reacted to on its own, so links and
-- versions are keyed by (trip_id, variant_id).
--
-- Safe to re-run, like the trip-shares migration before it.

-- ── share_links ──────────────────────────────────────────────────────────────
-- One live link per trip theme. Revoking stamps revoked_at; sharing again mints
-- a fresh token, so a revoked link stays dead.
create table if not exists public.share_links (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.saved_trips(id) on delete cascade,
  variant_id text not null,
  -- 32 hex chars from 128 random bits.
  token text not null unique check (token ~ '^[0-9a-f]{32}$'),
  -- Shown in the link preview and the invitee's header: "<name> wants your take."
  organizer_name text check (organizer_name is null or char_length(organizer_name) between 1 and 40),
  -- A Google place id for the cover photo. Only the id is stored: Google's
  -- terms allow keeping place ids but not the photos themselves, so the
  -- share-cover function fetches the photo when a preview asks for it.
  cover_place_id text,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index if not exists share_links_one_live_per_variant
  on public.share_links (trip_id, variant_id) where revoked_at is null;

alter table public.share_links enable row level security;

-- ── trip_versions ────────────────────────────────────────────────────────────
-- Snapshots of one theme's itinerary. v1 is taken when the theme is first
-- shared. Invitees only ever see published versions; feedback attaches to the
-- version it was given on.
create table if not exists public.trip_versions (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.saved_trips(id) on delete cascade,
  variant_id text not null,
  version_number integer not null check (version_number >= 1),
  -- ItineraryData with a stable id on every stop.
  itinerary jsonb not null,
  -- [{ change_type, summary, reason }]. Reasons cite feedback by count only.
  changelog jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'published', 'locked')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  published_at timestamptz,
  unique (trip_id, variant_id, version_number)
);

create unique index if not exists trip_versions_one_draft
  on public.trip_versions (trip_id, variant_id) where status = 'draft';

alter table public.trip_versions enable row level security;

-- ── participants ─────────────────────────────────────────────────────────────
-- An invitee: a first name and a device. The device token lives in the
-- invitee's browser; only its SHA-256 hash is stored. One participant per
-- device per trip, across the trip's themes.
create table if not exists public.participants (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.saved_trips(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  device_token_hash text not null check (device_token_hash ~ '^[0-9a-f]{64}$'),
  -- For linking an invitee to an account later. Unused in v1.
  user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (trip_id, device_token_hash)
);

alter table public.participants enable row level security;

-- ── feedback ─────────────────────────────────────────────────────────────────
-- One row per participant per version (per vibe, per stop). Editable until the
-- theme gets a newer published version; the edge function enforces that.
create table if not exists public.feedback_overall (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references public.participants(id) on delete cascade,
  trip_version_id uuid not null references public.trip_versions(id) on delete cascade,
  sentiment text not null check (sentiment in ('love', 'mostly_good', 'needs_changes')),
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (participant_id, trip_version_id)
);

create table if not exists public.feedback_vibe (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references public.participants(id) on delete cascade,
  trip_version_id uuid not null references public.trip_versions(id) on delete cascade,
  vibe_key text not null check (vibe_key in ('food', 'culture', 'outdoors', 'nightlife', 'downtime')),
  direction text not null check (direction in ('more', 'just_right', 'less')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (participant_id, trip_version_id, vibe_key)
);

create table if not exists public.feedback_stop (
  id uuid primary key default gen_random_uuid(),
  participant_id uuid not null references public.participants(id) on delete cascade,
  trip_version_id uuid not null references public.trip_versions(id) on delete cascade,
  stop_id text not null check (char_length(stop_id) between 1 and 40),
  reaction text not null check (reaction in ('love', 'fine', 'not_for_me')),
  reasons text[] not null default '{}'
    check (reasons <@ array['too_pricey', 'not_my_vibe', 'timing', 'been_there']::text[]),
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (participant_id, trip_version_id, stop_id)
);

create index if not exists feedback_overall_version_idx on public.feedback_overall (trip_version_id);
create index if not exists feedback_vibe_version_idx on public.feedback_vibe (trip_version_id);
create index if not exists feedback_stop_version_idx on public.feedback_stop (trip_version_id);

alter table public.feedback_overall enable row level security;
alter table public.feedback_vibe enable row level security;
alter table public.feedback_stop enable row level security;

-- ── feedback_summaries ───────────────────────────────────────────────────────
-- The organizer's AI summary, cached per version and regenerated only when the
-- feedback behind it changes (fingerprint).
create table if not exists public.feedback_summaries (
  id uuid primary key default gen_random_uuid(),
  trip_version_id uuid not null references public.trip_versions(id) on delete cascade,
  feedback_fingerprint text not null,
  summary jsonb not null,
  created_at timestamptz not null default now(),
  unique (trip_version_id, feedback_fingerprint)
);

alter table public.feedback_summaries enable row level security;

-- ── revision_proposals ───────────────────────────────────────────────────────
-- An AI-proposed diff against a version. changes[] items:
--   { id, type: swap|reorder|cut|add, stop_id, new_stop, position, reason,
--     feedback_refs: { overall: [ids], vibe: [ids], stop: [ids] },
--     checks: { travel, hours, booking }, decision: pending|accepted|rejected }
-- feedback_refs point at feedback rows (organizer-only); reasons never name
-- anyone, because they become the published changelog.
create table if not exists public.revision_proposals (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.saved_trips(id) on delete cascade,
  base_version_id uuid not null references public.trip_versions(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'published', 'discarded', 'superseded')),
  changes jsonb not null default '[]'::jsonb,
  book_ahead_diff jsonb,
  result_version_id uuid references public.trip_versions(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists revision_proposals_base_idx on public.revision_proposals (base_version_id);

alter table public.revision_proposals enable row level security;

-- ── events ───────────────────────────────────────────────────────────────────
-- Funnel instrumentation, written only by the edge functions. Keyed by trip,
-- version and inviter (the organizer who made the link).
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name in (
    'trip_shared', 'link_opened', 'participant_joined', 'overall_submitted',
    'vibe_submitted', 'stop_reacted', 'summary_viewed', 'revision_requested',
    'change_accepted', 'change_rejected', 'version_published'
  )),
  trip_id uuid not null references public.saved_trips(id) on delete cascade,
  trip_version_id uuid references public.trip_versions(id) on delete set null,
  version_number integer,
  inviter_id uuid references auth.users(id) on delete set null,
  participant_id uuid references public.participants(id) on delete set null,
  user_id uuid references auth.users(id) on delete set null,
  properties jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists events_trip_name_idx on public.events (trip_id, name);
create index if not exists events_created_at_idx on public.events (created_at desc);

alter table public.events enable row level security;

-- ── inspiration (P1: designed, not created) ─────────────────────────────────
-- Kept here so the next feature has a home that fits this schema:
--
-- create table public.inspiration (
--   id uuid primary key default gen_random_uuid(),
--   trip_id uuid not null references public.saved_trips(id) on delete cascade,
--   trip_version_id uuid references public.trip_versions(id) on delete set null,
--   participant_id uuid references public.participants(id) on delete cascade,
--   stop_id text,                      -- null: for the whole trip
--   kind text not null check (kind in ('tiktok', 'instagram', 'place', 'url')),
--   url text,
--   place_name text,
--   extracted jsonb,                   -- extract-social-video / analyze-inspiration output
--   status text not null default 'pending' check (status in ('pending', 'ready', 'error')),
--   created_at timestamptz not null default now()
-- );
