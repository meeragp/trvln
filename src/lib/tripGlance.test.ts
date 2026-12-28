import { describe, expect, it } from "vitest";
import { beyondTitle, glanceBases, glanceDays } from "./tripGlance";
import { makeItinerary } from "@/test/fixtures/itinerary";
import { makeMontreal } from "@/test/fixtures/montreal";

const names = (g: ReturnType<typeof glanceDays>[number]) => g.items.map(i => i.name);

describe("glanceDays", () => {
  it("names the day's activities in order, not its meals", () => {
    expect(names(glanceDays(makeItinerary())[1])).toEqual([
      "Mesa Arch sunrise", "Grand View Point trail", "Stargazing at Dead Horse Point",
    ]);
  });

  it("leaves errands out unless they are all there is", () => {
    expect(names(glanceDays(makeMontreal())[3])).not.toContain("Hotel checkout");
    const data = makeItinerary();
    data.days[0].periods.splice(1);
    expect(names(glanceDays(data)[0])).toEqual(["Arrive and check in"]);
  });

  it("keeps to four things, never dropping a highlight", () => {
    const data = makeItinerary();
    const [morning] = data.days[1].periods;
    morning.activities.push({ name: "Rim walk", description: "" }, { name: "Visitor center", description: "" }, { name: "Gift shop", description: "" });
    const moments = [{ title: "A sky full of stars", dayNumber: 2, stop: "Stargazing at Dead Horse Point" }];
    expect(names(glanceDays(data, { moments })[1])).toEqual(["Mesa Arch sunrise", "Rim walk", "Visitor center", "A sky full of stars"]);
  });

  it("marks a highlight at its stop or its day", () => {
    const data = makeItinerary();
    const moments = [
      { title: "Sunrise at Mesa Arch", dayNumber: 2, stop: "Mesa Arch sunrise" },
      { title: "A day of arches", dayNumber: 1 },
    ];
    const days = glanceDays(data, { moments });
    expect(days[1].items[0]).toMatchObject({ name: "Sunrise at Mesa Arch", moment: moments[0] });
    expect(days.map(d => d.highlight)).toEqual([true, false]);
  });

  it("leaves out skipped stops and says nothing of a locked day", () => {
    const data = makeItinerary();
    data.days[0].locked = true;
    const days = glanceDays(data, { skip: new Set(["d1-p1-a0"]) });
    expect(days[0].items).toEqual([]);
    expect(names(days[1])).not.toContain("Grand View Point trail");
  });
});

describe("beyondTitle", () => {
  it("leaves out what the day's title already says", () => {
    const items = ["Laguna Churup", "Recovery time in Huaraz"].map((name, i) => ({ key: `${i}`, name }));
    expect(beyondTitle("Laguna Churup Acclimatization Hike", items).map(i => i.name)).toEqual(["Recovery time in Huaraz"]);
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
