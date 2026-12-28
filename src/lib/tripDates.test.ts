import { describe, expect, it } from "vitest";
import { dateRange } from "./tripDates";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

describe("dateRange", () => {
  it("says the month once within a month, and both across two", () => {
    expect(dateRange([d(2027, 5, 7), d(2027, 5, 8), d(2027, 5, 22)], { year: true })).toBe("May 7–22, 2027");
    expect(dateRange([d(2027, 5, 28), d(2027, 6, 3)])).toBe("May 28 – Jun 3");
  });

  it("gives each year when the trip crosses into the next", () => {
    expect(dateRange([d(2026, 12, 28), d(2027, 1, 3)], { year: true })).toBe("Dec 28, 2026 – Jan 3, 2027");
  });

  it("handles one day, undated days and none", () => {
    expect(dateRange([d(2027, 5, 7)])).toBe("May 7");
    expect(dateRange([d(2027, 5, 7), undefined])).toBe("May 7");
    expect(dateRange([undefined])).toBe("");
  });
});
