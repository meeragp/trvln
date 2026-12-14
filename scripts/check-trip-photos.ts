// Checks that the trip chooser's photos show the places they are meant to.
// Writes an HTML contact sheet, one row per place: what was searched, the
// photo that would be shown, and a link to the place Google matched, so a
// person can see at a glance whether each picture is right.
//
// Two ways to run it (Deno):
//
//   1. The photo lookup alone, against Google directly, with the same code the
//      add-trip-pictures function runs (needs GOOGLE_PLACES_API_KEY):
//        deno run -A scripts/check-trip-photos.ts places [queries.json] [out.html]
//      queries.json is a JSON array of place queries; the default is a set of
//      Andes sights, including ones a search often lands on a tour agency for.
//
//   2. End to end, through the DEPLOYED functions, for a whole trip: the model
//      picks each moment's and day's place, and the photos are served by
//      place-photo exactly as the app loads them:
//        deno run -A scripts/check-trip-photos.ts trip [trip.json] [out.html]
//      trip.json is { destination, highlights, days: [{ dayNumber, title,
//      location, stops: [] }] }; the default is a week in San Pedro de Atacama.
//      Connection comes from SUPABASE_URL / SUPABASE_ANON_KEY, falling back to
//      the repo's .env, as scripts/generate-live.mjs does.

import { findPlacePhotos, type PlacePhoto } from "../supabase/functions/_shared/placePhotos.ts";

const DEFAULT_QUERIES = [
  "Valle de la Luna, San Pedro de Atacama, Chile",
  "Valle de la Muerte, San Pedro de Atacama, Chile",
  "Laguna Miscanti, Antofagasta, Chile",
  "Piedras Rojas, Antofagasta, Chile",
  "El Tatio Geysers, Antofagasta, Chile",
  "Termas de Puritama, San Pedro de Atacama, Chile",
  "Quebrada de Catarpe, San Pedro de Atacama, Chile",
  "Salar de Uyuni, Potosí, Bolivia",
  "Isla Incahuasi, Salar de Uyuni, Bolivia",
  "Laguna Colorada, Potosí, Bolivia",
  "Train cemetery, Uyuni, Bolivia",
  "Pisac archaeological park, Cusco, Peru",
  "Moray, Maras, Cusco, Peru",
  "Salineras de Maras, Cusco, Peru",
  "Ollantaytambo, Cusco, Peru",
  "Machu Picchu, Cusco, Peru",
];

const DEFAULT_TRIP = {
  destination: "San Pedro de Atacama, Chile",
  highlights: [
    "Sunset walk through Valle de la Luna and Valle de la Muerte",
    "Full-day altiplano circuit: Piedras Rojas and Miscanti lagoons",
    "Dawn at the El Tatio geysers",
    "Sandboarding, stargazing and a thermal soak at Puritama",
    "Self-guided morning walk in Quebrada de Catarpe and Devil's Throat canyon",
  ],
  days: [
    { dayNumber: 1, title: "Arrive in San Pedro de Atacama", location: "San Pedro de Atacama", transitNote: "Fly to Calama (CJC), then about 1.5 hours by road", stops: ["Calama airport", "Plaza de Armas, San Pedro de Atacama"] },
    { dayNumber: 2, title: "Valle de la Luna at sunset", location: "San Pedro de Atacama", stops: ["Valle de la Muerte", "Valle de la Luna"] },
    { dayNumber: 3, title: "Altiplano lagoons and Piedras Rojas", location: "San Pedro de Atacama", stops: ["Laguna Chaxa", "Laguna Miscanti", "Piedras Rojas"] },
    { dayNumber: 4, title: "Catarpe and Devil's Throat canyon", location: "San Pedro de Atacama", stops: ["Quebrada de Catarpe", "Garganta del Diablo"] },
    { dayNumber: 5, title: "El Tatio geysers at dawn", location: "San Pedro de Atacama", stops: ["El Tatio Geysers", "Machuca"] },
    { dayNumber: 6, title: "Puritama hot springs and stargazing", location: "San Pedro de Atacama", stops: ["Termas de Puritama"] },
    { dayNumber: 7, title: "Back to Calama and home", location: "Calama", transitNote: "1.5 hours by road to Calama airport", stops: ["Calama airport"] },
  ],
};

