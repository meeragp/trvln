import { describe, it, expect } from "vitest";
import { applyPlanPatch, buildPlanSync, planChanges, swapStop, type StopSpot } from "./planSync";
import { planSyncPrompt, readPlanPatch, reconcilePlan } from "../../supabase/functions/_shared/planSync.ts";
import { mergeEditedItinerary } from "./itineraryEdit";
import { PICTURES_VERSION } from "./tripPictures";
import { makeItinerary } from "@/test/fixtures/itinerary";
import type { ItineraryData } from "@/types/itinerary";

const diner: StopSpot = { dayIdx: 0, periodIdx: 0, kind: "dining", itemIdx: 0, name: "Moab Diner" };
const mesa: StopSpot = { dayIdx: 1, periodIdx: 0, kind: "activity", itemIdx: 0, name: "Mesa Arch sunrise" };
const grill = { name: "Sunset Grill", description: "Steaks above town.", price: "$60–$90/person", url: "https://www.google.com/maps/search/?api=1&query=Sunset%20Grill" };
const river = { name: "Green River Overlook", description: "A quiet rim.", price: "Free", duration: "1 hour" };

const withMealBudget = (perPerson = true): ItineraryData => {
  const data = makeItinerary();
  data.budget = {
    items: [{ category: "Flights", range: "$400–$580" }, { category: "Food & drink", range: "$200–$300" }],
    total: "$1,400–$2,100", perPerson,
  };
  return data;
};

