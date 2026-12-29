// Plans real trips with the generate-itinerary code in this checkout: live
// Claude and Perplexity calls, nothing deployed, and no database (every
// Supabase request is answered here with an empty result). Shows the route,
// which is what docs/itinerary-quality-criteria.md C6 is about.
//
//   TRVLN_ANTHROPIC_KEY=... npx -y deno run -A --no-lock --no-check \
//     --node-modules-dir=none scripts/test-route-local.ts peru [japan safari lisbon] [--out=dir]
//
// PERPLEXITY_API_KEY is read too; without it a placeholder is sent, for
// environments whose proxy adds the key. Google Places and live fares are
// skipped. Each trip costs one real generation.
import { checkTrip, report } from "./tripChecks.ts";

const args = Deno.args.filter(a => !a.startsWith("--"));
const outDir = Deno.args.find(a => a.startsWith("--out="))?.slice(6);

const base = {
  media: [], budgetAccommodation: 60, budgetFlight: 50, dateFlexibility: "month", targetMonth: "September",
  noFlight: false, departureCity: "New York", flightDirectness: "short-layover", atmosphere: ["outdoorsy", "local"],
  adventureLevel: "active", guidedPreference: "some-guided", foodDrink: ["local", "casual"],
  interests: ["nature", "hiking", "food", "culture"],
};
const TRIPS: Record<string, Record<string, unknown>> = {
  // Altitude, a hub city passed twice, and a remote lodge.
  peru: { ...base, cities: ["Peru"], durationFlexibility: "2-weeks", durationDays: 14,
    additionalNotes: "I keep saving videos of Peru: Rainbow Mountain, Humantay Lake, Machu Picchu, the Huacachina dunes, and a rainforest lodge in the Amazon. I want to do all of them." },
  // A loop that can run either way.
  japan: { ...base, cities: ["Japan"], targetMonth: "October", durationFlexibility: "2-weeks", durationDays: 12,
    additionalNotes: "First time in Japan. I saved videos of Tokyo, Kyoto, Hiroshima and Miyajima, and the old villages in the Japan Alps." },
  // Small planes, and a beach that belongs at the end.
  safari: { ...base, cities: ["Tanzania"], targetMonth: "July", durationFlexibility: "2-weeks", durationDays: 11,
    additionalNotes: "Serengeti, Ngorongoro Crater and Zanzibar beaches." },
  // Nothing to fix: the route should be left alone.
  lisbon: { ...base, cities: ["Lisbon, Portugal"], targetMonth: "May", durationFlexibility: "1-week", durationDays: 6,
    additionalNotes: "An easy city week with a day in Sintra." },
};
// What each traveler asked for, for the score. Other names after a slash.
const ASKED: Record<string, string[]> = {
  peru: ["Rainbow Mountain / Vinicunca", "Humantay Lake", "Machu Picchu", "Huacachina", "Amazon lodge / Tambopata / Puerto Maldonado / Iquitos / Manu"],
  japan: ["Tokyo", "Kyoto", "Hiroshima", "Miyajima", "Japan Alps / Takayama / Shirakawa / Tsumago / Magome / Kiso"],
  safari: ["Serengeti", "Ngorongoro", "Zanzibar"],
  lisbon: ["Sintra"],
};
const names = args.length ? args : ["peru"];
const unknown = names.filter(n => !TRIPS[n]);
if (unknown.length) {
  console.error(`Unknown trip: ${unknown.join(", ")}. Choose from ${Object.keys(TRIPS).join(", ")}.`);
  Deno.exit(2);
}
const key = Deno.env.get("TRVLN_ANTHROPIC_KEY") || Deno.env.get("ANTHROPIC_API_KEY");
if (!key) {
  console.error("Set TRVLN_ANTHROPIC_KEY first.");
  Deno.exit(2);
}

const SUPABASE = "http://supabase.invalid";
Deno.env.set("ANTHROPIC_API_KEY", key);
if (!Deno.env.get("PERPLEXITY_API_KEY")) Deno.env.set("PERPLEXITY_API_KEY", "placeholder");
Deno.env.set("SUPABASE_URL", SUPABASE);
Deno.env.set("SUPABASE_ANON_KEY", "local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "local");
Deno.env.set("PAYWALL", "off");

const liveFetch = globalThis.fetch;
globalThis.fetch = ((input: Request | URL | string, init?: RequestInit) =>
  (input instanceof Request ? input.url : String(input)).startsWith(SUPABASE)
    ? Promise.resolve(new Response("[]", { headers: { "content-type": "application/json" } }))
    : liveFetch(input, init)) as typeof fetch;

// Before paying for research, find out whether the key works.
const probe = await fetch("https://api.anthropic.com/v1/models", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } });
if (!probe.ok) {
  console.error(`Anthropic refused the key: HTTP ${probe.status} ${(await probe.text()).slice(0, 200)}`);
  Deno.exit(1);
}

// The function logs a lot; keep what is about the route.
const print = console.log;
let logs: string[] = [];
const keep = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
console.log = keep; console.warn = keep; console.error = keep;

await import("../supabase/functions/generate-itinerary/index.ts");
await new Promise(r => setTimeout(r, 300));

let failed = false;
for (const name of names) {
  logs = [];
  const t0 = Date.now();
  const res = await fetch("http://localhost:8000/", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ preferences: TRIPS[name] }),
  });
  const stream = await res.text();
  const seconds = (Date.now() - t0) / 1000;
  print(`\n════ ${name} ════ HTTP ${res.status}, ${seconds.toFixed(1)}s (production stops at 150s)`);
  if (outDir) {
    await Deno.mkdir(outDir, { recursive: true });
    await Deno.writeTextFile(`${outDir}/${name}.log`, logs.join("\n"));
  }
  let content = "";
  for (const line of stream.split("\n")) {
    if (line.startsWith("data: {")) content += JSON.parse(line.slice(6)).choices?.[0]?.delta?.content ?? "";
  }
  for (const l of logs) if (/^\[route\]|^\[critique\]/.test(l)) print(l);
  print("Phases: " + [...stream.matchAll(/^: t (\S+) (\d+)/gm)].map(m => `${m[1]} ${Math.round(Number(m[2]) / 1000)}s`).join(", "));
  try {
    const trip = JSON.parse(content);
    for (const d of trip.days) {
      const stops = (d.periods ?? []).flatMap((p: { activities?: { name: string }[] }) => p.activities ?? []).map((a: { name: string }) => a.name).join("; ");
      print(`Day ${d.dayNumber} | ${d.location} | ${d.title}${d.generationFailed ? " (NOT WRITTEN)" : ""}\n      ${stops}${d.transitNote ? `\n      → ${d.transitNote}` : ""}`);
    }
    print("Sleeps: " + (trip.accommodation ?? []).map((a: { location: string; nights: number }) => `${a.location} ${a.nights}`).join(" > "));
    print("Notes:\n" + (trip.summary?.assumptions ?? []).map((n: string) => `- ${n}`).join("\n"));
    const meta = { asked: ASKED[name], seconds };
    print("\n" + report(name, checkTrip(trip, meta)));
    if (outDir) {
      await Deno.writeTextFile(`${outDir}/${name}.json`, JSON.stringify(trip, null, 2));
      await Deno.writeTextFile(`${outDir}/${name}.meta.json`, JSON.stringify(meta));
    }
  } catch (err) {
    failed = true;
    print(`No readable itinerary: ${err}\n${stream.slice(0, 400)}\n${logs.slice(-8).join("\n")}`);
  }
}
Deno.exit(failed ? 1 : 0);
