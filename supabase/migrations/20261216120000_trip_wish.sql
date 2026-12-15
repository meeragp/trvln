-- Your trips quotes each trip's wish: what the traveler wrote for it.
--
-- list_my_trips gains one column, wish. A function's result columns can only
-- change by dropping and recreating it, so the grants are set again below.
-- Everything else is as 20261215120000_trip_history.sql defined it, and it
-- still returns only the caller's own trips.

drop function if exists public.list_my_trips();

create function public.list_my_trips()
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
  last_reply_at timestamptz,
  wish text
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
    ) as last_reply_at,
    -- What the traveler wrote for the trip, so the list can quote it. Capped:
    -- the client takes pasted links out and shows two lines at most.
    case when jsonb_typeof(t.preferences) = 'object'
      then left(t.preferences->>'additionalNotes', 1000)
    end as wish
  from saved_trips t
  where auth.uid() is not null
    and t.user_id = auth.uid()
  order by t.created_at desc;
$$;

revoke execute on function public.list_my_trips() from public, anon;
grant execute on function public.list_my_trips() to authenticated;
