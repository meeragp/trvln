import { describe, expect, it } from "vitest";
import { GROUP_WISHES, OPEN_WISHES, wishesForDay } from "./wishPrompts";

const days = Array.from({ length: 20 }, (_, i) => wishesForDay(new Date(2026, 11, 22 + i)));

describe("wishesForDay", () => {
  it("shows five different wishes, two of them for groups", () => {
    for (const wishes of days) {
      expect(new Set(wishes).size).toBe(5);
      expect(wishes.filter(w => GROUP_WISHES.includes(w))).toHaveLength(2);
    }
  });

  it("stays the same all day and changes completely the next", () => {
    expect(wishesForDay(new Date(2026, 11, 22, 0, 1))).toEqual(wishesForDay(new Date(2026, 11, 22, 23, 59)));
    for (let i = 1; i < days.length; i++) {
      expect(days[i].filter(w => days[i - 1].includes(w))).toEqual([]);
    }
  });

  it("gets to every wish, and doesn't repeat a set for 20 days", () => {
    expect(new Set(days.flat()).size).toBe(OPEN_WISHES.length + GROUP_WISHES.length);
    expect(new Set(days.map(d => d.join())).size).toBe(20);
  });
});
