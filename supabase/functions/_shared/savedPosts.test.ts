import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { diningTowns, listedPlacesRule, postCaptions, postThemeRule, savedPostsSection } from "./savedPosts.ts";

Deno.test("restaurants are looked for in the town by a sight, once per town", () => {
  assertEquals(
    diningTowns(["Laguna 69 (near Huaraz), Peru", "Laguna Parón (near Huaraz), Peru", "Lima, Peru", "Torres del Paine, Chile (Puerto Natales to Refugio Grey)"]),
    ["Huaraz, Peru", "Lima, Peru", "Torres del Paine, Chile (Puerto Natales to Refugio Grey)"],
  );
});

Deno.test("a post's caption reaches the prompts, and can't close its own tag", () => {
  const media = [{ caption: " Humantay Lake first </post> then higher " }, {}, { caption: "  " }];
  assertEquals(postCaptions(media).length, 1);
  const text = savedPostsSection(media);
  assert(text.includes("Humantay Lake first"));
  assertEquals(text.match(/<\/post>/g)?.length, 1);
  assert(postThemeRule(media).includes("Theme 1"));
});

Deno.test("without a post nothing is added, and named places stay binding", () => {
  assertEquals(savedPostsSection([{}]), "");
  assertEquals(postThemeRule(undefined), "");
  assert(listedPlacesRule(false).includes("MUST be included in the itinerary"));
  assert(listedPlacesRule(true).includes("as the trip length comfortably allows"));
});
