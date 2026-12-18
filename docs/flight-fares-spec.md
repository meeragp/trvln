# Live flight fares (SerpApi → Google Flights)

Status: sketch. `supabase/functions/_shared/flightFares.ts` and its tests exist. Nothing calls them yet.

## Why

Flight options in a plan are written by the model from a Perplexity search (`research.ts`, the `flights` query). The airline and route are usually right. The price and the departure time are the model's reading of web pages, not fares anyone can buy. The options already link to Google Flights, so reading Google Flights directly puts in the plan the same fares the traveler finds when they click through.

## Flow

```
research (Perplexity, as today; still names the gateway airports)
   │
pass 1: emit_trip_plan  ── + gatewayAirports { arrive: ["PDL"], leave: ["PDL"] }
   │
   ├── day writers ───────────────────────────────────────────────┐
   ├── fares: one SerpApi search per origin (≤4), 8s timeout ──┐   │
   │                                                          ▼   │
   ├── details "overview" part: writes flights.context only;      │
   │     flights.options = pickFlightOptions(...)                 │
   ├── details "costs" part: Flights budget line from LIVE FARES  │
   ▼                                                              ▼
tail (buildFullTail)                                          days
```

1. **Gateway airports.** Add `gatewayAirports` to `TRIP_PLAN_TOOL`: the IATA codes the trip flies into for day 1 and home from after the last day. Pass 1 already decides where day 1 begins, and the flights research already asks which airports serve the destination. This is one short field, so pass 1 isn't slowed.
2. **Search.** Once the plan is in, call `fareSearchParams` with `{ origin, arriveAt, leaveFrom, startDate, endDate }` for each entry of `origins`, then `fetchFares`. These calls run alongside the day writers and stay off the critical path. A Google Flights answer takes a few seconds; the days take far longer.
3. **Overview part.** Before it starts, wait for the fares with `settleBy(…, now + 8s)`. When the fares are in, the prompt gets `faresForPrompt(...)` and tells the model to write `flights.context` only. `flights.options` is then set in code from `pickFlightOptions` (cheapest, fastest, Google's top pick, or nonstop first when `flightDirectness === "nonstop"`). The model never retypes a price.
4. **Costs part.** This part already waits for the stays, so by then the fares are done. It gets the same block, so the Flights budget line is a real range.
5. **Fallback.** Nothing changes from today when any of these hold: no `SERPAPI_API_KEY`, `noFlight`, a target month instead of exact dates, past dates, no gateway airport, or a search that fails or is late. Several origins with only some answered: live options for those, research for the rest.

## Decisions in the sketch

- **`adults=1`** so the price is per person, as the budget is (`budget.perPerson`).
- **`stops=0` (any)**, then rank. Filtering to nonstop would return nothing on many routes; ranking the nonstop first respects the preference without emptying the list.
- **Open-jaw trips** (into Lisbon, home from Porto) use a `type=3` multi-city search. Its first page prices the whole itinerary but lists only the first leg's flights.
- **Exact dates only.** A trip planned for "March" has no dates to search. Picking dates for the traveler would mean showing a fare for days they never chose.
- **One search per origin**, so no `departure_token` follow-up for the return flights. The outbound's round-trip price is what the plan needs.
- **Airport picker metro codes** are expanded to their airports. The picker uses `SFB` for the San Francisco Bay Area, but SFB is Orlando Sanford's code. That bug already reaches the Perplexity query and the Google Flights link today. `airportIds` maps it to `SFO,OAK,SJC`, but the picker's code should be fixed as well.

## To confirm on a live call

SerpApi's docs don't state these:

- A round-trip result's `price` is the round-trip total and, with `adults=1`, per person. Google Flights shows it this way.
- Whether `search_metadata.google_flights_url` is present. `googleFlightsUrl` falls back to a `?q=` link like today's.
- How follow-up `departure_token` and `booking_token` calls are billed. The sketch makes none.

## Also needed when wired

- `SERPAPI_API_KEY` as an edge function secret.
- A `serpapi` vendor in `_shared/costs.ts` (per-search, from the plan's price per search) so trip cost reports include it.
- Cache: SerpApi serves identical searches from cache for an hour at no charge. Regenerating a version of the same trip shouldn't cost a second search.
- Source label: show "Google Flights, searched <time>" on the flights section, as the research sources are shown today.
