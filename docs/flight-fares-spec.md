# Live flight fares (SerpApi → Google Flights)

Status: wired into `generate-itinerary`. Live fares are used only when the `SERPAPI_API_KEY` edge function secret is set. Without it, plans are written exactly as before.

Code: `supabase/functions/_shared/flightFares.ts` (tests next to it).

## Why

Without live fares, the model writes flight options from a Perplexity search. The airline and route are usually right, but the price and the departure time are its reading of web pages, not fares anyone can buy. The options link to Google Flights, so reading Google Flights directly means the plan shows the fares the traveler finds when they click through.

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

   For a range, the price calendar (`google_flights_calendar`) gives one price per departure date for each origin. The cheapest date for the whole party wins: every origin's fare is added up, counting only dates every origin has a price for. On a tie, the date nearest the planned start wins. If no calendar comes back, the trip starts on the allowed date nearest the planned start.
3. **Fares.** One `google_flights` search per origin (up to 4) on those dates, `adults=1` so prices are per person like the budget. Stops aren't filtered; a nonstop preference ranks the nonstop first. Options: cheapest, fastest and Google's top pick, 3 for one origin, 2 each for two, 1 each for more. A trip into one city and home from another uses a two-leg multi-city search.
4. **Into the plan** (`applyLiveFares`). The flights are replaced with the live fares and carry `flights.dates`. When the dates were picked rather than given, `summary.recommendedDates` becomes those dates. The checklist's flight item links to the same Google Flights search. On the page, stay links use the flight dates, so flights and stays are for the same days. The traveler changes dates on Google Flights.
5. **Fallback.** The research-written flights stay, as before, when any of these hold: no key, `noFlight`, a day trip, no gateway airport, no month to go on, past dates, every search failing, or fares not back by the finish deadline.

## Cost and time

- Searches per plan: exact dates use 1 per origin; any other window uses 2 per origin. That's about $0.025 to $0.05 for one origin on the Starter plan, logged as vendor `serpapi` in `generation_costs`. SerpApi doesn't count a repeat search within an hour.
- Fares start when pass 1 lands and run alongside the day writers, so they don't add to total time. The only wait is the budget pass, which waits at most 10s more after the hotels.

## Airport picker fix (same change)

The picker stored "All San Francisco Bay Airports" as `SFB`, which is Orlando Sanford. "All Shanghai / Bangkok / Istanbul / Dallas / Houston / Miami" each stored a code that is also one of that city's airports (HOU is Hobby alone). Those options now store the city with its airports, e.g. `Houston (IAH, HOU)`, which reads correctly in prompts, on the trip card and in geocoding. A saved `SFB` is read as the Bay Area everywhere (`departureOf` server-side, `currentAirportValue` in the app). The IATA metropolitan codes NYC, LON, PAR, TYO, CHI, WAS, MIL, SEL and BJS are unchanged. A duplicate San Diego entry was removed.

## To confirm on a live call

SerpApi's docs don't state these:

- A round-trip `price` is the round-trip total and, with `adults=1`, per person.
- The calendar's `round_trip_days` counts nights. The return date is computed here, so a different meaning would only shift which date looks cheapest.
- `search_metadata.google_flights_url` is present. If not, a `?q=` link is used.
- Calendar requests are billed as one search.

## To turn it on

1. Add the secret: `supabase secrets set SERPAPI_API_KEY=...`
2. Deploy as usual (the workflow deploys every function on merge).
3. Generate a month trip and check the logs: the `[fares]` line shows the dates picked and the first fare per origin.
