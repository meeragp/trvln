import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { CostTracker } from "./costs.ts";
import { assignPhotos, findPlacePhotos, namesMatch, rankPhotos, samePhoto, pickPhoto, pickPlace, placeVerdict, toPlacePhoto, type PlaceSearchTrace } from "./placePhotos.ts";

const photo = (id: string, w = 1600, h = 1000, by = "Ana") => ({
  name: `places/P/photos/${id}`,
  widthPx: w,
  heightPx: h,
  authorAttributions: [{ displayName: by, uri: "https://maps.google.com/maps/contrib/1" }],
});

Deno.test("namesMatch: shares a real word with the place part of the query", () => {
  assert(namesMatch("Laguna Miscanti, Antofagasta, Chile", "Laguna Miscanti"));
  assert(namesMatch("El Tatio Geysers, Chile", "Geysers del Tatio"));
  // Filler words alone are not a match.
  assert(!namesMatch("Valle de la Luna, Chile", "Parque de la Ciudad"));
  assert(!namesMatch("Isla Incahuasi, Bolivia", "Hostal Los Andes"));
});

Deno.test("namesMatch: the kind of place alone does not name it", () => {
  assert(!namesMatch("Laguna Churup, Huaraz, Peru", "Laguna Miscanti"));
  assert(namesMatch("Laguna Churup, Huaraz, Peru", "Laguna Churup"));
  // Unless the kind is all the name there is.
  assert(namesMatch("Four Lagunas, Huaraz, Peru", "Cuatro Lagunas"));
});

Deno.test("pickPlace: passes over a place far from everywhere the trip goes", () => {
  const at = (id: string, latitude: number, longitude: number) => ({
    id, displayName: { text: "Four Lakes" }, types: ["tourist_attraction"], photos: [photo(id)], location: { latitude, longitude },
  });
  const trip = [{ lat: -9.53, lng: -77.53 }, { lat: -16.5, lng: -68.15 }];
  const alaska = at("alaska", 63.5, -150.9);
  const huaraz = at("huaraz", -9.4, -77.4);
  assertEquals(pickPlace([alaska, huaraz], "Four Lakes, Huaraz, Peru", true, trip)?.id, "huaraz");
  assertEquals(pickPlace([alaska], "Four Lakes, Huaraz, Peru", true, trip), null);
  assertEquals(placeVerdict(alaska, 0, "Four Lakes, Huaraz, Peru", true, trip), "far from the trip");
  // Nothing to measure from, nothing ruled out.
  assertEquals(pickPlace([alaska], "Four Lakes")?.id, "alaska");
});

Deno.test("pickPlace: skips businesses named after the sight", () => {
  const places = [
    { id: "agency", displayName: { text: "Valle de la Luna Tours" }, types: ["travel_agency", "point_of_interest"], photos: [photo("a")] },
    { id: "hotel", displayName: { text: "Hotel Valle de la Luna" }, primaryType: "hotel", photos: [photo("b")] },
    { id: "sight", displayName: { text: "Valle de la Luna" }, types: ["tourist_attraction"], photos: [photo("c")] },
  ];
  assertEquals(pickPlace(places, "Valle de la Luna, San Pedro de Atacama, Chile")?.id, "sight");
});

Deno.test("pickPlace: keeps a sight that also has a ticket office or car park", () => {
  const park = {
    id: "luna", displayName: { text: "Valle de la Luna" }, primaryType: "national_park",
    types: ["national_park", "tourist_information_center", "parking", "tourist_attraction"], photos: [photo("l")],
  };
  assertEquals(pickPlace([park], "Valle de la Luna, San Pedro de Atacama, Chile")?.id, "luna");
  // A business by its main type is still passed over, whatever else it is filed under.
  const agency = { id: "agency", displayName: { text: "Valle de la Luna Expeditions" }, primaryType: "travel_agency", types: ["travel_agency", "tourist_attraction"], photos: [photo("a")] };
  assertEquals(pickPlace([agency], "Valle de la Luna, Chile"), null);
});

Deno.test("pickPlace: trusts Google's top answer under another language's name only when it is a sight", () => {
  const sight = { id: "trains", displayName: { text: "Cementerio de Trenes" }, types: ["tourist_attraction"], photos: [photo("t")] };
  assertEquals(pickPlace([sight], "Train cemetery, Uyuni, Bolivia")?.id, "trains");
  // The same name mismatch further down the list is not trusted...
  const other = { id: "museum", displayName: { text: "Museo Ferroviario" }, types: ["museum"], photos: [photo("m")] };
  assertEquals(pickPlace([{ id: "x", displayName: { text: "Uyuni" }, types: ["locality"], photos: [] }, other], "Train cemetery, Uyuni"), null);
  // ...nor a top answer that is not a sight.
  assertEquals(pickPlace([{ id: "road", displayName: { text: "Ruta 5" }, types: ["route"], photos: [photo("r")] }], "Train cemetery, Uyuni"), null);
});

