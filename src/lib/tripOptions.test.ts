import { describe, expect, it } from "vitest";
import type { ItineraryVariant } from "@/pages/Index";
import { addPassed, composeReason, currentOptions, passedFrom, uniqueOptionId, withoutOption } from "@/lib/tripOptions";

const option = (id: string, written = false, extra: Partial<ItineraryVariant> = {}): ItineraryVariant => ({
  id, name: id, emoji: "🌋", content: written ? "plan" : "", ...extra,
});

describe("passing on a trip option", () => {
  it("joins the picked reasons and what they typed", () => {
    expect(composeReason(["Wrong time of year"], "  Iceland is too cold in winter ")).toBe(
      "Wrong time of year. Iceland is too cold in winter",
    );
    expect(composeReason([], "  ")).toBe("");
    expect(composeReason(["Over budget", "Been there"], "")).toBe("Over budget. Been there");
  });

  it("remembers where the option went and why, leaving out what wasn't said", () => {
    const iceland = option("glaciers", false, {
      name: "Glaciers & Waterfalls", destination: ["South Coast, Iceland"], tagline: "Ice caves and black sand.",
    });
    expect(passedFrom(iceland, "Wrong time of year")).toEqual({
      id: "glaciers",
      name: "Glaciers & Waterfalls",
      destination: ["South Coast, Iceland"],
      tagline: "Ice caves and black sand.",
      reason: "Wrong time of year",
    });
    expect(passedFrom(option("coast"), " ")).toEqual({ id: "coast", name: "coast" });
  });

  it("keeps the newest passed options when there are many", () => {
    let list = addPassed(undefined, { name: "first" });
    for (let i = 0; i < 25; i++) list = addPassed(list, { name: `n${i}` });
    expect(list).toHaveLength(20);
    expect(list.at(-1)?.name).toBe("n24");
    expect(list.some(p => p.name === "first")).toBe(false);
  });
});

describe("removing an option", () => {
  const three = [option("a", true), option("b"), option("c", true)];

  it("keeps the open trip open when another one goes", () => {
    expect(withoutOption(three, 2, 0)).toEqual({ options: [three[0], three[1]], activeIndex: 0 });
    expect(withoutOption(three, 0, 2)).toEqual({ options: [three[1], three[2]], activeIndex: 1 });
  });

  it("opens the nearest written trip when the open one goes", () => {
    // b is nearer but not written; c is.
    expect(withoutOption(three, 0, 0).activeIndex).toBe(1);
    expect(withoutOption(three, 0, 0).options[1].id).toBe("c");
    // Nothing written: the neighbour opens.
    const unwritten = [option("x"), option("y"), option("z")];
    expect(withoutOption(unwritten, 2, 2).activeIndex).toBe(1);
  });

  it("has nothing open when nothing is left", () => {
    expect(withoutOption([option("a")], 0, 0)).toEqual({ options: [], activeIndex: 0 });
  });
});

describe("new options", () => {
  it("never reuses an id this trip has used", () => {
    expect(uniqueOptionId("coast", ["desert"])).toBe("coast");
    expect(uniqueOptionId("coast", ["coast", "coast_2"])).toBe("coast_3");
  });

  it("describes the options on screen by name, place, tagline and shape only", () => {
    expect(currentOptions([option("a", true, { tagline: "t", destination: ["Madeira, Portugal"], note: "n" })]))
      .toEqual([{ name: "a", destination: ["Madeira, Portugal"], tagline: "t" }]);
    expect(currentOptions([option("b", false, { shape: "One base in Alfama." })]))
      .toEqual([{ name: "b", shape: "One base in Alfama." }]);
  });
});
