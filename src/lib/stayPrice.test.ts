import { describe, expect, it } from "vitest";
import { splitStayPrice } from "./stayPrice";

describe("splitStayPrice", () => {
  it("leaves a bare price alone", () => {
    expect(splitStayPrice("$65–$90")).toEqual({ price: "$65–$90", perNight: true, note: "" });
    expect(splitStayPrice("$1,200 – $1,500")).toEqual({ price: "$1,200 – $1,500", perNight: true, note: "" });
  });

  it("moves the fine print into a note", () => {
    expect(splitStayPrice("$0–$25 (campsite fee Bs 10–15 per person; often included in a guided 3-day package of roughly $120–$300)")).toEqual({
      price: "$0–$25",
      perNight: true,
      note: "Campsite fee Bs 10–15 per person; often included in a guided 3-day package of roughly $120–$300",
    });
    expect(splitStayPrice("$40, breakfast included")).toEqual({ price: "$40", perNight: true, note: "Breakfast included" });
  });

  it("does not say per night twice, or of something with no amount", () => {
    expect(splitStayPrice("$80/night").price).toBe("$80");
    expect(splitStayPrice("$80 per night (low season)")).toEqual({ price: "$80", perNight: true, note: "Low season" });
    expect(splitStayPrice("Included in the trek").perNight).toBe(false);
    expect(splitStayPrice(undefined)).toEqual({ price: "", perNight: false, note: "" });
  });
});