type Row = { label: string; detail?: string; photo: PlacePhoto | null; src: string | null };

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function sheet(title: string, rows: Row[]): string {
  const cells = rows.map(r => `
  <figure>
    ${r.src ? `<img src="${esc(r.src)}" alt="">` : `<div class="none">No photo</div>`}
    <figcaption>
      <strong>${esc(r.label)}</strong>
      ${r.detail ? `<span>${esc(r.detail)}</span>` : ""}
      ${r.photo ? `<a href="https://www.google.com/maps/place/?q=place_id:${esc(r.photo.placeId)}" target="_blank">Place Google matched</a> · <span>by ${esc(r.photo.attributions.map(a => a.displayName).join(", ") || "unknown")}</span>` : ""}
    </figcaption>
  </figure>`).join("");
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font:14px system-ui,sans-serif;margin:24px;background:#FBF6EE;color:#2A2420}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}
img,.none{width:100%;height:170px;object-fit:cover;border-radius:10px;background:#F3EBDD}
.none{display:flex;align-items:center;justify-content:center;color:#6B6058}
figure{margin:0}figcaption{display:flex;flex-direction:column;gap:2px;margin-top:6px}span{color:#6B6058;font-size:12px}
</style><h1>${esc(title)}</h1><p>${rows.filter(r => r.photo).length} of ${rows.length} with a photo</p><main>${cells}</main>`;
}

async function placesMode(queries: string[], out: string) {
  const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY")?.trim();
  if (!apiKey) throw new Error("Set GOOGLE_PLACES_API_KEY");
  const found = await findPlacePhotos(queries, { apiKey, deadline: Date.now() + 60_000, concurrency: 4 });
  const rows: Row[] = [];
  for (const q of queries) {
    const photo = found.get(q.trim()) ?? null;
    let src: string | null = null;
    if (photo) {
      const r = await fetch(`https://places.googleapis.com/v1/${photo.name}/media?maxWidthPx=800&skipHttpRedirect=true`, {
        headers: { "X-Goog-Api-Key": apiKey },
      });
      src = r.ok ? (await r.json()).photoUri ?? null : null;
    }
    rows.push({ label: q, photo, src });
    console.log(`${photo ? "photo" : "none "}  ${q}`);
  }
  await Deno.writeTextFile(out, sheet("Places photo check", rows));
}

function connection() {
  let env: Record<string, string> = {};
  try {
    env = Object.fromEntries(Deno.readTextFileSync(new URL("../.env", import.meta.url)).split("\n")
      .filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim().replace(/^"|"$/g, "")]));
  } catch { /* no .env */ }
  const url = Deno.env.get("SUPABASE_URL") || env.VITE_SUPABASE_URL;
  const key = Deno.env.get("SUPABASE_ANON_KEY") || env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Need SUPABASE_URL and SUPABASE_ANON_KEY (env or repo .env)");
  return { url, key };
}

async function tripMode(trip: typeof DEFAULT_TRIP, out: string) {
  const { url, key } = connection();
  const response = await fetch(`${url}/functions/v1/add-trip-pictures`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ ...trip, debug: true }),
  });
  if (!response.ok) throw new Error(`add-trip-pictures answered ${response.status}: ${await response.text()}`);
  const body = await response.json() as {
    moments: { title: string; effort?: string; photo: PlacePhoto | null }[];
    days: { dayNumber: number; effort?: string; photo: PlacePhoto | null; travel?: { from: string; to: string; mode: string } | null }[];
    debug?: {
      places: { for: string; place: string | null }[];
      searches: { query: string; status: number | string; picked: string | null; candidates: { name: string; primaryType: string | null; types: string[]; photos: number; verdict: string }[] }[];
    };
  };
  const src = (p: PlacePhoto | null) => p ? `${url}/functions/v1/place-photo?name=${encodeURIComponent(p.name)}&w=800` : null;
  const rows: Row[] = [
    ...body.moments.map(m => ({ label: m.title, detail: m.effort, photo: m.photo, src: src(m.photo) })),
    ...body.days.map(d => ({
      label: `Day ${d.dayNumber}: ${trip.days.find(x => x.dayNumber === d.dayNumber)?.title ?? ""}`,
      detail: [d.effort, d.travel ? `${d.travel.mode}: ${d.travel.from} → ${d.travel.to}` : ""].filter(Boolean).join(" · "),
      photo: d.photo,
      src: src(d.photo),
    })),
  ];
  for (const r of rows) console.log(`${r.photo ? "photo" : "none "}  ${r.label}  —  ${r.detail ?? ""}`);
  // What each one was searched as, and what Google answered.
  if (body.debug) {
    console.log("\nSearched as:");
    for (const p of body.debug.places) console.log(`  ${p.for}  →  ${p.place ?? "(no place: not searched)"}`);
    console.log("\nSearches:");
    for (const sr of body.debug.searches) {
      console.log(`  "${sr.query}"  [${sr.status}]  picked: ${sr.picked ?? "nothing"}`);
      for (const c of sr.candidates) {
        console.log(`      ${c.verdict.padEnd(36)} ${c.name}  (${c.primaryType ?? "-"}; ${c.types.join(", ")}; ${c.photos} photos)`);
      }
    }
  }
  await Deno.writeTextFile(out, sheet(`Trip pictures: ${trip.destination}`, rows));
}

const [mode = "places", input, outArg] = Deno.args;
const out = outArg ?? "trip-photos.html";
if (mode === "places") {
  await placesMode(input ? JSON.parse(await Deno.readTextFile(input)) : DEFAULT_QUERIES, out);
} else if (mode === "trip") {
  await tripMode(input ? JSON.parse(await Deno.readTextFile(input)) : DEFAULT_TRIP, out);
} else {
  console.error("Usage: deno run -A scripts/check-trip-photos.ts places|trip [input.json] [out.html]");
  Deno.exit(2);
}
console.log(`Wrote ${out}`);
