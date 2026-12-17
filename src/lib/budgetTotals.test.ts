import { describe, expect, it } from "vitest";
import { partyTotal, scaleRange, totalLabel } from "./budgetTotals";

describe("scaleRange", () => {
  it("multiplies a range or a price for the party", () => {
    expect(scaleRange("$620–$865", 4)).toBe("$2,480–$3,460");
    expect(scaleRange("$1,265", 2)).toBe("$2,530");
    expect(scaleRange("$2.5k+", 3)).toBe("$7,500+");
  });

  it("gives up on something without a dollar amount", () => {
    expect(scaleRange("varies", 4)).toBeNull();
  });
});

describe("partyTotal", () => {
  it("works out the group total for a per-person budget", () => {
    expect(partyTotal("$620–$865", true, 6)).toBe("≈ $3,720–$5,190 for all 6");
    expect(partyTotal("$620–$865", true, 2)).toBe("≈ $1,240–$1,730 for both of you");
  });

  it("says nothing for one person, an unknown party or an older whole-party budget", () => {
    expect(partyTotal("$620", true, 1)).toBeNull();
    expect(partyTotal("$620", true, null)).toBeNull();
    expect(partyTotal("$620", false, 4)).toBeNull();
  });
});

describe("totalLabel", () => {
  it("says the total is per person, or who an older one was for", () => {
    expect(totalLabel("$620–$865", true, 4)).toBe("$620–$865 per person");
    expect(totalLabel("$2,000", false, 4)).toBe("$2,000 for 4 people");
    expect(totalLabel("$2,000", false, null)).toBe("$2,000");
    expect(totalLabel("", true, 4)).toBe("");
  });
});
