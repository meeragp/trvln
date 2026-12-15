-- Whole-trip feedback links: the organizer shares every option of a trip at
-- once, and friends compare them, pick a favorite and weigh in on each.
--
-- A whole-trip link is a share_links row with no variant_id. It needs no
-- versions of its own: each option keeps its own trip_versions, and feedback
-- given through the whole-trip link lands on the option's current version,
-- exactly as through that option's own link. So the organizer's per-option
-- view (trip-feedback) sees everyone, whichever link they came in by.
--
-- Safe to re-run, like the migrations before it.

-- ── share_links: variant_id null means "the whole trip" ─────────────────────
alter table public.share_links alter column variant_id drop not null;

-- One live whole-trip link per trip (the per-option index already allows any
-- number of null variant_ids, since nulls never collide in a unique index).
create unique index if not exists share_links_one_live_per_trip
  on public.share_links (trip_id) where revoked_at is null and variant_id is null;

-- ── trip_picks ───────────────────────────────────────────────────────────────
-- Which option a friend would pick. One per participant (a participant is
-- already one device on one trip). Like the other feedback tables: RLS on
-- with no policies, so only the edge functions read or write it, and only
-- the organizer ever sees anyone's pick but their own.
create table if not exists public.trip_picks (
  participant_id uuid primary key references public.participants(id) on delete cascade,
  trip_id uuid not null references public.saved_trips(id) on delete cascade,
  variant_id text not null check (char_length(variant_id) between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists trip_picks_trip_idx on public.trip_picks (trip_id);

alter table public.trip_picks enable row level security;

-- ── events: allow option_picked ──────────────────────────────────────────────
alter table public.events drop constraint if exists events_name_check;
alter table public.events add constraint events_name_check check (name in (
  'trip_shared', 'link_opened', 'participant_joined', 'overall_submitted',
  'vibe_submitted', 'stop_reacted', 'summary_viewed', 'revision_requested',
  'change_accepted', 'change_rejected', 'version_published',
  'inspiration_added', 'option_picked'
));
