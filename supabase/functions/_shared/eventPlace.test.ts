import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { eventPlaceRule, splitEventPlace, withEventPlace } from "./eventPlace.ts";

const LA_PAZ = "La Paz, Bolivia";

Deno.test("an event's place is a stop, not the destination, when the rest of the trip is open", () => {
  assertEquals(splitEventPlace([], LA_PAZ), { places: [], eventPlace: LA_PAZ });
  // The model listing it in both is still the event.
  assertEquals(splitEventPlace(["La Paz"], LA_PAZ), { places: [], eventPlace: LA_PAZ });
  // Other places named: the trip goes to all of them.
  assertEquals(splitEventPlace(["Cusco, Peru"], LA_PAZ), { places: ["Cusco, Peru", LA_PAZ], eventPlace: null });
  assertEquals(splitEventPlace(["Lisbon"], null), { places: ["Lisbon"], eventPlace: null });
  assertEquals(splitEventPlace([], LA_PAZ, () => true), { places: [LA_PAZ], eventPlace: null });
});

Deno.test("the event's place ends the destinations once", () => {
  assertEquals(withEventPlace(["Cusco, Peru"], LA_PAZ), ["Cusco, Peru", LA_PAZ]);
  assertEquals(withEventPlace(["Bolivian Altiplano (Uyuni to La Paz)"], LA_PAZ), ["Bolivian Altiplano (Uyuni to La Paz)"]);
  assertEquals(withEventPlace(["Cusco, Peru"], undefined), ["Cusco, Peru"]);
  assertEquals(withEventPlace([], LA_PAZ), []);
});

Deno.test("prompts say the event's country is not a limit, and nothing without an event", () => {
  assert(eventPlaceRule(LA_PAZ).includes("does not have to be in the same country"));
  assertEquals(eventPlaceRule(" "), "");
});
