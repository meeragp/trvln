import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { CostTracker } from "./costs.ts";
import { dropOutliers, geocodeDays, knownPlaceCoords, locatePlace, restoreCoords, takeCoords } from "./geocode.ts";
import type { CityDining } from "./research.ts";

type Json = Record<string, unknown>;

const makeDay = (): Json => ({
  dayNumber: 1,
  title: "Old town",
  location: "Porto",
  periods: [
    {
      label: "Morning",
      activities: [
        { name: "Livraria Lello", mapQuery: "Livraria Lello", description: "" },
        { name: "Wander Ribeira", description: "No single place" },
      ],
      dining: [
        { name: "Manteigaria", description: "", isPrimary: true },
        { name: "Café Santiago", description: "", isPrimary: false },
      ],
    },
    {
      label: "Afternoon",
      activities: [{ name: "Clérigos Tower", mapQuery: "Torre dos Clérigos, Porto", description: "" }],
      dining: [{ name: "Cantinho do Avillez", description: "", isPrimary: true }],
    },
  ],
});

// Records every query and answers from a lookup table; unknown queries get no
// result. As Google does, the search answers with ids only, and each id is then
// asked for its location.
function stubPlaces(answers: Record<string, { lat: number; lng: number }>) {
  const queries: string[] = [];
  const located: string[] = [];
  const masks = new Set<string>();
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const mask = new Headers(init?.headers).get("X-Goog-FieldMask");
    masks.add(`${url.endsWith(":searchText") ? "search" : "details"}: ${mask}`);
    let body: unknown = {};
    if (url.endsWith(":searchText")) {
      const q = JSON.parse(String(init?.body)).textQuery as string;
      queries.push(q);
      if (answers[q]) body = { places: [{ id: `id:${q}` }] };
    } else {
      const id = decodeURIComponent(url.split("/places/")[1]);
      located.push(id);
      const hit = answers[id.replace(/^id:/, "")];
      if (hit) body = { location: { latitude: hit.lat, longitude: hit.lng } };
    }
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  }) as typeof fetch;
  return { queries, located, masks, restore: () => { globalThis.fetch = realFetch; } };
}

const at = (day: Json, p: number, kind: "activities" | "dining", i: number) =>
  ((day.periods as Json[])[p][kind] as Json[])[i];

Deno.test("pins every activity and primary meal, but pays for no meal alternatives", async () => {
  const stub = stubPlaces({
    "Livraria Lello, Porto": { lat: 41.1469, lng: -8.6149 },
    "Torre dos Clérigos, Porto": { lat: 41.1456, lng: -8.6146 },
    "Manteigaria, Porto": { lat: 41.1488, lng: -8.6062 },
    // No mapQuery on this one: searched by its own name in the day's town.
    "Wander Ribeira, Porto": { lat: 41.1407, lng: -8.6132 },
  });
  try {
    const day = makeDay();
    const costs = new CostTracker();
    await geocodeDays([day], { apiKey: "k", costs });

    assertEquals(at(day, 0, "activities", 0).coords, { lat: 41.1469, lng: -8.6149, placeId: "id:Livraria Lello, Porto" });
    assertEquals(at(day, 0, "activities", 1).coords, { lat: 41.1407, lng: -8.6132, placeId: "id:Wander Ribeira, Porto" });
    assert(at(day, 0, "dining", 0).coords);
    assertEquals(at(day, 0, "dining", 1).coords, undefined);
    // The query already names its town, so the day's location is not appended twice.
    assert(stub.queries.includes("Torre dos Clérigos, Porto"));
    assert(!stub.queries.some(q => q.includes("Café Santiago")));
    // The search is free only while it asks for nothing but the id; only the
    // places it found are paid for. (Cantinho do Avillez found nothing.)
    assertEquals([...stub.masks].sort(), ["details: location", "search: places.id"]);
    assertEquals([stub.queries.length, stub.located.length], [5, 4]);
    assertEquals(costs.summary().by_phase, { places_geocode: 0.02 });
  } finally {
    stub.restore();
  }
});

