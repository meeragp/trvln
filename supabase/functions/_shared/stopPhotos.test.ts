import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { CostTracker } from "./costs.ts";
import { applyScores, pickBestPhotos } from "./photoJudge.ts";
import { rankPhotos } from "./placePhotos.ts";
import { findStopPhotos } from "./stopPhotos.ts";

const raw = (place: string, id: string, w = 1600, h = 1000) => ({ name: `places/${place}/photos/${id}`, widthPx: w, heightPx: h });
const p = (id: string) => ({ name: `places/P/photos/${id}`, placeId: "P", attributions: [] });

Deno.test("applyScores: best first, poor ones dropped, no scores is a failure", () => {
  const groups = [{ label: "A", photos: [p("menu"), p("ok"), p("great")] }, { label: "B", photos: [p("dark")] }];
  const out = applyScores({ scores: { "1a": 2, "1b": 6, "1c": 9, "2a": 3 } }, groups);
  assertEquals(out?.map(g => g.map(x => x.photo.name.split("/").pop())), [["great", "ok"], []]);
  assertEquals(applyScores({}, groups), null);
  assertEquals(applyScores({ scores: {} }, groups), null);
});

Deno.test("rankPhotos: small photos and panoramas come after large landscape ones", () => {
  const ranked = rankPhotos([raw("P", "small", 640, 480), raw("P", "pano", 6000, 1000), raw("P", "large")]);
  assertEquals(ranked.map(x => (x.name as string).split("/").pop()), ["large", "small", "pano"]);
});

// Google and Gemini, faked: one set of scores per round; null makes the judge fail.
async function withFakes<T>(rounds: Record<string, number>[] | null, run: () => Promise<T>) {
  const real = globalThis.fetch;
  const seen: string[] = [];
  let round = 0;
  globalThis.fetch = ((url: string | URL) => {
    const u = String(url);
    seen.push(u);
    if (u.includes("/media")) return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/jpeg" } }));
    if (u.includes("/v1/places/bistro")) return Promise.resolve(Response.json({ id: "bistro", displayName: { text: "Desert Bistro" }, photos: [raw("bistro", "menu"), raw("bistro", "room"), raw("bistro", "hero")] }));
    if (u.includes("/v1/places/wrong")) return Promise.resolve(Response.json({ id: "wrong", displayName: { text: "City Parking" }, photos: [raw("wrong", "x")] }));
    if (u.includes("/v1/places/down")) return Promise.resolve(new Response("quota", { status: 429 }));
    const scores = rounds?.[round++];
    return Promise.resolve(scores
      ? Response.json({ choices: [{ message: { content: JSON.stringify({ scores }) } }], usage: { prompt_tokens: 10, total_tokens: 20 } })
      : new Response("bad", { status: 400 }));
  }) as typeof fetch;
  try { return { out: await run(), seen }; } finally { globalThis.fetch = real; }
}

const stops = [
  { placeId: "bistro", label: "Dinner: Desert Bistro", names: ["Desert Bistro"] },
  { placeId: "wrong", label: "Mesa Arch", names: ["Mesa Arch"] },
  { placeId: "down", label: "Corona Arch", names: ["Corona Arch"] },
];
const keys = { placesKey: "k", geminiKey: "g" };

Deno.test("findStopPhotos: the best-looking photo, none of a place with another name, and a failed lookup left out", async () => {
  const costs = new CostTracker();
  const { out, seen } = await withFakes([{ "1a": 1 }, { "1a": 9 }], () =>
    findStopPhotos(stops, { ...keys, costs, avoid: ["places/bistro/photos/hero"] }));
  assertEquals(out?.bistro?.name, "places/bistro/photos/room");
  assertEquals(out?.wrong, null);
  assert(!("down" in out!));
  // A great second photo is only looked for because the first is poor, and
  // the photo already on the page is not paid for.
  assertEquals(seen.filter(u => u.includes("/media")).length, 2);
  assertEquals(costs.summary().by_phase.stop_photos_details, 0.051);
});

Deno.test("findStopPhotos: photos that could not be judged are not shown, or written off", async () => {
  const { out } = await withFakes(null, () => findStopPhotos(stops, keys));
  assert(!("bistro" in out!));
});

Deno.test("findStopPhotos: a known name costs no lookup, and a great first photo is the only one paid for", async () => {
  const costs = new CostTracker();
  const { out, seen } = await withFakes([{ "1a": 8 }], () =>
    findStopPhotos([{ ...stops[0], placeName: "Desert Bistro" }], { ...keys, costs }));
  assertEquals(out?.bistro?.name, "places/bistro/photos/menu");
  assertEquals(seen.filter(u => u.includes("/media")).length, 1);
  assertEquals(costs.summary().by_phase.stop_photos_details, undefined);
  assertEquals(costs.summary().by_phase.stop_photos_judge_thumbnails, 0.007);
});

Deno.test("findStopPhotos: a decent first photo stands when the others can't be judged", async () => {
  const { out } = await withFakes([{ "1a": 7 }], () => findStopPhotos([stops[0]], keys));
  assertEquals(out?.bistro?.name, "places/bistro/photos/menu");
});

Deno.test("pickBestPhotos: a place shown twice has two photos looked at first", async () => {
  const photos = ["a", "b", "c"].map(p);
  const { out, seen } = await withFakes([{ "1a": 8, "1b": 9 }], () => pickBestPhotos([{ label: "Arches", photos, need: 2 }], keys));
  assertEquals(out[0]?.map(x => x.name.split("/").pop()), ["b", "a"]);
  assertEquals(seen.filter(u => u.includes("/media")).length, 2);
});
