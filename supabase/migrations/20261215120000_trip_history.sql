-- Trip history: every trip a signed-in user generates gets a saved_trips row,
-- not only the ones they tap Save on. Save becomes a bookmark on that row.
--
--   saved     true when the user bookmarked it (every row before this
--             migration was an explicit save, hence the default). Trips
--             recorded automatically go in with false and show under History.
--   opened_at when the user last opened the trip from Your trips (null until
--             they do; the list falls back to when it was made).
--   batch_id  the generation batch the trip came from, so one generation is
--             one row however many times it is recorded or saved (a reload,
--             or Save racing the automatic record, used to make duplicates).
--
-- Safe to re-run, like the migrations before it.

alter table public.saved_trips add column if not exists saved boolean not null default true;
alter table public.saved_trips add column if not exists batch_id text;
alter table public.saved_trips add column if not exists opened_at timestamptz;

-- Plain (not partial) so PostgREST upserts can name it; NULLs stay distinct,
-- so older rows without a batch are unaffected.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'saved_trips_user_batch_key'
  ) then
    alter table public.saved_trips
      add constraint saved_trips_user_batch_key unique (user_id, batch_id);
  end if;
end;
$$;

create index if not exists saved_trips_user_created_idx
  on public.saved_trips (user_id, created_at desc);

-- ── list_my_trips ────────────────────────────────────────────────────────────
-- The trips page in one call: each of the caller's trips with its options'
-- names and photos (not the itineraries, which are fetched when a trip is
-- opened) and who it was shared with. Participants and feedback are
-- service-role-only tables, so this reads them as definer, and only for trips
-- the caller owns. Names are the first names friends gave when they joined;
-- nothing else about them leaves.
--
-- share_status:
--   'live'  a link is on (a feedback link for a theme, or the old all-themes link)
--   'off'   it was shared once, and every link has since been turned off
--   null    never shared
create or replace function public.list_my_trips()
returns table (
  id uuid,
  title text,
  created_at timestamptz,
  opened_at timestamptz,
  saved boolean,
  share_token text,
  themes jsonb,
  share_status text,
  people jsonb,
  last_reply_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    t.id,
    t.title,
    t.created_at,
    t.opened_at,
    t.saved,
    t.share_token,
    coalesce((
      -- Enough of each option for its card photo: the cover found for the
      -- option (kept only if it was found for this name and tagline, checked
      -- in the client) and the first highlight's photo once it is written.
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'name', v->>'name',
               'emoji', v->>'emoji',
               'tagline', v->>'tagline',
               'cover', v->'cover',
               'photo', v#>'{structuredData,pictures,moments,0,photo}'
             )) order by ord)
      from jsonb_array_elements(
             case when jsonb_typeof(t.variants) = 'array' then t.variants else '[]'::jsonb end
           ) with ordinality as e(v, ord)
      where jsonb_typeof(v) = 'object'
    ), '[]'::jsonb) as themes,
    case
      when t.share_token is not null
        or exists (select 1 from share_links l where l.trip_id = t.id and l.revoked_at is null)
        then 'live'
      when exists (select 1 from share_links l where l.trip_id = t.id)
        or exists (select 1 from participants p where p.trip_id = t.id)
        then 'off'
    end as share_status,
    coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', p.display_name,
               'weighedIn', exists (select 1 from feedback_overall f where f.participant_id = p.id)
             ) order by p.created_at)
      from participants p
      where p.trip_id = t.id
    ), '[]'::jsonb) as people,
    (
      select max(f.updated_at)
      from feedback_overall f
      join participants p on p.id = f.participant_id
      where p.trip_id = t.id
    ) as last_reply_at
  from saved_trips t
  where auth.uid() is not null
    and t.user_id = auth.uid()
  order by t.created_at desc;
$$;

revoke execute on function public.list_my_trips() from public, anon;
grant execute on function public.list_my_trips() to authenticated;
