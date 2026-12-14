import { deepStrictEqual as assertEquals, ok as assert, strictEqual } from "node:assert/strict";
import { ideaLabel, isFetchable, parseIdea, processIdea, readIdentify, readMapsUrl, readPageMeta, type IdeaDeps } from "./inspiration.ts";

Deno.test("parseIdea finds the link in whatever was pasted and keeps the rest as a note", () => {
  assertEquals(parseIdea("omg we HAVE to go here https://vm.tiktok.com/ZMabc123/ 😍"), {
    kind: "tiktok", url: "https://vm.tiktok.com/ZMabc123/", placeName: null, rest: "omg we HAVE to go here 😍",
  });
  assertEquals(parseIdea("https://www.instagram.com/reel/C1x2y3/?igsh=abc").kind, "instagram");
  strictEqual(parseIdea("maps.app.goo.gl/Xy12Ab")!.kind, "maps");
  strictEqual(parseIdea("maps.app.goo.gl/Xy12Ab")!.url, "https://maps.app.goo.gl/Xy12Ab");
  strictEqual(parseIdea("https://www.google.com/maps/place/Monte+Alb%C3%A1n/@17.04,-96.76,15z")!.kind, "maps");
  strictEqual(parseIdea("https://maps.google.com/?q=Casa+Oaxaca")!.kind, "maps");
  strictEqual(parseIdea("Look: https://www.eater.com/maps/best-oaxaca-restaurants.")!.url, "https://www.eater.com/maps/best-oaxaca-restaurants");
  strictEqual(parseIdea("https://www.eater.com/maps/best-oaxaca-restaurants")!.kind, "link");
  assertEquals(parseIdea("  Monte Albán  "), { kind: "place", url: null, placeName: "Monte Albán", rest: null });
  strictEqual(parseIdea("   "), null);
  strictEqual(parseIdea("12345"), null);
  strictEqual(parseIdea("javascript:alert(1)")!.kind, "place"); // no link: just text, never fetched
});

Deno.test("readMapsUrl reads names and coordinates from long Maps links", () => {
  assertEquals(readMapsUrl("https://www.google.com/maps/place/Monte+Alb%C3%A1n/@17.0436,-96.7678,15z/data=!4m6"), { name: "Monte Albán", lat: 17.0436, lng: -96.7678 });
  assertEquals(readMapsUrl("https://maps.google.com/?q=Casa+Oaxaca,+Oaxaca"), { name: "Casa Oaxaca, Oaxaca", lat: null, lng: null });
  assertEquals(readMapsUrl("https://www.google.com/maps/search/?api=1&query=17.06,-96.72"), { name: null, lat: 17.06, lng: -96.72 });
  assertEquals(readMapsUrl("https://maps.app.goo.gl/Xy12Ab"), { name: null, lat: null, lng: null });
});

Deno.test("readPageMeta prefers Open Graph tags and decodes entities", () => {
  const html = `<html><head><title>Fallback</title>
    <meta property="og:title" content="The 18 Best Restaurants in Oaxaca &amp; Beyond">
    <meta name="description" content="Mole, tlayudas &#39;n more">
    <meta property="og:site_name" content="Eater"><meta property="og:image" content="https://x/y.jpg"></head>`;
  assertEquals(readPageMeta(html), {
    title: "The 18 Best Restaurants in Oaxaca & Beyond", description: "Mole, tlayudas 'n more", siteName: "Eater", image: "https://x/y.jpg",
  });
  strictEqual(readPageMeta("<title>Only a title</title>").title, "Only a title");
  // Apostrophes inside double quotes, content before property, a ">" inside a value.
  strictEqual(readPageMeta(`<meta property="og:title" content="Lisbon's best">`).title, "Lisbon's best");
  strictEqual(readPageMeta(`<meta content='Say "hi" > bye' property='og:title'>`).title, `Say "hi" > bye`);
});

Deno.test("isFetchable only lets the server fetch public web hosts", () => {
  assert(isFetchable("https://www.eater.com/maps/x"));
  assert(isFetchable("http://example.org/"));
  for (const bad of [
    "http://localhost:8080/", "http://127.0.0.1/", "http://10.0.0.5/admin", "http://[::1]/", "http://169.254.169.254/latest",
    "https://db.internal/", "https://printer.local/", "ftp://example.org/", "https://user:pw@example.org/",
    "https://example.org:8443/", "https://abc.supabase.co/rest/v1/", "http://intranet/",
  ]) assert(!isFetchable(bad), bad);
});

const at = (name: string) => ({ location: { lat: 17, lng: -96.7 }, placeId: `id:${name}` });

Deno.test("processIdea: a typed place is looked up near the destination", async () => {
  const asked: string[] = [];
  const r = await processIdea(
    { kind: "place", url: null, placeName: "Monte Albán", note: null, destination: "Oaxaca, Mexico" },
    { lookupPlace: async q => { asked.push(q); return at(q); } },
  );
  assertEquals(asked, ["Monte Albán, Oaxaca, Mexico"]);
  assertEquals(r, { status: "ready", extracted: null, place: { name: "Monte Albán", placeId: "id:Monte Albán, Oaxaca, Mexico", lat: 17, lng: -96.7 } });
});

