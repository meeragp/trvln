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

Deno.test("Sonnet 5.5 and Sonnet 5 price apart, despite sharing a prefix", () => {
  const t = new CostTracker();
  const u = { input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, output_tokens: 100_000 };
  t.addAnthropic("a", "claude-sonnet-5-5", u);
  t.addAnthropic("b", "claude-sonnet-5", u);
  // $2 + $0.10 + $1.00, and $2 + $0.20 + $1.00
  assertEquals(t.entries.map((e) => e.usd), [3.1, 3.2]);
});

Deno.test("Perplexity Agent API rows use Perplexity's own cost when it is there", () => {
  const t = new CostTracker();
  t.addPerplexity("research_a", "openai/gpt-6-luna", {
    input_tokens: 5_000, output_tokens: 1_000, input_tokens_details: { cache_read_input_tokens: 1_000 },
    cost: { total_cost: 0.0042 },
  });
  assertEquals(t.entries[0].usd, 0.0042);
  assertEquals([t.entries[0].inputTokens, t.entries[0].cacheReadTokens], [4_000, 1_000]);
});

Deno.test("Perplexity Agent API rows without a cost are priced from tokens plus each Fast Search", () => {
  const t = new CostTracker();
  t.addPerplexity("research_a", "openai/gpt-6-luna", {
    input_tokens: 10_000, output_tokens: 2_000,
    tool_calls_details: { search_web: { invocation: 1 } },
  });
  // 10K x $0.20/M + 2K x $1.00/M + 1 x $0.001
  assertEquals(t.entries[0].usd, 0.005);
});
