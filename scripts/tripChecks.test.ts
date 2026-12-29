// npx -y deno test --no-lock scripts/tripChecks.test.ts
import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { checkTrip, longestRoadHours, type Trip } from "./tripChecks.ts";

const good = (): Trip => ({
  days: [
    { dayNumber: 1, title: "Land in Lima", location: "Lima" },
    { dayNumber: 2, title: "Huacachina dunes", location: "Huacachina, Ica" },
    { dayNumber: 3, title: "Back to Lima", location: "Lima" },
    { dayNumber: 4, title: "Fly home", location: "Lima", transitNote: "Taxi to the airport, 45 minutes." },
  ],
  accommodation: [{ location: "Lima", nights: 1 }, { location: "Huacachina", nights: 1 }, { location: "Lima", nights: 1 }],
  flights: { options: [{}] },
  summary: { vibeSummary: "Dunes", highlights: ["Dunes"], assumptions: ["Carry cash for the dune fee."] },
  budget: { items: [{}] },
});
const status = (trip: Trip, name: string, opts = {}) => checkTrip(trip, opts).find(c => c.name === name)?.status;

Deno.test("a sound trip passes everything", () => {
  assertEquals(checkTrip(good(), { asked: ["Huacachina dunes"], seconds: 100 }).filter(c => c.status !== "pass"), []);
});

Deno.test("hotels: a missing or misplaced night fails, a day trip is only worth a look", () => {
  const swapped = good(); swapped.accommodation = [{ location: "Lima", nights: 2 }, { location: "Huacachina", nights: 1 }];
  assertEquals(status(swapped, "hotels"), "fail");
  const short = good(); short.accommodation!.pop();
  assertEquals(status(short, "hotels"), "fail");
  const lisbon: Trip = { days: ["Lisbon", "Sintra", "Lisbon"].map(location => ({ location })), accommodation: [{ location: "Lisbon", nights: 2 }] };
  assertEquals(status(lisbon, "hotels"), "look");
});

Deno.test("asked for: silence fails, an explanation is worth a look", () => {
  const asked = ["Huacachina", "Amazon lodge / Tambopata"];
  assertEquals(status(good(), "asked for", { asked }), "fail");
  const said = good(); said.summary!.assumptions!.push("The Amazon needs three more days.");
  assertEquals(status(said, "asked for", { asked }), "look");
});

Deno.test("last day: a long road or a boat before the flight home fails", () => {
  const end = (location: string, transitNote: string) => { const t = good(); t.days![2].location = location; t.days![3].transitNote = transitNote; return status(t, "last day"); };
  assertEquals(end("Huacachina", "Bus back to Lima takes 4-5 hours, then the evening flight."), "fail");
  assertEquals(end("Tambopata", "Lodge boat to town, then fly to Lima."), "fail");
  assertEquals(end("Cusco", "Fly Cusco to Lima, then the flight home."), "look");
  assertEquals(end("Lima", "Fly home the next morning."), "fail");
  // The hours are on the day that went there, and a note that contradicts the hotel.
  const back = good(); back.days![1].transitNote = "Coach from Lima, 4 to 5 hours."; back.days![2].location = "Huacachina"; back.days![3].transitNote = "Early bus back to Lima for the flight home.";
  assertEquals(status(back, "last day"), "fail");
  assertEquals(end("Huacachina", "Arrive in Lima the night before, so only a taxi today."), "fail");
  assertEquals(longestRoadHours("Take an early coach from Lima to Ica (4-5 hours), then a 10-15 minute taxi."), 5);
  assertEquals(longestRoadHours("Taxi to LIM, then an 8 hour flight. Take the taxi 4 hours before departure."), 0);
});

Deno.test("details, notes, days and time", () => {
  const t = good(); t.flights = { options: [] };
  assertEquals(status(t, "details"), "fail");
  assertEquals(status(t, "details", { noFlight: true }), "pass");
  t.summary!.assumptions = Array.from({ length: 9 }, (_, i) => `Note ${i}`);
  assertEquals(status(t, "notes"), "fail");
  t.summary!.assumptions = ["Rainbow Mountain left out: steep climb near 5,000 metres, too high first time", "Rainbow Mountain reaches 5,000 metres, steep climb, too high for first time"];
  assertEquals(status(t, "notes"), "look");
  t.days![1].generationFailed = true;
  assertEquals(status(t, "days"), "fail");
  assertEquals([100, 132, 151].map(seconds => status(good(), "time", { seconds })), ["pass", "look", "fail"]);
});