Deno.test("processIdea: a short Maps link is followed to its place", async () => {
  const deps: IdeaDeps = {
    resolveRedirect: async () => "https://www.google.com/maps/place/Levadura+de+Olla/@17.065,-96.72,17z",
    lookupPlace: async () => null,
  };
  const r = await processIdea({ kind: "maps", url: "https://maps.app.goo.gl/Xy12Ab", placeName: null, note: null, destination: "Oaxaca" }, deps);
  assertEquals(r.place, { name: "Levadura de Olla", lat: 17.065, lng: -96.72 });
  const unreadable = await processIdea({ kind: "maps", url: "https://maps.app.goo.gl/zz", placeName: null, note: null, destination: "" }, { resolveRedirect: async () => null });
  strictEqual(unreadable.status, "error");
});

Deno.test("processIdea: a TikTok goes through the video service and the identifier", async () => {
  let identified: { text: string; imageUrls: string[]; destination: string } | null = null;
  const deps: IdeaDeps = {
    extractVideo: async () => ({ frameUrls: ["f1", "f2", "f3", "f4", "f5", "f6", "f7"], thumbnailUrl: "thumb", caption: "best tlayudas in Oaxaca 🔥 @tlayudaslibres" }),
    identify: async input => { identified = input; return { summary: "late-night tlayuda stand", places: [{ name: "Tlayudas Libres", kind: "restaurant", confidence: "high" }] }; },
    lookupPlace: async q => at(q),
  };
  const r = await processIdea({ kind: "tiktok", url: "https://vm.tiktok.com/x/", placeName: null, note: "for the last night", destination: "Oaxaca" }, deps);
  strictEqual(r.status, "ready");
  assertEquals(identified!.imageUrls.length, 6);
  assert(identified!.text.includes("best tlayudas") && identified!.text.includes("for the last night"));
  assertEquals(r.place, { name: "Tlayudas Libres", kind: "restaurant", placeId: "id:Tlayudas Libres, Oaxaca", lat: 17, lng: -96.7 });
  assertEquals([r.extracted!.thumbnailUrl, r.extracted!.summary], ["thumb", "late-night tlayuda stand"]);

  // Only low-confidence guesses: no place, but the idea is still ready with what the video showed.
  const unsure = await processIdea({ kind: "instagram", url: "https://instagram.com/p/x", placeName: null, note: null, destination: "Oaxaca" }, {
    ...deps, identify: async () => ({ summary: "a rooftop at sunset", places: [{ name: "Somewhere", confidence: "low" }] }),
  });
  assertEquals([unsure.status, unsure.place], ["ready", null]);

  // The service being down is an error, not a throw.
  const down = await processIdea({ kind: "tiktok", url: "https://vm.tiktok.com/x/", placeName: null, note: null, destination: "" }, {
    extractVideo: async () => { throw new Error("503"); },
  });
  assertEquals([down.status, down.error], ["error", "processing_failed"]);
});

Deno.test("processIdea: any other link is read by its title and description, and only if fetchable", async () => {
  const fetched: string[] = [];
  const deps: IdeaDeps = {
    fetchPage: async url => { fetched.push(url); return `<meta property="og:title" content="Hierve el Agua day trip guide">`; },
    identify: async ({ text, imageUrls }) => ({ summary: text.slice(0, 20), places: imageUrls.length ? [] : [{ name: "Hierve el Agua", kind: "activity", confidence: "high" }] }),
    lookupPlace: async q => at(q),
  };
  const r = await processIdea({ kind: "link", url: "https://blog.example.com/hierve", placeName: null, note: null, destination: "Oaxaca" }, deps);
  assertEquals([r.status, r.place?.name, r.extracted?.title], ["ready", "Hierve el Agua", "Hierve el Agua day trip guide"]);
  const blocked = await processIdea({ kind: "link", url: "http://169.254.169.254/latest/meta-data", placeName: null, note: null, destination: "" }, deps);
  assertEquals([blocked.status, fetched.length], ["error", 1]);
});

Deno.test("readIdentify accepts fenced JSON and drops junk", () => {
  assertEquals(readIdentify('```json\n{"summary":"x","places":[{"name":"A","kind":"restaurant","confidence":"high"},{"name":""},5]}\n```'),
    { summary: "x", places: [{ name: "A", kind: "restaurant", confidence: "high" }] });
  assertEquals(readIdentify("not json"), { summary: "", places: [] });
});

Deno.test("ideaLabel names the place when known, else what was pasted", () => {
  strictEqual(ideaLabel({ kind: "tiktok", url: "u", place_name: null, place: { name: "Tlayudas Libres" }, extracted: null }), "Tlayudas Libres");
  strictEqual(ideaLabel({ kind: "link", url: "u", place_name: null, place: null, extracted: { title: "Guide" } }), "Guide");
  strictEqual(ideaLabel({ kind: "instagram", url: "u", place_name: null, place: null, extracted: null }), "An Instagram post");
});