Deno.test("pickPlace: a place without photos is passed over", () => {
  const places = [
    { id: "bare", displayName: { text: "Laguna Colorada" }, types: ["natural_feature"], photos: [] },
    { id: "full", displayName: { text: "Laguna Colorada" }, types: ["natural_feature"], photos: [photo("f")] },
  ];
  assertEquals(pickPlace(places, "Laguna Colorada, Bolivia")?.id, "full");
});

Deno.test("pickPhoto: prefers the first landscape photo among the first few", () => {
  assertEquals(pickPhoto([photo("tall", 800, 1200), photo("square", 1000, 1000), photo("wide", 1600, 900)])?.name, "places/P/photos/wide");
  assertEquals(pickPhoto([photo("tall", 800, 1200)])?.name, "places/P/photos/tall");
  assertEquals(pickPhoto([]), null);
});

Deno.test("toPlacePhoto: keeps the credit and refuses anything but a photo name", () => {
  const place = { id: "P" };
  assertEquals(toPlacePhoto(place, photo("ok")), {
    name: "places/P/photos/ok",
    placeId: "P",
    width: 1600,
    height: 1000,
    attributions: [{ displayName: "Ana", uri: "https://maps.google.com/maps/contrib/1" }],
  });
  assertEquals(toPlacePhoto(place, { name: "https://evil.example/x.jpg" }), null);
});

