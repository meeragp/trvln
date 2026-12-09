import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { ADVISORY_RULE, advisoryCountries, advisoryCountry } from "./travelAdvisory.ts";

Deno.test("AI-picked destinations in do-not-travel countries are caught", () => {
  assertEquals(advisoryCountry("Kamchatka, Russia (Petropavlovsk-Kamchatsky to Avacha Volcano)"), "Russia");
  assertEquals(advisoryCountry("Yangon, Myanmar"), "Burma (Myanmar)");
  assertEquals(advisoryCountry("Caracas, Venezuela"), "Venezuela");
  assertEquals(advisoryCountry("Mali"), "Mali");
  assertEquals(advisoryCountry("Juba, South Sudan"), "South Sudan");
  assertEquals(advisoryCountry("Tehran, IRAN"), "Iran");
});

Deno.test("safe destinations pass, including ones that share a word with a listed country", () => {
  for (const d of [
    "Oaxaca, Mexico",
    "Torres del Paine, Chile (Puerto Natales to Grey Glacier)",
    "Mali Lošinj, Croatia",
    "Kii Peninsula, Japan (Tanabe to Nachi)",
    "Lagos, Nigeria",
    "Brazzaville, Republic of the Congo",
    "Chadds Ford, Pennsylvania, USA",
    "Tbilisi, Georgia",
  ]) assertEquals(advisoryCountry(d), null, d);
});

Deno.test("lists and the prompt rule", () => {
  assertEquals(advisoryCountries(["Kamchatka, Russia", "Moscow, Russia", "Lisbon, Portugal"]), ["Russia"]);
  // The check lives in code; the prompt line stays short.
  assert(ADVISORY_RULE.includes("do not travel"));
  assert(ADVISORY_RULE.length < 100);
});
