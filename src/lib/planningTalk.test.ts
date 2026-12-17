import { describe, it, expect } from "vitest";
import { findPlanningTalk, PLANNING_TALK } from "./planningTalk";
import * as server from "../../supabase/functions/_shared/planningTalk";

describe("findPlanningTalk", () => {
  it.each([
    "Grab a warm sesame bagel, the bagel crawl trimmed to a single stop.",
    "The bagel crawl is trimmed to a single stop.",
    "This is the single bagel stop of this trip.",
    "It's this trip's only bagel stop.",
    "We've kept the afternoon free.",
    "Our pick for lunch on the Plateau.",
    "Lets us end near the airport.",
    "The plan routes you past the market first.",
    "The morning was cut down to one stop.",
    "Slotted in before the flight.",
  ])("flags %s", text => {
    expect(findPlanningTalk(text)).not.toEqual([]);
  });

  it.each([
    "Grab a warm sesame bagel straight from the oven.",
    "The afternoon is free for the Old Port.",
    "A tiny Plateau diner for poutine and a burger before the airport.",
    "Tickets run US$12 at the door.",
    "Cut through Parc La Fontaine to reach the Plateau.",
    "Plan on a short wait at the counter.",
    "One of the oldest delis in North America.",
  ])("leaves %s alone", text => {
    expect(findPlanningTalk(text)).toEqual([]);
  });

  it("matches the server's copy exactly", () => {
    expect(PLANNING_TALK.map(p => [p.label, p.re.source, p.re.flags]))
      .toEqual(server.PLANNING_TALK.map(p => [p.label, p.re.source, p.re.flags]));
  });
});
