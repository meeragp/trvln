-- The five "Start with a wish" lines on the home screen, written fresh for
-- each calendar date by the daily-wishes edge function.
--
-- Every wish ever shown stays here. wish_key (the wish in lower case, letters
-- and digits only) is unique across all days, so the database itself refuses
-- a repeat. Safe to re-run.

create table if not exists public.daily_wishes (
  day date not null,
  position smallint not null check (position between 0 and 4),
  wish text not null check (char_length(wish) between 1 and 60),
  wish_key text not null unique,
  created_at timestamptz not null default now(),
  primary key (day, position)
);

-- RLS on with no policies: only the edge function (service role) reads or
-- writes this.
alter table public.daily_wishes enable row level security;
