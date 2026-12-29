# Itinerary quality criteria

Six failure modes, reported from real generated itineraries, that every change to
`supabase/functions/generate-itinerary` must be checked against. They are encoded as
automated checks in `scripts/eval-itinerary.mjs` — run it on a generated itinerary JSON
before and after any prompt or pipeline change.

## C1 — Repetitive days

The days must not feel like variations of each other. Two forms:

- **Content**: the same activity (or a lightly reworded version of it) appearing on more
  than one day. Root cause history: days are written by parallel model calls that cannot
  see each other's output, so uniqueness must be decided in the one pass that sees the
  whole trip (the skeleton), never left to the day writers.
- **Structure**: every day carrying the same rhythm — e.g. exactly 2 activities in every
  period of every day. A planned trip has light days and full days; a uniform grid is
  the tell of a generated one.

## C2 — Disconnected days

Consecutive days should relate geographically: a trip that covers area A on day 1,
jumps to C on day 2, and returns to A on day 3 wastes travel time and reads as unplanned.
Day-to-day sequencing is decided in the skeleton's day roster; each day clusters around
a named area and consecutive days should be adjacent or on a sensible route. A return to
the gateway city for departure on the final day is legitimate and not a violation. So is
going back through a hub once because the way to the next region runs through it (Lima
between the coast and the Andes).

## C3 — Within-day proximity

Everything scheduled in one day — activities and the meals between them — should sit
within the day's area, ordered so the day moves through it without backtracking, the way
a local would route it. Dining must be chosen near where the traveler actually is at that
hour, not for variety's own sake. Proximity beats variety when they conflict.

## C4 — Activities that sell themselves

Each activity's description must say what it is *and* why it earned its place on this
trip for this traveler at this hour — not a generic label ("charming local spot",
"must-see") and not a bare utility line. If a description would survive being moved to a
different city or a different traveler's itinerary unchanged, it fails.

"What it is" means plain words, the way an old-school travel agent prescribed a trip:
a reader who has never heard of the sport, the operator, or the local shorthand must be
able to follow it. "Guided singletrack MTB" fails; "a guided mountain-bike ride on Mount
Currie's trail network" passes. Proper nouns are welcome in names, but the description
must spell out what kind of activity it actually is.

## C5 — Copy about the trip, not the planning

Every piece of copy speaks to the traveler about the trip. It never describes how the
plan was made: what was trimmed, cut or kept, what something is "the only" one of, or
"we", "our", "the plan", "this itinerary". "The bagel crawl is trimmed to a single
stop" fails; "Grab a warm sesame bagel straight from the oven" passes. The phrases are
listed once, in `supabase/functions/_shared/planningTalk.ts`, with the rule every
copy-writing prompt includes (generation, edits, single-item swaps, organizer
revisions). The day view also trims such phrases out of trips saved before the rule.

## C6 — A trip that can really be done

trvln should know what the traveler does not. Someone who saves a video of Rainbow
Mountain has no idea it is at 5,000 m, or that a few lower nights first decide whether it
is a good day or a sick one. The order of the days has to respect:

- **Altitude**: the first high night low enough, sleeping altitude raised slowly, days
  above 4,000 m after two nights at altitude and near 5,000 m after three.
- **Hours**: travel plus outings fit the day. Whether hard days can run together depends on
  the place and the traveler; there is no rule against it.
- **The way home**: no lodge boat or single daily flight that has to work before a long
  flight home. A remote region goes earlier, or the last night is in the gateway.
- **The order of the regions**: the best one, not the first that works. `stays` is written
  before the days, so the order is decided before any day is filled.
- **What they asked for**: every place the traveler named is in the plan, or the trip says
  why it is not and what including it would take (`asked`, `_shared/askedPlaces.ts`).
- **When things run**: morning-only boats, weekday closures, seasonal roads.

These are conditions to prepare for, not reasons to leave something out. The answer to
altitude is to acclimatise: a trip that drops Rainbow Mountain because it is high fails C6
just as one that climbs it on day 2 does. The planner settles where the traveler sleeps and in
what order (`stays`), then fills the days, and closes with a short `routeSummary`. It is
never asked to write out its thinking: Anthropic declines such requests. A route fix that takes a high day out is turned down.

The planner records `sleepAltitudeM`, `highestPointM` and `hoursOut` on each day.
`supabase/functions/_shared/routeChecks.ts` measures altitude, hours and the way
home (`journeysBeforeFlightHome`); the route pass (`emit_route_fix`) can move days or whole
regions and covers the rest. On trips with three or more bases it thinks before it answers.
Only health can veto its answer; everything else is its judgement of this trip. What cannot be fixed reaches the day's
writer, and a trip that goes high always carries a note saying how high.

## Running the checks

```sh
# Structural checks only (no network, no keys):
node scripts/eval-itinerary.mjs path/to/itinerary.json

# Add an LLM judge pass for C2/C3/C4 nuance and C6 (needs ANTHROPIC_API_KEY):
ANTHROPIC_API_KEY=... node scripts/eval-itinerary.mjs path/to/itinerary.json --judge
```

The itinerary JSON is the parsed generation output (the `ItineraryData` shape in
`src/types/itinerary.ts`). Sources: a saved trip's content, an `itinerary_jobs.content`
row (concatenate the streamed deltas), or a local capture. Exit code is non-zero when
any check fails, so the script can gate CI or a manual smoke test.

## Is the trip complete?

`scripts/check-trip.ts` scores a saved trip on what a traveler would trip over: a hotel
in the right town every night, flights, summary and budget present, every place they asked
for included or explained, no long road or boat before the flight home, the number of
notes, and the time it took. It is free and offline. It does not judge whether the order
is the best one: `LOOK` means a person should.

```sh
node scripts/check-trip.ts trip.json --asked="Huacachina, Amazon / Tambopata" --seconds=112
```

`scripts/test-route-local.ts` prints the same score after each trip it plans, and saves
what the check needs next to the trip when given `--out=dir`.

## The live loop

`scripts/generate-live.mjs` runs a real generation against the deployed function
(connection from the repo `.env` or `SUPABASE_URL`/`SUPABASE_ANON_KEY`) and writes the
JSON the eval consumes:

```sh
node scripts/generate-live.mjs out.json && node scripts/eval-itinerary.mjs out.json --judge
```

`docs/workflows/itinerary-eval.yml` packages both as a manual-dispatch GitHub Actions
workflow — copy it to `.github/workflows/` to install (see the note in the file for why
it is parked here). Run it after any change to the generation prompts or pipeline.
