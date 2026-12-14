import { deepStrictEqual as assertEquals, strictEqual } from "node:assert/strict";
import { ensureStopIds, listStops } from "./stopIds.ts";
import { vibeOf, vibeSections } from "./vibeSections.ts";

const stop = (name: string, extra: Record<string, unknown> = {}, kind: "activity" | "dining" = "activity", periodLabel = "Morning") =>
  ({ kind, periodLabel, stop: { name, description: "", ...extra } });

Deno.test("dining is food; tags pick the section before keywords do", () => {
  strictEqual(vibeOf(stop("Casa Oaxaca", {}, "dining")), "food");
  strictEqual(vibeOf(stop("Wine bar dinner", {}, "dining", "Evening")), "food");
  strictEqual(vibeOf(stop("Museo Textil", { tags: ["Museum"] })), "culture");
  strictEqual(vibeOf(stop("Hierve el Agua", { tags: ["nature", "adventure"] })), "outdoors");
  strictEqual(vibeOf(stop("Mercado 20 de Noviembre", { tags: ["market"] })), "food");
});

Deno.test("keywords sort untagged stops, drinks after dark are nightlife, and the rest is downtime", () => {
  strictEqual(vibeOf(stop("Santo Domingo church")), "culture");
  strictEqual(vibeOf(stop("Hike to the waterfall")), "outdoors");
  strictEqual(vibeOf(stop("Mezcal tasting", { tags: ["food"] }, "activity", "Evening")), "nightlife");
  strictEqual(vibeOf(stop("Rooftop bar")), "nightlife");
  strictEqual(vibeOf(stop("Barrio Jalatlaco")), "downtime");
  // Whole words only: "park" isn't in "parking", "art" isn't in "start".
  strictEqual(vibeOf(stop("Start at the parking garage")), "downtime");
});

Deno.test("sections list only what the plan has, in a fixed order, with examples", () => {
  const { itinerary } = ensureStopIds({
    days: [{
      dayNumber: 1,
      periods: [
        { label: "Morning", activities: [{ name: "Monte Albán", tags: ["history"] }, { name: "Jardín Etnobotánico", tags: ["nature"] }], dining: [{ name: "Boulenc" }] },
        { label: "Evening", activities: [{ name: "Museo de Arte", tags: ["art"] }], dining: [{ name: "Levadura de Olla" }] },
      ],
    }],
  });
  strictEqual(listStops(itinerary).length, 5);
  assertEquals(vibeSections(itinerary), [
    { key: "food", examples: ["Boulenc", "Levadura de Olla"], stopCount: 2 },
    { key: "culture", examples: ["Monte Albán", "Museo de Arte"], stopCount: 2 },
    { key: "outdoors", examples: ["Jardín Etnobotánico"], stopCount: 1 },
  ]);
  assertEquals(vibeSections({ days: [] }), []);
});
