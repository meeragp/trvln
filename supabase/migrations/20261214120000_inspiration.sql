-- Inspiration ideas (P1): friends on a shared theme paste a TikTok, an
-- Instagram post, a Google Maps link, any other link, or a place's name, for
-- the whole trip or as an alternative to one stop. Revise with feedback treats
-- each as a possible swap or addition.
--
-- Like the other feedback tables: RLS on with no policies, so only the edge
-- functions (service role) read or write it. Friends never see each other's.

create table if not exists public.inspiration (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.saved_trips(id) on delete cascade,
  trip_version_id uuid not null references public.trip_versions(id) on delete cascade,
  participant_id uuid not null references public.participants(id) on delete cascade,
  stop_id text,                                 -- null: for the whole trip
  kind text not null check (kind in ('tiktok', 'instagram', 'maps', 'link', 'place')),
  url text check (url is null or char_length(url) <= 2048),
  place_name text check (place_name is null or char_length(place_name) <= 120),
  note text check (note is null or char_length(note) <= 300),
  extracted jsonb,                              -- caption, thumbnail, page title, what it shows
  place jsonb,                                  -- resolved: name, placeId, lat, lng, kind
  status text not null default 'pending' check (status in ('pending', 'ready', 'error')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (url is not null or place_name is not null)
);

create index if not exists inspiration_version_idx on public.inspiration (trip_version_id, participant_id);
create index if not exists inspiration_pending_idx on public.inspiration (trip_version_id) where status = 'pending';

alter table public.inspiration enable row level security;

-- events: allow inspiration_added. The original check was declared inline on
-- the column, so find it by what it checks rather than trusting its name.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.events'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%trip_shared%'
  loop
    execute format('alter table public.events drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.events add constraint events_name_check check (name in (
  'trip_shared', 'link_opened', 'participant_joined', 'overall_submitted',
  'vibe_submitted', 'stop_reacted', 'summary_viewed', 'revision_requested',
  'change_accepted', 'change_rejected', 'version_published',
  'inspiration_added'
));