describe("swapStop", () => {
  it("replaces the stop whole, keeping its place and primary status", () => {
    const data = makeItinerary();
    data.days[0].periods[0].dining![0].id = "s0123456789";
    const next = swapStop(data, diner, { ...grill, coords: { lat: 38.57, lng: -109.55, placeId: "g" } }, 2);
    expect(next.days[0].periods[0].dining![0]).toEqual({
      name: "Sunset Grill", description: "Steaks above town.", priceRange: "$60–$90/person", url: grill.url,
      isPrimary: true, coords: { lat: 38.57, lng: -109.55, placeId: "g" },
    });
    expect(data.days[0].periods[0].dining![0].name).toBe("Moab Diner");
  });

  it("finds a stop an edit has moved, and leaves the trip alone when it is gone", () => {
    const data = makeItinerary();
    data.days.reverse();
    expect(swapStop(data, diner, grill, 2).days[1].periods[0].dining![0].name).toBe("Sunset Grill");
    expect(swapStop(data, { ...diner, name: "Nowhere" }, grill, 2)).toBe(data);
  });

  it("gives a price that came back as a bare number its currency", () => {
    const costOf = (price: string, edit?: (d: ItineraryData) => void) => {
      const data = makeItinerary();
      edit?.(data);
      return swapStop(data, mesa, { ...river, price }, 2).days[1].periods[0].activities[0].cost;
    };
    expect(costOf("129")).toBe("$129/person");
    expect(costOf("40-70 per person")).toBe("$40–$70 per person");
    expect(costOf("1,200/group")).toBe("$1,200/group");
    for (const p of ["Free", "€20", "129 MXN", "$45/person"]) expect(costOf(p)).toBe(p);
    // The stop's own currency wins; without one, only a currency the whole trip shares will do.
    expect(costOf("20", d => { d.days[1].periods[0].activities[0].cost = "€15"; })).toBe("€20/person");
    expect(costOf("20", d => { d.days[1].periods[0].activities[0].cost = "Free"; })).toBe("$20/person");
    expect(costOf("20", d => {
      d.days[1].periods[0].activities[0].cost = "Free";
      d.days[0].periods[0].dining![0].priceRange = "€15";
    })).toBe("20");
  });

  it("moves the budget for a price that came back bare", () => {
    const next = swapStop(withMealBudget(), diner, { ...grill, price: "60-90" }, 2);
    expect(next.budget.items[1].range).toBe("$250–$375");
  });

  it("stands a swapped meal in for its highlight as more than a name, and asks for better", () => {
    const data = makeItinerary();
    data.summary.highlights[2] = "A send-off dinner at Desert Bistro";
    const next = swapStop(data, { ...diner, periodIdx: 2, name: "Desert Bistro" }, grill, 2);
    expect(next.summary.highlights[2]).toBe("Dinner at Sunset Grill");
    const { user } = planSyncPrompt(buildPlanSync(next, planChanges(data, next)));
    expect(user).toContain("PLACEHOLDER HIGHLIGHTS (rewrite these)\n- Dinner at Sunset Grill\n");
    expect(user).toContain('replaced by "Sunset Grill" (Steaks above town.)');
  });

  it("treats a stop the plan already has elsewhere as a swap, not a cut", () => {
    const data = makeItinerary();
    data.summary.highlights[2] = "A send-off dinner at Desert Bistro";
    const next = swapStop(data, { ...diner, periodIdx: 2, name: "Desert Bistro" }, { ...grill, name: "Moab Diner" }, 2);
    expect(planChanges(data, next)).toEqual([
      { type: "swap", dayNumber: 1, slot: "Evening", kind: "dining", old: "Desert Bistro", new: "Moab Diner", about: "Steaks above town." },
    ]);
    expect(next.summary.highlights[2]).toBe("Dinner at Moab Diner");
  });

  it("keeps the location out of titles and made-up hours out of highlights", () => {
    const data = makeItinerary();
    data.summary.highlights[2] = "A send-off dinner at Desert Bistro";
    const next = swapStop(data, { ...diner, periodIdx: 2, name: "Desert Bistro" }, grill, 2);
    const request = buildPlanSync(next, planChanges(data, next));
    const patch = (title: string, highlight: string) => readPlanPatch({
      days: [{ dayNumber: 1, title }], highlights: [...request.highlights.slice(0, 2), highlight],
    }, request)!;
    expect(patch("Arches by day (Moab)", "x").days[0].title).toBe("Arches by day");
    expect(patch("t", "Steaks at Sunset Grill, served until late").highlights![2]).toBe("Dinner at Sunset Grill");
    expect(patch("t", "Steaks at Sunset Grill from 9 pm").highlights![2]).toBe("Dinner at Sunset Grill");
    expect(patch("t", "Steaks above town at Sunset Grill").highlights![2]).toBe("Steaks above town at Sunset Grill");
  });

  it("leaves a pin in another city off the map", () => {
    const data = makeItinerary();
    data.days[0].periods[1].activities[0].coords = { lat: 38.6, lng: -109.5 };
    expect(swapStop(data, diner, { ...grill, coords: { lat: 48.8, lng: 2.3 } }, 2).days[0].periods[0].dining![0].coords).toBeUndefined();
  });

  it("renames or drops every mention of the old stop", () => {
    const data = makeItinerary();
    data.summary.highlights[0] = "Mesa Arch sunrise with a thermos of coffee";
    data.summary.vibeSummary = "It all builds to Mesa Arch sunrise.";
    data.summary.assumptions = ["Mesa Arch sunrise is subject to road closures.", "Traveling as a pair"];
    data.days[1].title = "Mesa Arch sunrise and the rim";
    data.bookingChecklist.push({ item: "Mesa Arch sunrise tour", leadTime: "1 week", estimatedCost: "$90", url: "https://x.com", priority: "high" });
    data.alternatives!.push({ title: "Green River Overlook", description: "Quieter." });
    const next = swapStop(data, mesa, river, 2);
    expect(next.summary.highlights[0]).toBe("Green River Overlook");
    expect(next.summary.highlights).toHaveLength(3);
    expect(next.summary.assumptions).toEqual(["Traveling as a pair"]);
    expect(next.days[1].title).toBe("Green River Overlook and the rim");
    expect(next.bookingChecklist.map(b => b.item)).toEqual(["Arches timed entry"]);
    expect(next.alternatives!.map(a => a.title)).toEqual(["Swap a day for the Needles district"]);
    expect(JSON.stringify(next)).not.toContain("Mesa Arch sunrise");
  });

  it("drops a highlight whose stop was swapped, and that day's effort line", () => {
    const data = makeItinerary();
    data.summary.highlights = ["Dawn on the mesa", "Stargazing in a dark-sky park"];
    data.pictures = {
      version: PICTURES_VERSION, forHighlights: data.summary.highlights,
      moments: [{ title: "Dawn on the mesa", dayNumber: 2, stop: "Mesa Arch sunrise" }, { title: "Stars", dayNumber: 2, stop: "Stargazing at Dead Horse Point" }],
      days: [{ dayNumber: 1, for: data.days[0].title, effort: "easy" }, { dayNumber: 2, for: data.days[1].title, effort: "4:30am start" }],
    };
    const next = swapStop(data, mesa, river, 2);
    expect(next.summary.highlights).toEqual(["Green River Overlook", "Stargazing in a dark-sky park"]);
    expect(next.pictures!.moments.map(m => m.title)).toEqual(["Stars"]);
    expect(next.pictures!.days.map(d => d.effort)).toEqual(["easy", undefined]);
  });
});

