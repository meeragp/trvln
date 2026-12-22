import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { ACTIVITY_LEVELS, activityLevelClause, adventureLabelFor } from "./activityLevel.ts";
import { ACTIVITY_LEVELS as FORM_LEVELS } from "../../../src/lib/activityLevel.ts";

Deno.test("the form and the planner use the same levels", () => {
  assertEquals(FORM_LEVELS.map((l) => l.id), [...ACTIVITY_LEVELS]);
});

Deno.test("an active trip says how hard it should be", () => {
  assert(adventureLabelFor("active", "hard").includes("HARD"));
  assert(adventureLabelFor("active", "easy").includes("EASY"));
});

Deno.test("tough overnight hikes are hard; scrambling is what makes a trip expert", () => {
  const hard = adventureLabelFor("active", "hard");
  assert(hard.includes("overnight") && hard.includes("no scrambling"));
  assert(!adventureLabelFor("active", "expert").includes("multi-day"));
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

Deno.test("an expert plan has a floor, which stays out of the search", () => {
  assert(adventureLabelFor("active", "expert").includes("at least one is a real scramble"));
  assert(!activityLevelClause("active", "expert").includes("full days"));
  assert(!adventureLabelFor("active", "easy").includes("full days"));
});
