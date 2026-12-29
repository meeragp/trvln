import { deepStrictEqual as assertEquals, strictEqual } from "node:assert/strict";
import { ASKED, hoursIn, repeats, score, type Trip } from "./score-trips.ts";

const LOG = '[timing] summary {"research":30000,"total":128400,"mode":"split"}';
const day = (location: string, title = location, transitNote?: string) => ({ location, title, transitNote, periods: [{ activities: [{ name: title }] }] });
const good = (): Trip => ({
  days: [day("Lima"), day("Huacachina"), day("Lima"), day("Puerto Maldonado", "Rainforest lodge"), day("Aguas Calientes", "Machu Picchu"),
    day("Cusco", "Humantay Lake"), day("Cusco", "Rainbow Mountain"), day("Lima", "Home", "Fly from Cusco to Lima, 1.5 hours")],
  accommodation: [["Lima", 1], ["Huacachina", 1], ["Lima", 1], ["Puerto Maldonado", 1], ["Aguas Calientes", 1], ["Cusco", 2]]
    .map(([location, nights]) => ({ location: String(location), nights: Number(nights), options: [{ name: "Hotel" }] })),
  summary: { destination: "Peru", highlights: ["Machu Picchu"], assumptions: ["Pack rain shells in the rainforest.", "Day 2: dune buggies stop at sunset.", "See a clinic about yellow fever.", "Day 7: gloves at the summit."] },
  flights: { options: [{}] },
});
const verdict = (trip: Trip, check: string, log = LOG) => score(trip, ASKED.peru, log).find(c => c.name === check)!.verdict;

Deno.test("a good trip passes everything", () => {
  assertEquals(score(good(), ASKED.peru, LOG).filter(c => c.verdict !== "pass"), []);
});

Deno.test("hotels: wrong town, missing night and no options fail; a day trip does not; an unknown town asks for a look", () => {
  const t = good();
  t.accommodation![1].location = "Lima";
  strictEqual(verdict(t, "Hotel in the right town"), "look");
  const swapped = good();
  [swapped.accommodation![1], swapped.accommodation![2]] = [swapped.accommodation![2], swapped.accommodation![1]];
  strictEqual(verdict(swapped, "Hotel in the right town"), "FAIL");
  const short = good();
  short.accommodation![5].nights = 1;
  strictEqual(verdict(short, "Hotel in the right town"), "FAIL");
  const none = good();
  none.accommodation![0].options = [];
  strictEqual(verdict(none, "Hotel in the right town"), "FAIL");
  const trip = good();
  trip.days![5].location = "Soraypampa";
  strictEqual(verdict(trip, "Hotel in the right town"), "pass");
});

Deno.test("a place asked for has to be in, or explained exactly once", () => {
  const t = good();
  t.days![1] = day("Lima", "Miraflores");
  strictEqual(verdict(t, "Requested places"), "FAIL");
  t.summary!.assumptions!.push("Huacachina: a day each way by road. Including it would take two more days.");
  strictEqual(verdict(t, "Requested places"), "pass");
  t.summary!.assumptions!.push("The Huacachina dunes are left out.");
  strictEqual(verdict(t, "Requested places"), "FAIL");
});

Deno.test("the way home: a long drive or a lodge boat fails, a short transfer or a long flight does not", () => {
  const home = (note: string) => {
    const t = good();
    t.days![7].transitNote = note;
    return verdict(t, "Way home");
  };
  strictEqual(home("Private car from Huacachina to Lima, 4–5 hours, then the flight home"), "FAIL");
  strictEqual(home("On to the airport"), "look");
  strictEqual(home("4–5 hour drive to Lima, then the flight home"), "FAIL");
  strictEqual(home("Morning boat from the lodge, then a flight to Lima"), "FAIL");
  strictEqual(home("40-minute taxi to the airport, then an 8-hour flight home"), "pass");
  strictEqual(home("Take a taxi 4 hours before your flight; the drive is 45 minutes"), "pass");
});

Deno.test("notes: too many fail, two alike ask for a look; time comes from the log", () => {
  const many = good();
  many.summary!.assumptions = Array.from({ length: 8 }, (_, i) => `Note${i} thing${i}`);
  strictEqual(verdict(many, "Notes"), "FAIL");
  assertEquals(repeats(["Altitude sickness is likely in Cusco: ask a doctor about medicine.", "Ask a doctor about altitude medicine for Cusco.", "Carry cash."]), [[1, 2]]);
  strictEqual(verdict(good(), "Under 150 seconds", LOG.replace("128400", "151000")), "FAIL");
  strictEqual(verdict(good(), "Under 150 seconds", ""), "look");
});

Deno.test("hours are read from ranges, minutes and h/m forms", () => {
  assertEquals(["4–5 hours", "4h 30m", "90 min", "a while", "3 hours before"].map(hoursIn), [5, 4.5, 1.5, 0, 0]);
});
