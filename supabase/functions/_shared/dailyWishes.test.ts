import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { buildWishPrompt, isCurrentDay, nextDay, readWishes, wishesForDay, wishKey, type WishStore } from "./dailyWishes.ts";

function memoryStore() {
  const rows: { day: string; wish: string; key: string }[] = [];
  const store: WishStore = {
    forDay: async day => rows.filter(r => r.day === day).map(r => r.wish),
    recent: async n => rows.slice(-n).map(r => r.wish),
    usedKeys: async keys => rows.map(r => r.key).filter(k => keys.includes(k)),
    save: async (day, wishes) => {
      if (rows.some(r => r.day === day || wishes.some(w => w.key === r.key))) return false;
      rows.push(...wishes.map(w => ({ day, ...w })));
      return true;
    },
  };
  return { rows, store };
}
const answer = (open: string[], group: string[]) => JSON.stringify({ open, group });

Deno.test("a day's wishes are written once, then read back", async () => {
  const { store } = memoryStore();
  let calls = 0;
  const write = async () => { calls++; return answer(["Aa", "Bb", "Cc"], ["Xx", "Yy"]); };
  assertEquals(await wishesForDay(store, write, "2026-12-22"), ["Aa", "Xx", "Bb", "Yy", "Cc"]);
  assertEquals(await wishesForDay(store, write, "2026-12-22"), ["Aa", "Xx", "Bb", "Yy", "Cc"]);
  assertEquals(calls, 1);
});

Deno.test("a wish from any earlier day is never used again", async () => {
  const { store } = memoryStore();
  await wishesForDay(store, async () => answer(["Aa", "Bb", "Cc"], ["Xx", "Yy"]), "2026-12-22");
  const answers = [answer(["aa!", "Dd", "Ee"], ["Zz", "Ww"]), answer(["Dd", "Ee", "BB", "Ff"], ["xx", "Zz", "Ww"])];
  const next = await wishesForDay(store, async () => answers.shift()!, "2026-12-23");
  assertEquals(next, ["Dd", "Zz", "Ee", "Ww", "Ff"]);
});

Deno.test("two first visitors at once get the same five", async () => {
  const { store, rows } = memoryStore();
  let n = 0;
  const write = async () => { const i = n++; return answer([`A${i}`, `B${i}`, `C${i}`], [`X${i}`, `Y${i}`]); };
  const [one, two] = await Promise.all([1, 2].map(() => wishesForDay(store, write, "2026-12-22")));
  assertEquals(one, two);
  assertEquals(rows.length, 5);
});

Deno.test("gives up without saving when the model only repeats itself", async () => {
  const { store, rows } = memoryStore();
  assertEquals(await wishesForDay(store, async () => "sorry", "2026-12-22"), null);
  assertEquals(rows.length, 0);
});

Deno.test("drops wishes that are too long, doubled, unclean or the prompt's examples", () => {
  const { open, group } = readWishes("```json\n" + answer(
    ["Slow  trains.", "slow trains", "Japan, beyond Tokyo", "A wish that goes on for far too long to fit", "Sun — sea"],
    ["Six friends, one boat", 4 as unknown as string],
  ) + "\n```");
  assertEquals(open, ["Slow trains"]);
  assertEquals(group, ["Six friends, one boat"]);
  assertEquals(wishKey("São Paulo, 3 days!"), wishKey("são paulo 3 days"));
});

Deno.test("only dates it could be somewhere right now are accepted", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  assert(isCurrentDay("2026-12-22", now));
  assert(isCurrentDay("2026-12-23", now)); // UTC+14
  assert(!isCurrentDay("2026-12-24", now));
  assert(!isCurrentDay("2026-12-20", now));
  assert(!isCurrentDay("2026-02-31", now));
  assert(!isCurrentDay("nope", now));
  assertEquals(nextDay("2026-12-31"), "2027-01-01");
});

Deno.test("holidays are left out, and the model is never told the date", () => {
  const { open } = readWishes(answer(
    ["Snowy cities by Christmas", "Sun and sea before New Year", "New Year’s in Rome", "New Yorkers go north", "Easter Island on foot"], []));
  assertEquals(open, ["New Yorkers go north", "Easter Island on foot"]);
  assert(!/\d{4}-\d{2}/.test(JSON.stringify(buildWishPrompt(["Slow trains"]))));
});