Deno.test("findPlacePhotos: searches each place once, biased to the trip, and counts the cost", async () => {
  const seen: { query: string; bias: unknown; mask: string | null }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    seen.push({ query: body.textQuery, bias: body.locationBias, mask: new Headers(init.headers).get("X-Goog-FieldMask") });
    const places = body.textQuery.startsWith("Nowhere")
      ? []
      : [{ id: "S", displayName: { text: body.textQuery.split(",")[0] }, types: ["tourist_attraction"], photos: [photo("p")] }];
    return Promise.resolve(new Response(JSON.stringify({ places })));
  }) as typeof fetch;
  try {
    const costs = new CostTracker();
    const out = await findPlacePhotos(
      ["Laguna Miscanti, Chile", "Laguna Miscanti, Chile", "Nowhere Special"],
      { apiKey: "k", near: { lat: -23.7, lng: -67.8 }, deadline: Date.now() + 5_000, costs },
    );
    // Nowhere Special finds nothing, so it is searched again for attractions only.
    assertEquals(seen.map(x => x.query), ["Laguna Miscanti, Chile", "Nowhere Special", "Nowhere Special"]);
    assert(seen[0].mask?.includes("places.photos"));
    assertEquals(seen[0].bias, { circle: { center: { latitude: -23.7, longitude: -67.8 }, radius: 50_000 } });
    assertEquals(out.get("Laguna Miscanti, Chile")?.name, "places/P/photos/p");
    assertEquals(out.get("Nowhere Special"), null);
    // Three Text Searches at the Pro tier.
    assertEquals(costs.summary().by_phase.trip_photos, 0.105);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("findPlacePhotos: no key, no searches", async () => {
  const out = await findPlacePhotos(["Machu Picchu"], { apiKey: undefined, deadline: Date.now() + 1_000 });
  assertEquals(out.size, 0);
});

Deno.test("placeVerdict: says why each result is passed over", () => {
  const q = "Valle de la Luna, San Pedro de Atacama, Chile";
  assertEquals(placeVerdict({ id: "a", displayName: { text: "Valle de la Luna" }, photos: [] }, 0, q), "no photos");
  assertEquals(placeVerdict({ id: "b", displayName: { text: "Luna Tours" }, primaryType: "travel_agency", photos: [photo("b")] }, 0, q), "a business");
  assertEquals(placeVerdict({ id: "c", displayName: { text: "Ruta 23" }, types: ["route"], photos: [photo("c")] }, 1, q), "name does not match");
  assertEquals(placeVerdict({ id: "d", displayName: { text: "Valle de la Luna" }, types: ["tourist_attraction"], photos: [photo("d")] }, 0, q), "ok");
});

Deno.test("findPlacePhotos: reports each search when asked to", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({
    places: [
      { id: "shop", displayName: { text: "Valle de la Luna Tours" }, primaryType: "travel_agency", photos: [photo("s")] },
      { id: "luna", displayName: { text: "Valle de la Luna" }, primaryType: "tourist_attraction", types: ["tourist_attraction"], photos: [photo("l")] },
    ],
  })))) as typeof fetch;
  try {
    const traces: PlaceSearchTrace[] = [];
    await findPlacePhotos(["Valle de la Luna, Chile"], { apiKey: "k", deadline: Date.now() + 5_000, trace: t => traces.push(t) });
    assertEquals(traces.length, 1);
    assertEquals(traces[0].picked, "Valle de la Luna");
    assertEquals(traces[0].candidates.map(c => c.verdict), ["a business", "ok"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("findPlacePhotos: searches again for attractions only when only a road comes back", async () => {
  const bodies: Record<string, unknown>[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    bodies.push(body);
    const places = body.includedType === "tourist_attraction"
      ? [{ id: "park", displayName: { text: "Valley of the Moon" }, primaryType: "tourist_attraction", types: ["tourist_attraction"], photos: [photo("v")] }]
      : [{ id: "road", displayName: { text: "Valle de La Luna" }, types: ["route"], photos: [] }];
    return Promise.resolve(new Response(JSON.stringify({ places })));
  }) as typeof fetch;
  try {
    const traces: PlaceSearchTrace[] = [];
    const q = "Valle de la Luna, Antofagasta, Chile";
    const out = await findPlacePhotos([q], { apiKey: "k", deadline: Date.now() + 5_000, trace: t => traces.push(t) });
    assertEquals(out.get(q)?.placeId, "park");
    assertEquals(bodies.length, 2);
    assertEquals(bodies[0].includedType, undefined);
    assertEquals([bodies[1].includedType, bodies[1].strictTypeFiltering], ["tourist_attraction", true]);
    assertEquals(traces.map(t => t.picked), [null, "Valley of the Moon"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("findPlacePhotos: a failed search is not searched again", async () => {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => { calls++; return Promise.resolve(new Response("quota", { status: 429 })); }) as typeof fetch;
  try {
    const out = await findPlacePhotos(["El Tatio, Chile"], { apiKey: "k", deadline: Date.now() + 5_000 });
    assertEquals(out.get("El Tatio, Chile"), null);
    assertEquals(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("findPlacePhotos: the attractions-only search does not take an attraction of another name", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    const places = body.includedType
      ? [{ id: "other", displayName: { text: "Plaza de Armas" }, primaryType: "tourist_attraction", types: ["tourist_attraction"], photos: [photo("o")] }]
      : [];
    return Promise.resolve(new Response(JSON.stringify({ places })));
  }) as typeof fetch;
  try {
    const q = "New Year's Eve seafood dinner, Puerto Natales, Chile";
    const out = await findPlacePhotos([q], { apiKey: "k", deadline: Date.now() + 5_000 });
    assertEquals(out.get(q), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("rankPhotos: landscape photos first, then the rest, in Google's order", () => {
  const ranked = rankPhotos([photo("tall1", 800, 1200), photo("wide1"), photo("tall2", 800, 1200), photo("wide2")]);
  assertEquals(ranked.map(p => (p.name as string).split("/").pop()), ["wide1", "wide2", "tall1", "tall2"]);
});

Deno.test("assignPhotos: moments and days at one place get different photos of it", () => {
  const p = (id: string) => ({ name: `places/L/photos/${id}`, placeId: "L", attributions: [] });
  const sets = new Map([["Valle de la Luna", [p("a"), p("b")]], ["El Tatio", [p("t")]]]);
  const out = assignPhotos(["Valle de la Luna", "El Tatio", null, "Valle de la Luna", "El Tatio", "Valle de la Luna"], sets);
  assertEquals(out.map(x => x?.name.split("/").pop() ?? null), ["a", "t", null, "b", "t", "a"]);
});

Deno.test("samePhoto: finds a picked photo again under a new name, by size and author", () => {
  const now = [photo("new1", 1600, 1000, "Ben"), photo("new2", 1600, 1000, "Ana"), photo("new3", 1200, 800, "Ana")];
  assertEquals(samePhoto(now, { width: 1600, height: 1000, by: "Ana" })?.name, "places/P/photos/new2");
  assertEquals(samePhoto(now, { width: 900, height: 600, by: "Ana" }), null);
  assertEquals(samePhoto(now, { width: 0, height: 0, by: "" }), null);
});
