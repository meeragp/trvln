// Checks live fares before relying on them: runs a few real routes through
// each fare provider that has a key, with the same code generate-itinerary
// runs, and writes a page listing every provider's cheapest fare next to a
// link to the same search on Google Flights, so a person can open each link
// and see whether the prices match.
//
//   SEARCHAPI_API_KEY=... deno run -A scripts/compare-fares.ts [out.html]
//
// Set SERPAPI_API_KEY as well to compare the two providers side by side.
// Uses about 9 searches per provider: one per route on fixed dates, and a
// month window for the first route (three calendar requests on SearchApi, one
// on SerpApi, then the search on the dates it picked).
//
// What to check on each Google Flights page (one adult, economy, round trip):
//   - the cheapest price matches the provider's (±a few dollars; fares move
//     within minutes)
//   - the price shown is the round-trip total, so the plan's per-person
//     budget line is right

import {
  type FareProvider, fareWindow, liveFares, type LiveFares, SEARCHAPI, SERPAPI,
} from "../supabase/functions/_shared/flightFares.ts";

const DAY_MS = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY_MS).toISOString().slice(0, 10);

// A spread of what trvln plans: long haul, transpacific, short domestic, a
// beach trip, a city-area origin, and a trip home from a different city.
const ROUTES = [
  { label: "New York → London", origin: "NYC", arriveAt: ["LHR"], out: inDays(45), back: inDays(52) },
  { label: "Bay Area → Tokyo", origin: "San Francisco Bay Area (SFO, OAK, SJC)", arriveAt: ["HND", "NRT"], out: inDays(60), back: inDays(70) },
  { label: "Seattle → Denver", origin: "SEA", arriveAt: ["DEN"], out: inDays(30), back: inDays(33) },
  { label: "Chicago → Cancún", origin: "CHI", arriveAt: ["CUN"], out: inDays(50), back: inDays(56) },
  { label: "Boston → Lisbon, home from Porto", origin: "BOS", arriveAt: ["LIS"], leaveFrom: ["OPO"], out: inDays(75), back: inDays(84) },
];

const providers: { provider: FareProvider; apiKey: string }[] = [];
const searchKey = Deno.env.get("SEARCHAPI_API_KEY")?.trim();
const serpKey = Deno.env.get("SERPAPI_API_KEY")?.trim();
if (searchKey) providers.push({ provider: SEARCHAPI, apiKey: searchKey });
if (serpKey) providers.push({ provider: SERPAPI, apiKey: serpKey });
if (!providers.length) {
  console.error("Set SEARCHAPI_API_KEY (and optionally SERPAPI_API_KEY) to run this.");
  Deno.exit(1);
}

type Row = { route: string; provider: string; ms: number; fares: LiveFares | null };
const rows: Row[] = [];

async function run(route: string, provider: { provider: FareProvider; apiKey: string }, args: Omit<Parameters<typeof liveFares>[0], "provider" | "apiKey">) {
  const start = Date.now();
  const fares = await liveFares({ ...provider, ...args });
  rows.push({ route, provider: provider.provider.label, ms: Date.now() - start, fares });
  const first = fares?.results[0]?.options[0];
  console.log(`${route.padEnd(44)} ${provider.provider.label.padEnd(10)} ${String(Date.now() - start).padStart(6)}ms  ${first ? `${first.price.padStart(7)}  ${first.airline ?? ""} · ${first.stops}` : "no fares"}`);
}

for (const r of ROUTES) {
  for (const p of providers) {
    await run(`${r.label} (${r.out} – ${r.back})`, p, {
      origins: [r.origin], arriveAt: r.arriveAt, leaveFrom: r.leaveFrom,
      window: { kind: "fixed", out: r.out, back: r.back },
    });
  }
}

// A month trip: the calendar picks the cheapest week, then the fares on it.
const month = new Date(Date.now() + 60 * DAY_MS).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const window = fareWindow({ dateFlexibility: "month", targetMonth: month }, 8);
if (window) {
  for (const p of providers) {
    await run(`New York → London, cheapest week in ${month}`, p, { origins: ["NYC"], arriveAt: ["LHR"], window });
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const body = rows.map(row => {
  const r = row.fares?.results[0];
  const options = r?.options.map(o => `<li><b>${esc(o.price)}</b> ${esc(o.badge ?? "")} · ${esc(o.description)} · ${esc(o.stops ?? "")}${o.departureTime ? ` · departs ${esc(o.departureTime)}` : ""}</li>`).join("") ?? "";
  const dates = row.fares ? `${row.fares.outbound} – ${row.fares.return}${row.fares.picked ? " (picked)" : ""}` : "";
  return `<tr><td>${esc(row.route)}</td><td>${esc(row.provider)}</td><td>${esc(dates)}</td>
    <td>${options ? `<ul>${options}</ul>` : "<i>no fares</i>"}</td>
    <td>${r ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">Open on Google Flights</a>` : ""}</td>
    <td>${row.ms} ms · ${row.fares?.searches ?? "?"} req</td></tr>`;
}).join("\n");

const out = Deno.args[0] ?? "fare-check.html";
await Deno.writeTextFile(out, `<!DOCTYPE html><meta charset="utf-8"><title>Fare check</title>
<style>body{font:14px system-ui;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:8px;vertical-align:top;text-align:left}ul{margin:0;padding-left:18px}</style>
<h1>Live fare check, ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC</h1>
<p>Open each Google Flights link (one adult, economy). The cheapest price there should match the first fare listed, within a few dollars, and be the round-trip total.</p>
<table><tr><th>Route</th><th>Provider</th><th>Dates</th><th>Fares (per person, round trip)</th><th>Check</th><th>Time</th></tr>
${body}</table>`);
console.log(`\nWrote ${out}`);
