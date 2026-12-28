import { describe, expect, it } from "vitest";
import { glanceBases, glanceDays } from "./tripGlance";
import { makeItinerary } from "@/test/fixtures/itinerary";
import { makeMontreal } from "@/test/fixtures/montreal";

const lines = (g: ReturnType<typeof glanceDays>[number]) =>
  g.parts.map(p => `${p.label}: ${p.items.map(i => i.name).join(", ")}`);

describe("glanceDays", () => {
  it("names each part of the day's activities, not its meals", () => {
    expect(lines(glanceDays(makeItinerary())[1])).toEqual([
      "Morning: Mesa Arch sunrise",
      "Afternoon: Grand View Point trail",
      "Evening: Stargazing at Dead Horse Point",
    ]);
  });

  it("names dinner on an evening with nothing else", () => {
    const data = makeItinerary();
    data.days[1].periods[2].activities = [];
    expect(lines(glanceDays(data)[1])[2]).toBe("Evening: Dinner: Antica Forma");
  });

  it("leaves errands out where something else happens", () => {
    const day = glanceDays(makeMontreal())[3];
    expect(lines(day)[0]).toBe("Morning: Jean-Talon Market");
    expect(lines(glanceDays(makeItinerary())[0])[0]).toBe("Morning: Arrive and check in");
  });

  it("marks a highlight at its stop or its day, and not once swapped", () => {
    const data = makeItinerary();
    const moments = [
      { title: "Sunrise at Mesa Arch", dayNumber: 2, stop: "Mesa Arch sunrise" },
      { title: "A day of arches", dayNumber: 1 },
    ];
    const days = glanceDays(data, { moments });
    expect(days[1].parts[0].items[0]).toMatchObject({ name: "Sunrise at Mesa Arch", moment: moments[0] });
    expect(days[0].wholeDay).toEqual([moments[1]]);

    const swapped = glanceDays(data, { moments, names: new Map([["d1-p0-a0", "Green River Overlook"]]) });
    expect(swapped[1].parts[0].items).toEqual([{ key: "d1-p0-a0", name: "Green River Overlook" }]);
  });

  it("leaves out skipped stops and says nothing of a locked day", () => {
    const data = makeItinerary();
    data.days[0].locked = true;
    const days = glanceDays(data, { skip: new Set(["d1-p1-a0"]) });
    expect(days[0].parts).toEqual([]);
    expect(lines(days[1]).join()).not.toContain("Grand View");
  });
});

describe("glanceBases", () => {
  const stays = [{ location: "Lisbon", nights: 3 }, { location: "Porto", nights: 2 }];

  it("groups days by where the night is spent, the last day with the last place", () => {
    expect(glanceBases(6, stays).map(b => [b.location, b.dayIdxs])).toEqual([
      ["Lisbon", [0, 1, 2]], ["Porto", [3, 4, 5]],
    ]);
  });

  it("does not group a single base, or stays that don't fit the days", () => {
    expect(glanceBases(2, [{ location: "Moab", nights: 1 }])).toEqual([{ dayIdxs: [0, 1] }]);
    expect(glanceBases(9, stays)).toHaveLength(1);
    expect(glanceBases(2, undefined)).toHaveLength(1);
  });
});
