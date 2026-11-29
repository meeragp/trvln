-- Shareable trip links. A share is a token on the sharer's saved_trips row, so
-- one link per trip, and deleting the trip kills the link.
--
-- Access model: a viewer sees exactly what the sharer can see, whatever the
-- viewer's own account (signed out, free, or a purchaser). That falls out of
-- the existing design — generation redacts locked content server-side, so the
-- saved row only ever holds what the sharer's entitlement delivered. When the
-- sharer unlocks the trip, the client rewrites the saved row with the full
-- content (Index.tsx) and the link shows it too. Nothing here consults the
-- viewer's entitlements, and nothing here can return more than the sharer has.
--
-- Safe to re-run: it was first applied by hand in the SQL editor, so the
-- deploy workflow's `supabase db push` runs it again to record it.

alter table public.saved_trips add column if not exists share_token text unique;

-- ── share_saved_trip ─────────────────────────────────────────────────────────
-- Returns the trip's share token, minting one on first share. Owner only.
-- 122 random bits (a v4 uuid, dashes stripped): unguessable, 32 hex chars.
create or replace function public.share_saved_trip(p_trip uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN';
  end if;

  update saved_trips
     set share_token = coalesce(
           share_token,
           replace(gen_random_uuid()::text, '-', '')
         )
   where id = p_trip and user_id = auth.uid()
  returning share_token into v_token;

  if v_token is null then
    raise exception 'TRIP_NOT_FOUND';
  end if;
  return v_token;
end;
$$;

-- ── unshare_saved_trip ───────────────────────────────────────────────────────
-- Revokes the link. Sharing again later mints a fresh token, so an old link
-- stays dead.
create or replace function public.unshare_saved_trip(p_trip uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update saved_trips set share_token = null
   where id = p_trip and user_id = auth.uid();
end;
$$;

-- ── get_shared_trip ──────────────────────────────────────────────────────────
-- The public read path: anyone with the token, signed in or not. Returns only
-- what the shared page renders — no user id, and from preferences only the
-- fields the itinerary view uses (destination, dates, party, stay budget).
-- Notes, departure city and inspiration media stay private. Variants lose
-- their batch/job ids, which a viewer has no use for.
create or replace function public.get_shared_trip(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'title', t.title,
    'created_at', t.created_at,
    'variants', coalesce((
      select jsonb_agg(v - 'batchId' - 'jobId' order by ord)
      from jsonb_array_elements(
             case when jsonb_typeof(t.variants) = 'array' then t.variants else '[]'::jsonb end
           ) with ordinality as e(v, ord)
      where jsonb_typeof(v) = 'object'
    ), '[]'::jsonb),
    'preferences', (
      select jsonb_strip_nulls(jsonb_build_object(
        'cities', p->'cities',
        'startDate', p->'startDate',
        'endDate', p->'endDate',
        'dateFlexibility', p->'dateFlexibility',
        'flexibleDays', p->'flexibleDays',
        'durationDays', p->'durationDays',
        'travelers', p->'travelers',
        'groupSize', p->'groupSize',
        'budgetAccommodation', p->'budgetAccommodation'
      ))
      from (select case when jsonb_typeof(t.preferences) = 'object' then t.preferences else '{}'::jsonb end as p) as prefs
    )
  )
  from saved_trips t
  where p_token is not null
    and length(p_token) >= 32
    and t.share_token = p_token;
$$;

revoke execute on function public.share_saved_trip(uuid) from public, anon;
revoke execute on function public.unshare_saved_trip(uuid) from public, anon;
grant execute on function public.share_saved_trip(uuid) to authenticated;
grant execute on function public.unshare_saved_trip(uuid) to authenticated;
grant execute on function public.get_shared_trip(text) to anon, authenticated;
