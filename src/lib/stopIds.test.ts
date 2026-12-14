import { describe, expect, it } from "vitest";
import type { ItineraryData } from "@/types/itinerary";
import { ensureStopIds, isStopId, regraftStopIds } from "@/lib/stopIds";

const trip = (days: { activities: string[]; dining?: string[] }[]): ItineraryData => ({
  summary: { destination: "Lisbon", duration: "2 days", recommendedDates: "", totalBudget: "", highlights: [] },
  budget: { items: [], total: "" },
  flights: { options: [] },
  accommodation: [],
  bookingChecklist: [],
  days: days.map((d, i) => ({
    dayNumber: i + 1,
    title: `Day ${i + 1}`,
    location: "Lisbon",
    periods: [{
      label: "Morning",
      activities: d.activities.map(name => ({ name, description: "" })),
      dining: d.dining?.map(name => ({ name, description: "" })),
    }],
  })),
});

const ids = (data: ItineraryData) =>
  data.days.flatMap(d => d.periods.flatMap(p => [...p.activities, ...(p.dining ?? [])].map(s => s.id)));

describe("ensureStopIds", () => {
  it("gives every activity and dining option a unique id", () => {
    const { data, minted } = ensureStopIds(trip([{ activities: ["Belém Tower", "Jerónimos"], dining: ["Pastéis de Belém"] }]));
    expect(minted).toBe(3);
    const all = ids(data);
    expect(all.every(isStopId)).toBe(true);
    expect(new Set(all).size).toBe(3);
  });

  it("keeps existing ids and returns the same object when nothing was minted", () => {
    const first = ensureStopIds(trip([{ activities: ["A", "B"] }])).data;
    const again = ensureStopIds(first);
    expect(again.minted).toBe(0);
    expect(again.data).toBe(first);
  });

  it("re-mints a duplicated id", () => {
    const first = ensureStopIds(trip([{ activities: ["A", "B"] }])).data;
    first.days[0].periods[0].activities[1].id = first.days[0].periods[0].activities[0].id;
    const { data, minted } = ensureStopIds(first);
    expect(minted).toBe(1);
    expect(new Set(ids(data)).size).toBe(2);
  });
});

describe("regraftStopIds", () => {
  const before = ensureStopIds(trip([
    { activities: ["Belém Tower", "LX Factory"], dining: ["Time Out Market"] },
    { activities: ["Sintra day trip"] },
  ])).data;
  const idOf = (data: ItineraryData, name: string) =>
    data.days.flatMap(d => d.periods.flatMap(p => [...p.activities, ...(p.dining ?? [])])).find(s => s.name === name)?.id;

  it("keeps ids on unchanged stops when the model dropped them, even after a reorder", () => {
    const edited = trip([
      { activities: ["LX Factory", "Belém Tower"], dining: ["Time Out Market Lisboa"] },
      { activities: ["Sintra day trip"] },
    ]);
    const out = regraftStopIds(edited, before);
    expect(idOf(out, "Belém Tower")).toBe(idOf(before, "Belém Tower"));
    expect(idOf(out, "LX Factory")).toBe(idOf(before, "LX Factory"));
    expect(idOf(out, "Time Out Market Lisboa")).toBe(idOf(before, "Time Out Market"));
    expect(idOf(out, "Sintra day trip")).toBe(idOf(before, "Sintra day trip"));
  });

  it("gives a new place a new id, even if the model pinned an old id on it", () => {
    const edited = structuredClone(before);
    const oldId = edited.days[1].periods[0].activities[0].id;
    edited.days[1].periods[0].activities[0].name = "Cascais beach afternoon";
    const out = regraftStopIds(edited, before);
    const newId = idOf(out, "Cascais beach afternoon");
    expect(isStopId(newId)).toBe(true);
    expect(newId).not.toBe(oldId);
  });

  it("never hands one old id to two stops", () => {
    const edited = trip([{ activities: ["Belém Tower", "Belém Tower"] }]);
    const out = regraftStopIds(edited, before);
    const all = ids(out);
    expect(new Set(all).size).toBe(2);
    expect(all).toContain(idOf(before, "Belém Tower"));
  });

  it("leaves an itinerary alone when the previous one had no ids", () => {
    const plain = trip([{ activities: ["A"] }]);
    expect(regraftStopIds(plain, trip([{ activities: ["A"] }]))).toBe(plain);
  });
});
