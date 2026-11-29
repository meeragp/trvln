import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import {
  applySafetyVerdicts,
  checkStaySafety,
  describeChanges,
  parseSafetyResponse,
  type StayLocation,
  stayUrl,
} from "./staySafety.ts";

const stays = (): StayLocation[] => [
  {
    location: "Lisbon",
    nights: 4,
    options: [
      { name: "Cheap Inn", type: "Hotel", area: "Badlands, Lisbon", pricePerNight: "$60", url: "x", isPrimary: true },
      { name: "Casa Chiado", type: "Guesthouse", area: "Chiado, Lisbon", pricePerNight: "$90", url: "y", isPrimary: false },
    ],
  },
  {
    location: "Porto",
    nights: 2,
    options: [
      { name: "Ribeira Flat", type: "Vacation rental", area: "Ribeira, Porto", pricePerNight: "$80", url: "z", isPrimary: true },
    ],
  },
];

Deno.test("parseSafetyResponse reads fenced JSON and drops malformed entries", () => {
  const verdicts = parseSafetyResponse('```json\n{"checks":[' +
    '{"location":0,"option":0,"verdict":"unsafe","unsafeArea":"Badlands","reason":"High crime after dark.",' +
    '"replacement":{"name":"Hotel Baixa","type":"Hotel","area":"Baixa, Lisbon","pricePerNight":"$70","why":"Central and safe."}},' +
    '{"location":"x","option":1,"verdict":"safe"},' +
    '{"location":1,"option":0,"verdict":"maybe"}]}\n```');
  assert(verdicts);
  assertEquals(verdicts.length, 2);
  assertEquals(verdicts[0].verdict, "unsafe");
  assertEquals(verdicts[0].replacement?.area, "Baixa, Lisbon");
  assertEquals(verdicts[1].verdict, "unknown");
  assertEquals(parseSafetyResponse("not json"), null);
});

Deno.test("nothing changes when every stay is safe or unknown", () => {
  const input = stays();
  const { stays: out, changes } = applySafetyVerdicts(input, [
    { location: 0, option: 0, verdict: "safe" },
    { location: 1, option: 0, verdict: "unknown" },
  ]);
  assertEquals(out, input);
  assertEquals(changes, []);
});

Deno.test("an unsafe stay is replaced in place, keeping its recommended slot, with a built link", () => {
  const { stays: out, changes } = applySafetyVerdicts(stays(), [{
    location: 0, option: 0, verdict: "unsafe", unsafeArea: "Badlands", reason: "High crime after dark.",
    replacement: { name: "Hotel Baixa", type: "Hotel", area: "Baixa, Lisbon", pricePerNight: "$70", why: "Central and safe." },
  }], { checkin: "2027-05-01", checkout: "2027-05-05" });
  const lisbon = out[0].options;
  assertEquals(lisbon.map(o => o.name), ["Hotel Baixa", "Casa Chiado"]);
  assertEquals(lisbon[0].isPrimary, true);
  assertEquals(lisbon[0].url,
    "https://www.booking.com/searchresults.html?ss=Hotel%20Baixa%2C%20Lisbon&checkin=2027-05-01&checkout=2027-05-05");
  assertEquals(changes, [{
    location: "Lisbon", removed: "Cheap Inn", unsafeArea: "Badlands", reason: "High crime after dark.", replacedWith: "Hotel Baixa",
  }]);
});

Deno.test("a replacement in a flagged area, or a duplicate, is not used — the stay is just removed", () => {
  const { stays: out, changes } = applySafetyVerdicts(stays(), [{
    location: 0, option: 0, verdict: "unsafe", unsafeArea: "Badlands",
    replacement: { name: "Other Inn", area: "Badlands, Lisbon" },
  }]);
  assertEquals(out[0].options.map(o => o.name), ["Casa Chiado"]);
  assertEquals(out[0].options[0].isPrimary, true, "the remaining stay becomes the recommended one");
  assertEquals(changes[0].replacedWith, undefined);

  const dup = applySafetyVerdicts(stays(), [{
    location: 0, option: 0, verdict: "unsafe", replacement: { name: "Casa Chiado", area: "Chiado, Lisbon" },
  }]);
  assertEquals(dup.stays[0].options.map(o => o.name), ["Casa Chiado"]);
});

