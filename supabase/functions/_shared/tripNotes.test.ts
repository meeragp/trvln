import { deepStrictEqual as assertEquals, ok, strictEqual } from "node:assert/strict";
import { tidyNotes, withoutEmptyParts } from "./tripNotes.ts";

Deno.test("health and entry notes that ask nothing are dropped, real ones kept", () => {
  strictEqual(withoutEmptyParts("Trip-wide: The CDC advises routine vaccines (including MMR) before travel to Portugal. Malaria tablets are not recommended."), "");
  strictEqual(withoutEmptyParts("A visa is not required for US citizens."), "");
  strictEqual(withoutEmptyParts("The U.S. State Department rates Portugal Level 1 (normal precautions)."), "");
  strictEqual(
    withoutEmptyParts("Trip-wide: see a travel-health clinic well before departure; CDC recommends malaria tablets for Puerto Maldonado."),
    "See a travel-health clinic well before departure; CDC recommends malaria tablets for Puerto Maldonado.",
  );
});

Deno.test("a place the trip does not visit is taken out, and the rest of the note stays", () => {
  strictEqual(
    withoutEmptyParts("Day 3: Quinta da Regaleira admits by timed slot, so arrive 35 minutes early; Pena Palace and the 434 hill bus are not part of this day."),
    "Day 3: Quinta da Regaleira admits by timed slot, so arrive 35 minutes early.",
  );
  strictEqual(
    withoutEmptyParts("Steep streets; Feira da Ladra flea market runs Tuesdays and Saturdays only, so it is not on this Sunday. O Pitéu da Graça is closed Sundays."),
    "Steep streets. O Pitéu da Graça is closed Sundays.",
  );
  strictEqual(withoutEmptyParts("Day 6: O Pitéu da Graça and Feira da Ladra do not suit this day."), "");
  // Brackets are never cut in two.
  strictEqual(withoutEmptyParts("Day 6: O Pitéu da Graça does not suit this day (closed Sunday; the market runs Tuesdays), so the day is built around walking."), "");
});

Deno.test("ordinary advice is left word for word", () => {
  for (const n of [
    "Day 2: the road is not paved, so allow an hour; carry S/30.",
    "Day 4: the D.L. Bliss lot fills by 9 a.m. Then use the shuttle.",
    "Day 5: a guide is not required, but the trail is easy to lose in fog.",
    "Day 8: the last bus is not on the timetable at the stop.",
  ]) strictEqual(withoutEmptyParts(n), n);
});

Deno.test("too many notes are cut, never the ones to deal with before leaving", () => {
  const notes = ["Day 1: a.", "Day 2: b.", "Day 3: c.", "Day 4: d.", "Day 5: e.", "Day 6: f.", "See a clinic about yellow fever vaccine."];
  const out = tidyNotes(notes);
  strictEqual(out.length, 5);
  ok(out.includes(notes[6]));
  assertEquals(out.slice(0, 4), notes.slice(0, 4));
  assertEquals(tidyNotes(notes.slice(0, 3)), notes.slice(0, 3));
});

Deno.test("a meal left open is noted only when the traveler would be caught out", () => {
  strictEqual(withoutEmptyParts("Day 7 dinner is left open: eat at the airport before the flight home."), "");
  strictEqual(withoutEmptyParts("Day 8 dinner is left open: eat in Ollantaytambo near your stay before the early train."), "");
  const real = "Day 3 lunch is left open: nothing is open on the trail, so carry food from the village.";
  strictEqual(withoutEmptyParts(real), real);
});
