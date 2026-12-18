import { describe, expect, it } from "vitest";
import { budgetTotals, inDollars, partyTotal, readTotal, scaleRange, totalLabel } from "./budgetTotals";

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

describe("readTotal", () => {
  it("reads a range in dollars", () => {
    expect(readTotal("$620–$865")).toEqual({ low: 620, high: 865, open: false, converted: false });
    expect(readTotal("$620 to $865")).toMatchObject({ low: 620, high: 865 });
  });

  it("adds up a total written in parts and currencies", () => {
    const m = readTotal("C$4,150–$6,050 plus $2,000–$2,800 flights")!;
    expect(m.converted).toBe(true);
    expect(Math.round(m.low)).toBe(Math.round(4150 * 0.72 + 2000));
    expect(Math.round(m.high)).toBe(Math.round(6050 * 0.72 + 2800));
  });

  it("leaves money it can't convert alone", () => {
    expect(readTotal("¥180,000–¥240,000")).toBeNull();
    expect(readTotal("about the same as last year")).toBeNull();
  });
});

describe("budgetTotals", () => {
  it("gives a per-person total as the share and works out the party's", () => {
    expect(budgetTotals("$620–$865", true, 4)).toEqual({ each: "$620–$865", party: "≈ $2,480–$3,460 for all 4" });
    expect(budgetTotals("$620–$865", true, 1)).toEqual({ each: "$620–$865", party: null });
  });

  it("splits an older whole-party total into one share in dollars", () => {
    expect(budgetTotals("C$4,150–$6,050 plus $2,000–$2,800 flights", false, 4)).toEqual({
      each: "≈ $1,250–$1,790",
      party: "≈ $4,990–$7,160 for all 4",
    });
    expect(budgetTotals("$2,000", false, 2)).toEqual({ each: "≈ $1,000", party: "$2,000 for both of you" });
  });

  it("can't split a whole-party total without knowing who is going", () => {
    expect(budgetTotals("$2,000", false, null)).toEqual({ each: null, party: null });
  });
});

describe("partyTotal", () => {
  it("works out the group total for a per-person budget", () => {
    expect(partyTotal("$620–$865", true, 6)).toBe("≈ $3,720–$5,190 for all 6");
    expect(partyTotal("$620–$865", true, 2)).toBe("≈ $1,240–$1,730 for both of you");
  });

  it("says nothing for one person or an unknown party", () => {
    expect(partyTotal("$620", true, 1)).toBeNull();
    expect(partyTotal("$620", true, null)).toBeNull();
  });
});

describe("totalLabel", () => {
  it("says each person's share", () => {
    expect(totalLabel("$620–$865", true, 4)).toBe("$620–$865 per person");
    expect(totalLabel("$2,000", false, 4)).toBe("≈ $500 per person");
    expect(totalLabel("C$4,150–$6,050 plus $2,000–$2,800 flights", false, 4)).toBe("≈ $1,250–$1,790 per person");
  });

  it("gives an older total as one figure when it can't split it", () => {
    expect(totalLabel("$2,000", false, null)).toBe("$2,000");
    expect(totalLabel("C$4,000", false, null)).toBe("≈ $2,880");
    expect(totalLabel("", true, 4)).toBe("");
  });
});

describe("inDollars", () => {
  it("converts a line in another currency and leaves dollars as written", () => {
    expect(inDollars("C$1,000–C$1,500")).toBe("≈ $720–$1,080");
    expect(inDollars("$200–$290")).toBe("$200–$290");
    expect(inDollars("Included")).toBe("Included");
  });
});