Deno.test("a stop left with no safe stay gets a town-wide search, never the flagged pick", () => {
  const { stays: out } = applySafetyVerdicts(stays(), [
    { location: 1, option: 0, verdict: "unsafe", unsafeArea: "Ribeira" },
  ]);
  const porto = out[1].options;
  assertEquals(porto.length, 1);
  assertEquals(porto[0].name, "Stays in central Porto");
  assertEquals(porto[0].isPrimary, true);
  assert(porto[0].why?.includes("not Ribeira"));
  assertEquals(porto[0].url, "https://www.booking.com/searchresults.html?ss=Porto");
});

Deno.test("rental replacements link to an Airbnb search of their area", () => {
  assertEquals(stayUrl({ name: "Whole apartment in Bonfim", type: "Vacation rental", area: "Bonfim, Porto" }, "Porto"),
    "https://www.airbnb.com/s/Bonfim%2C%20Porto/homes");
  assertEquals(stayUrl({ name: "Hotels in Chiado", type: "Hotel", area: "Chiado, Lisbon" }, "Lisbon"),
    "https://www.booking.com/searchresults.html?ss=Chiado%2C%20Lisbon");
});

Deno.test("describeChanges names the area to avoid", () => {
  assertEquals(describeChanges([{ location: "Lisbon", removed: "Cheap Inn", unsafeArea: "Badlands", reason: "High crime after dark." }]),
    ["Lisbon: we moved a suggested stay away from Badlands (High crime after dark) — book in a safer area rather than going back to it."]);
});

const noCosts = { addAnthropic() {} };
const direct = <T,>(_: string, fn: () => Promise<T>) => fn();

Deno.test("checkStaySafety applies the model's verdicts", async () => {
  const answer = JSON.stringify({ checks: [
    { location: 0, option: 0, verdict: "unsafe", unsafeArea: "Badlands", reason: "Avoid after dark.",
      replacement: { name: "Hotel Baixa", type: "Hotel", area: "Baixa, Lisbon", pricePerNight: "$70" } },
    { location: 0, option: 1, verdict: "safe" },
    { location: 1, option: 0, verdict: "safe" },
  ] });
  const fakeFetch = (() => Promise.resolve(new Response(JSON.stringify({
    content: [{ type: "text", text: answer }], usage: { input_tokens: 1, output_tokens: 1 },
  })))) as typeof fetch;
  const { accommodation, changes } = await checkStaySafety({
    accommodation: stays(), destination: "Lisbon", research: "Avoid Badlands at night.", travelersLabel: "A couple",
    budget: "Moderate", apiKey: "k", costs: noCosts, timePhase: direct, fetchImpl: fakeFetch,
  });
  assertEquals((accommodation as StayLocation[])[0].options[0].name, "Hotel Baixa");
  assertEquals(changes.length, 1);
});

Deno.test("checkStaySafety fails open on an error or an unreadable answer", async () => {
  const input = stays();
  for (const fakeFetch of [
    (() => Promise.resolve(new Response("nope", { status: 500 }))) as typeof fetch,
    (() => Promise.resolve(new Response(JSON.stringify({ content: [{ type: "text", text: "I can't" }] })))) as typeof fetch,
    (() => Promise.reject(new Error("network"))) as typeof fetch,
  ]) {
    const { accommodation, changes } = await checkStaySafety({
      accommodation: input, destination: "Lisbon", research: "", travelersLabel: "", budget: "",
      apiKey: "k", costs: noCosts, timePhase: direct, fetchImpl: fakeFetch,
    });
    assertEquals(accommodation, input);
    assertEquals(changes, []);
  }
});