describe("the budget after a swap", () => {
  it("moves the line and both totals by the difference in price", () => {
    const next = swapStop(withMealBudget(), diner, grill, 2); // $10–15 → $60–90
    expect(next.budget.items[1].range).toBe("$250–$375");
    expect(next.budget.total).toBe("$1,450–$2,175");
    expect(next.summary.totalBudget).toBe("$1,450–$2,175");
  });

  it("counts everyone when the budget is for the whole party", () => {
    expect(swapStop(withMealBudget(false), diner, grill, 4).budget.total).toBe("$1,600–$2,400");
    expect(swapStop(withMealBudget(false), diner, grill, null).budget.total).toBe("$1,400–$2,100");
  });

  it("is left alone when a price can't be read, is in other money, or no line covers it", () => {
    const total = (price: string | undefined, data = withMealBudget()) => swapStop(data, diner, { ...grill, price }, 2).budget.total;
    expect(total(undefined)).toBe("$1,400–$2,100");
    expect(total("€40/person")).toBe("$1,400–$2,100");
    expect(total("$60/person", makeItinerary())).toBe("$1,400–$2,100");
  });
});

describe("the text pass", () => {
  const swapped = () => {
    const before = makeItinerary();
    const after = swapStop(before, mesa, river, 2);
    return { after, request: buildPlanSync(after, planChanges(before, after)) };
  };

  it("asks about the day that changed", () => {
    const { request } = swapped();
    expect(request.changes).toEqual([{ type: "swap", dayNumber: 2, slot: "Morning", kind: "activity", old: "Mesa Arch sunrise", new: "Green River Overlook", about: "A quiet rim." }]);
    const { system, user } = planSyncPrompt(request);
    expect(system).toContain("only days 2,");
    expect(user).toContain('"Mesa Arch sunrise" was replaced by "Green River Overlook"');
  });

  it("takes only what it was allowed to change", () => {
    const { after, request } = swapped();
    const patch = readPlanPatch('```json\n' + JSON.stringify({
      days: [{ dayNumber: 2, title: "The quiet rim" }, { dayNumber: 1, title: "Hijacked" }],
      highlights: ["Sunrise at Delicate Arch", "Green River bends", "Stargazing", "One too many"],
      removeNotes: [0, 99], removeBookings: [],
    }) + '\n```', request)!;
    const next = applyPlanPatch(after, request, patch);
    expect(next.days.map(d => d.title)).toEqual([after.days[0].title, "The quiet rim"]);
    expect(next.summary.highlights).toEqual(after.summary.highlights);
    expect(next.summary.assumptions).toEqual([]);
    expect(next.days[1].periods).toEqual(after.days[1].periods);
    expect(readPlanPatch("Sorry, no.", request)).toBeNull();
  });

  it("does not write over text that changed while it was asked", () => {
    const { after, request } = swapped();
    after.days[1].title = "Edited since";
    const patch = readPlanPatch({ days: [{ dayNumber: 2, title: "Late", overview: "A slow morning on the rim." }] }, request)!;
    const day = applyPlanPatch(after, request, patch).days[1];
    expect(day.title).toBe("Edited since");
    expect(day.overview).toBe("A slow morning on the rim.");
  });
});

describe("cuts and moves", () => {
  it("drops what was about a cut stop, and re-dates a moved highlight after an edit", () => {
    const before = makeItinerary();
    before.summary.highlights = ["Mesa Arch sunrise", "Stars"];
    before.pictures = {
      version: PICTURES_VERSION, forHighlights: before.summary.highlights,
      moments: [{ title: "Dawn", dayNumber: 2, stop: "Mesa Arch sunrise" }], days: [],
    };
    const cut = structuredClone(before);
    cut.days[1].periods[0].activities = [];
    expect(reconcilePlan(before, cut).summary.highlights).toEqual(["Stars"]);

    const moved = structuredClone(before);
    moved.days[0].periods[0].activities.push(moved.days[1].periods[0].activities.pop()!);
    expect(planChanges(before, moved)).toMatchObject([{ type: "move", dayNumber: 1, fromDay: 2, new: "Mesa Arch sunrise" }]);
    expect(mergeEditedItinerary(JSON.stringify(moved), before)!.pictures!.moments[0].dayNumber).toBe(1);
  });

  it("changes nothing when no stop changed", () => {
    const before = makeItinerary();
    const after = makeItinerary();
    expect(reconcilePlan(before, after)).toBe(after);
  });
});