Deno.test("meals the dining backbone already located cost nothing, alternatives included", async () => {
  const stub = stubPlaces({});
  try {
    const known = knownPlaceCoords([{
      city: "Porto",
      meals: {
        Breakfast: [
          { name: "Manteigaria", rating: 4.7, ratingCount: 900, price: "$", address: "", mapsUrl: "", coords: { lat: 41.1, lng: -8.6 } },
          { name: "Café Santiago", rating: 4.5, ratingCount: 900, price: "$", address: "", mapsUrl: "", coords: { lat: 41.2, lng: -8.6 } },
        ],
      },
    }] as CityDining[]);
    const day = makeDay();
    await geocodeDays([day], { apiKey: "k", known });
    assertEquals(at(day, 0, "dining", 0).coords, { lat: 41.1, lng: -8.6 });
    assertEquals(at(day, 0, "dining", 1).coords, { lat: 41.2, lng: -8.6 });
    assert(!stub.queries.some(q => q.startsWith("Manteigaria")));
  } finally {
    stub.restore();
  }
});

Deno.test("without an API key nothing is fetched and nothing throws", async () => {
  const stub = stubPlaces({});
  try {
    const day = makeDay();
    await geocodeDays([day], { apiKey: undefined });
    assertEquals(stub.queries.length, 0);
  } finally {
    stub.restore();
  }
});

Deno.test("a lookup that lands in another city is dropped as an outlier", () => {
  const porto = [{ lat: 41.14, lng: -8.61 }, { lat: 41.15, lng: -8.62 }, { lat: 41.145, lng: -8.6 }];
  const lisbon = { lat: 38.72, lng: -9.14 };
  const bad = dropOutliers([...porto, lisbon]);
  assert(bad.has(lisbon));
  assertEquals(bad.size, 1);
});

Deno.test("coordinates survive an edit by name and are not sent to the model", () => {
  const day = makeDay();
  at(day, 0, "activities", 0).coords = { lat: 1, lng: 2 };
  const saved = takeCoords([day]);
  assertEquals(at(day, 0, "activities", 0).coords, undefined);

  const edited = makeDay();
  (at(edited, 0, "activities", 0) as Json).name = "LIVRARIA LELLO";
  restoreCoords([edited], saved);
  assertEquals(at(edited, 0, "activities", 0).coords, { lat: 1, lng: 2 });
});

Deno.test("out of time: no lookups start, and the log says why instead of a bare 0", async () => {
  const stub = stubPlaces({ "Livraria Lello, Porto": { lat: 41.1469, lng: -8.6149 } });
  const logs: string[] = [];
  const realLog = console.log;
  console.log = (...a: unknown[]) => { logs.push(a.join(" ")); };
  try {
    const day = makeDay();
    await geocodeDays([day], { apiKey: "k", deadline: Date.now() - 1 });
    assertEquals(stub.queries.length, 0);
    assert(logs.some(l => /0\/5 paid stop\(s\) pinned with 0 request\(s\); 5 skipped: out of time/.test(l)), logs.join("\n"));
  } finally {
    console.log = realLog;
    stub.restore();
  }
});

Deno.test("a place looked up twice is paid for once, and one not found is free", async () => {
  const stub = stubPlaces({ "Lisbon Airport": { lat: 38.77, lng: -9.13 } });
  try {
    let paid = 0;
    const count = () => { paid++; };
    const first = await locatePlace("Lisbon Airport", "k", count);
    assertEquals(first, { lat: 38.77, lng: -9.13, placeId: "id:Lisbon Airport" });
    assertEquals(await locatePlace("lisbon airport", "k", count), first);
    assertEquals(await locatePlace("Nowhere At All", "k", count), null);
    assertEquals(paid, 1);
  } finally {
    stub.restore();
  }
});
