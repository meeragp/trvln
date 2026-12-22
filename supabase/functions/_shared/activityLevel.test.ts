import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { ACTIVITY_LEVELS, activityLevelClause, activityPlanRule, activityReviewCheck, adventureLabelFor } from "./activityLevel.ts";
import { ACTIVITY_LEVELS as FORM_LEVELS } from "../../../src/lib/activityLevel.ts";

Deno.test("the form and the planner use the same levels", () => {
  assertEquals(FORM_LEVELS.map((l) => l.id), [...ACTIVITY_LEVELS]);
});

Deno.test("an active trip says how hard it should be", () => {
  assert(adventureLabelFor("active", "hard").includes("HARD"));
  assert(adventureLabelFor("active", "easy").includes("EASY"));
});

Deno.test("overnight hikes are hard; expert is black-diamond, scrambling optional", () => {
  const hard = adventureLabelFor("active", "hard");
  assert(hard.includes("overnight") && hard.includes("nothing technical"));
  const expert = adventureLabelFor("active", "expert");
  assert(expert.includes("black-diamond") && expert.includes("not required"));
});

Deno.test("the level is ignored unless Active is picked, or when it is missing or unknown", () => {
  assertEquals(adventureLabelFor("none", "expert"), "Relaxed");
  assertEquals(adventureLabelFor("active"), "Active");
  assertEquals(adventureLabelFor("active", "extreme"), "Active");
  assertEquals(adventureLabelFor(undefined, "hard"), "");
  assertEquals(activityLevelClause("none", "expert"), "");
});

Deno.test("research is steered only away from the ordinary level", () => {
  assertEquals(activityLevelClause("active", "moderate"), "");
  assert(activityLevelClause("active", "expert").includes("elevation gain"));
});

Deno.test("only hard and expert trips have a minimum to plan and review against", () => {
  for (const rule of [activityPlanRule, activityReviewCheck]) {
    assert(rule("active", "expert").includes("EXPERT"));
    assert(rule("active", "hard").includes("HARD"));
    for (const [adventure, level] of [["active", "easy"], ["active", "moderate"], ["active", undefined], ["none", "expert"]]) {
      assertEquals(rule(adventure, level), "");
    }
  }
});
