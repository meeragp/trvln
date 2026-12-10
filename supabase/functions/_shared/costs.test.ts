import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { CostTracker } from "./costs.ts";

Deno.test("Claude Haiku 5.5 prices on its short-prompt card up to 100K prompt tokens", () => {
  const t = new CostTracker();
  t.addAnthropic("p", "claude-haiku-5-5", { input_tokens: 10_000, output_tokens: 1_000 });
  // 10K × $0.10/M + 1K × $0.50/M
  assertEquals(t.entries[0].usd, 0.0015);
});

Deno.test("Claude Haiku 5.5 prices on its long-prompt card past 100K, cache reads included", () => {
  const t = new CostTracker();
  t.addAnthropic("p", "claude-haiku-5-5", { input_tokens: 1_000, cache_read_input_tokens: 100_000, output_tokens: 1_000 });
  // 1K × $0.50/M + 100K × $0.05/M + 1K × $2.50/M
  assertEquals(t.entries[0].usd, 0.008);
});

Deno.test("Gemini models price with or without the models/ prefix", () => {
  const t = new CostTracker();
  t.addGeminiOpenAI("a", "gemini-4-hydrogen", { prompt_tokens: 1_000_000, completion_tokens: 0, total_tokens: 1_000_000 });
  t.addGeminiOpenAI("b", "models/gemini-3.5-flash-lite", { prompt_tokens: 0, completion_tokens: 1_000_000, total_tokens: 1_000_000 });
  assertEquals(t.entries.map((e) => e.usd), [1.5, 2.5]);
});
