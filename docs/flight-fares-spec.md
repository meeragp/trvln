# Live flight fares (Google Flights via SearchApi or SerpApi)

Status: wired into `generate-itinerary`. Live fares are used only when the `SEARCHAPI_API_KEY` (or `SERPAPI_API_KEY`) edge function secret is set. Without one, plans are written exactly as before.

Code: `supabase/functions/_shared/flightFares.ts` (tests next to it).

## Why

Without live fares, the model writes flight options from a Perplexity search. The airline and route are usually right, but the price and the departure time are its reading of web pages, not fares anyone can buy. The options link to Google Flights, so reading Google Flights directly means the plan shows the fares the traveler finds when they click through.

## Provider

Two services read Google Flights for us. Both are supported, behind one interface (`FareProvider`):

| | SearchApi (default) | SerpApi |
|---|---|---|
| Cost | ~$4 per 1,000 searches ($40/month for 10,000) | ~$25 per 1,000 ($25/month for 1,000) |
| Free tier | 100 searches, once | 250 a month |
| Calendar | Grid of departure × return dates, ≤200 pairs a request, so a month is 3 requests of 14 days | One request per window |
| Key sent as | `Authorization: Bearer` header (kept out of URLs and logs) | `api_key` query parameter |
| Accuracy setting | Defaults; `gl=us`, `currency=USD` stated | `deep_search=true` (its default can miss the browser's cheapest fare), `gl=us` |

In a vendor-run October 2026 benchmark, both returned the same cheapest fare to the dollar on every search, so the choice is cost and terms. SearchApi is used when its key is set. `FLIGHT_FARES_PROVIDER=serpapi` picks SerpApi when both keys are set. Naming a provider whose key is missing turns live fares off rather than silently using the other.

Both read Google Flights without Google's permission. Google sued SerpApi over this and dropped the case on Dec 17, 2026, without prejudice. The interface keeps a switch to another source (for example a bookable API like Duffel) to one new `FareProvider`.

## Flow

```
research (Perplexity, as before; still names the gateway airports)
   │
pass 1: emit_trip_plan ── + gateways { arrive: ["PDL"], leave: ["PDL"], month: "March 2027" }
   │
   ├── startFares: fareWindow → [calendar per origin] → search per origin ──┐
   ├── day writers                                                          │
   ├── details: overview, bookings (unchanged)                              │
   ├── details: costs ── waits ≤10s more for fares; Flights line from them ◄┤
   ▼                                                                        │
buildFullTail ── applyLiveFares: options, dates, recommendedDates, links ◄──┘
```

1. **Gateway airports.** Pass 1 names the IATA codes the trip flies into for day 1 and home from after the last day. When the traveler gave no exact dates, it also names the month and year it planned for.
2. **Dates** (`fareWindow`, then `pickDates`):
   | Traveler chose | Searched |
   |---|---|
   | Exact dates | Those dates. With ± days, day 1 stays fixed and the return follows the plan's length |
   | Around a date | The cheapest departure from 3 days before to 3 days after, for the plan's length |
   | A month ("March", "late March", "May – June") | The cheapest departure in the next such month, for the plan's length |
   | Anytime, or a month that isn't readable ("Summer") | The same, in the month pass 1 chose |
   | Weekend / long weekend | As above, starting on a Friday / Thursday or Friday |

   For a range, the price calendar (`google_flights_calendar`) gives prices by departure date for each origin; only trips of the plan's length count. The cheapest date for the whole party wins: every origin's fare is added up, counting only dates every origin has a price for. On a tie, the date nearest the planned start wins. If no calendar comes back, the trip starts on the allowed date nearest the planned start.
3. **Fares.** One `google_flights` search per origin (up to 4) on those dates, `adults=1` so prices are per person like the budget. Stops aren't filtered; a nonstop preference ranks the nonstop first. Options: cheapest, fastest and Google's top pick, 3 for one origin, 2 each for two, 1 each for more. A trip into one city and home from another uses a two-leg multi-city search.
4. **Into the plan** (`applyLiveFares`). The flights are replaced with the live fares and carry `flights.dates`. When the dates were picked rather than given, `summary.recommendedDates` becomes those dates. The checklist's flight item links to the same Google Flights search. On the page, stay links use the flight dates, so flights and stays are for the same days. The traveler changes dates on Google Flights.
5. **Fallback.** The research-written flights stay, as before, when any of these hold: no key, `noFlight`, a day trip, no gateway airport, no month to go on, past dates, every search failing, or fares not back by the finish deadline.

## Cost and time

- Searches per plan, per origin: exact dates take 1. A month takes 4 on SearchApi (3 calendar + 1 search, about $0.016) or 2 on SerpApi (about $0.05). These are logged under the provider's name in `generation_costs`.
- Fares start when pass 1 lands and run alongside the day writers, so they don't add to total time. The only wait is the budget pass, which waits at most 15s more after the hotels.

## Airport picker fix (same change)

The picker stored "All San Francisco Bay Airports" as `SFB`, which is Orlando Sanford. "All Shanghai / Bangkok / Istanbul / Dallas / Houston / Miami" each stored a code that is also one of that city's airports (HOU is Hobby alone). Those options now store the city with its airports, e.g. `Houston (IAH, HOU)`, which reads correctly in prompts, on the trip card and in geocoding. A saved `SFB` is read as the Bay Area everywhere (`departureOf` server-side, `currentAirportValue` in the app). The IATA metropolitan codes NYC, LON, PAR, TYO, CHI, WAS, MIL, SEL and BJS are unchanged. A duplicate San Diego entry was removed.

## Checking it on live calls

`scripts/compare-fares.ts` runs five real routes, plus a month window, through each provider that has a key. It writes a page listing every provider's cheapest fare next to a link to the same search on Google Flights.

```
SEARCHAPI_API_KEY=... deno run -A scripts/compare-fares.ts
```

Run on 2026-12-23 with SearchApi (about 17 searches across two runs), then each link opened on Google Flights:

| Route | SearchApi cheapest | Google Flights page |
|---|---|---|
| New York → London, Feb 6–13 | $633 | $633 |
| Bay Area → Tokyo, Feb 21 – Mar 3 | $827 | $827 |
| Seattle → Denver, Jan 22–25 | $66 | $66 |
| Chicago → Cancún, Feb 11–17 | $434 | "Cheapest from $434" |
| Boston → Lisbon, home from Porto, Mar 8–17 | $726 | $726 "entire trip" |
| New York → London, cheapest week in February | Feb 1–8, $568 | (calendar's 7-night price for Feb 1: $568) |

What this settled:

- Prices match Google Flights to the dollar.
- A price is the whole round trip (or multi-city trip) for one adult, taxes included, so it is the per-person figure the budget uses. Google's page says so beside each price.
- SearchApi returns no `search_metadata.google_flights_url`. A `?q=Flights from SEA to DEN…` link fills in only the dates and leaves the airports blank. So links are built the way Google Flights' own search links are: the search encoded in `tfs` (see `googleFlightsUrl`). They opened the matching results for every route, the multi-city one included.
- SearchApi searches took 1–6s, and up to 15s for some (Chicago → Cancún, Boston → Lisbon). The search timeout is 25s.

## To turn it on

1. Run the comparison above and check the links (done once, see above).
2. Add the secret: `supabase secrets set SEARCHAPI_API_KEY=...` (or in the Supabase dashboard: Edge Functions → Secrets).
3. Deploy as usual (the workflow deploys every function on merge).
4. Generate a month trip and check the logs: the `[fares]` line shows the provider, the dates picked and the first fare per origin.
