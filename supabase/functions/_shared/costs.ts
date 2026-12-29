import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ── Vendor pricing snapshot (USD per million tokens) ────────────────────────
// Verified 2026-08-14 against vendor pricing pages; Claude Haiku 5.5 and the
// Gemini 4 Hydrogen / 3.5 Flash-Lite rows added 2026-12-10, Sonnet 5.5 and 5
// on 2026-12-11. These are constants, not a
// live feed: when a vendor reprices, this table is what makes every cost row
// wrong, so it carries the date and the units to make an audit possible.
// Anthropic cache economics: writes bill at 1.25x input, reads at 0.1x
// (0.05x on Sonnet 5.5).
type TokenPrice = {
  inPerM: number;
  outPerM: number;
  cacheWritePerM?: number;
  cacheReadPerM?: number;
  // A second rate card for long prompts: when the whole prompt (uncached +
  // cache write + cache read tokens) is over `overPromptTokens`, every token
  // of the request bills at these rates instead.
  longPrompt?: { overPromptTokens: number } & Omit<TokenPrice, "longPrompt">;
};

const PRICE: Record<string, TokenPrice> = {
  "claude-sonnet-4-6": { inPerM: 3.0, outPerM: 15.0, cacheWritePerM: 3.75, cacheReadPerM: 0.30 },
  // Sonnet 5.5 before Sonnet 5: an id is matched by prefix, longest listed first.
  // Cache reads on 5.5 are 0.05x input, not 0.1x. Sonnet 5 is here for the
  // server-side fallback, which answers on it.
  "claude-sonnet-5-5": { inPerM: 2.0, outPerM: 10.0, cacheWritePerM: 2.50, cacheReadPerM: 0.10 },
  "claude-sonnet-5": { inPerM: 2.0, outPerM: 10.0, cacheWritePerM: 2.50, cacheReadPerM: 0.20 },
  // Two rate cards, split at a 100K-token prompt. Cache writes 1.25x input,
  // reads 0.1x, as on the other Claude models.
  "claude-haiku-5-5": {
    inPerM: 0.10, outPerM: 0.50, cacheWritePerM: 0.125, cacheReadPerM: 0.01,
    longPrompt: { overPromptTokens: 100_000, inPerM: 0.50, outPerM: 2.50, cacheWritePerM: 0.625, cacheReadPerM: 0.05 },
  },
  // Perplexity Agent API, `effort: "fast"`: GPT-6 Luna on the priority service
  // tier, which bills 2x the listed $0.10 / $0.50. Used only when a response
  // carries no cost of its own (Perplexity's usage.cost.total_cost wins).
  // The fallback model, GPT-5.6 Luna, is listed $0.20 / $1.20, so 2x again.
  "openai/gpt-6-luna": { inPerM: 0.20, outPerM: 1.00, cacheReadPerM: 0.02 },
  "openai/gpt-5.6-luna": { inPerM: 0.40, outPerM: 2.40, cacheReadPerM: 0.04 },
  // Output includes thinking tokens on both.
  "gemini-4-hydrogen": { inPerM: 1.50, outPerM: 7.50 },
  "gemini-3.5-flash-lite": { inPerM: 0.30, outPerM: 2.50 },
};

// Google Flights fares, per search on each provider's entry plan: SearchApi
// $40 for 10,000, SerpApi $25 for 1,000. Larger plans cost less per search;
// update with the plan in use.
const FLIGHT_SEARCH_FEE_USD = { searchapi: 0.004, serpapi: 0.025 } as const;
// Perplexity Search API (/search): $5 per 1,000 requests, no tokens.
const PERPLEXITY_REQUEST_FEE_USD = 0.005;
// Agent API web_search with Fast Search, as `effort: "fast"` runs it: $1 per
// 1,000 invocations, on top of the model's tokens.
const PERPLEXITY_FAST_SEARCH_FEE_USD = 0.001;

// Google Places API (New) Text Search at the Pro field tier (display name,
// rating, review count, price level): $35 per 1,000 requests. No tokens —
// the whole cost is the per-request fee.
const PLACES_TEXT_SEARCH_FEE_USD = 0.035;
// Google Places API (New) Place Photo: $7 per 1,000 photo requests.
const PLACES_PHOTO_FEE_USD = 0.007;
// Google Places API (New) Place Details at the Pro field tier (display name):
// $17 per 1,000 requests. Asking only for the id and photos is free.
const PLACES_DETAILS_FEE_USD = 0.017;
// Google Places API (New) Place Details asked only for the location (the
// Essentials tier): $5 per 1,000 requests.
const PLACES_LOCATION_FEE_USD = 0.005;

// Dated model ids ("claude-haiku-4-5-20251001") price as their base model,
// and Gemini's "models/" prefix is dropped ("models/gemini-4-hydrogen").
function priceFor(model: string): TokenPrice | null {
  const id = model.replace(/^models\//, "");
  if (PRICE[id]) return PRICE[id];
  const base = Object.keys(PRICE).find(k => id.startsWith(k));
  return base ? PRICE[base] : null;
}

export type CostEntry = {
  phase: string;
  vendor: "anthropic" | "perplexity" | "google" | "searchapi" | "serpapi";
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  requests: number;
  usd: number;
};

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export class CostTracker {
  entries: CostEntry[] = [];

  private push(entry: Omit<CostEntry, "usd">, extraUsd = 0) {
    const card = priceFor(entry.model);
    if (!card) {
      // An unknown model means the table is stale. Record the tokens with a
      // zero price rather than dropping the row — a visible gap beats a
      // silently low total.
      console.warn(`[cost] no price for model ${entry.model} — recording tokens at $0`);
      this.entries.push({ ...entry, usd: round6(extraUsd) });
      return;
    }
    const promptTokens = entry.inputTokens + entry.cacheWriteTokens + entry.cacheReadTokens;
    const p = card.longPrompt && promptTokens > card.longPrompt.overPromptTokens ? card.longPrompt : card;
    const usd =
      (entry.inputTokens * p.inPerM +
        entry.outputTokens * p.outPerM +
        entry.cacheWriteTokens * (p.cacheWritePerM ?? p.inPerM) +
        entry.cacheReadTokens * (p.cacheReadPerM ?? p.inPerM)) / 1_000_000 +
      extraUsd;
    this.entries.push({ ...entry, usd: round6(usd) });
  }

  // Anthropic Messages API usage object, streaming or not.
  addAnthropic(phase: string, model: string, usage: Record<string, number> | undefined | null) {
    if (!usage) return;
    this.push({
      phase, vendor: "anthropic", model,
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      requests: 1,
    });
  }

  // Perplexity Agent API. usage.cost.total_cost is Perplexity's own figure,
  // search fees included, and wins over ours when present. Without it the
  // tokens are priced at the model's rate and each web search at the Fast
  // Search fee.
  addPerplexity(phase: string, model: string, usage: Record<string, unknown> | undefined | null) {
    const u = (usage ?? {}) as {
      input_tokens?: number; output_tokens?: number;
      input_tokens_details?: { cache_read_input_tokens?: number; cached_tokens?: number };
      cost?: { total_cost?: number };
      tool_calls_details?: Record<string, { invocation?: number }>;
    };
    const cacheRead = u.input_tokens_details?.cache_read_input_tokens ?? u.input_tokens_details?.cached_tokens ?? 0;
    const tokens = {
      // input_tokens counts cached tokens too; price them once, as cache reads.
      inputTokens: Math.max(0, (u.input_tokens ?? 0) - cacheRead),
      outputTokens: u.output_tokens ?? 0,
      cacheWriteTokens: 0,
      cacheReadTokens: cacheRead,
    };
    const vendorTotal = typeof u.cost?.total_cost === "number" ? u.cost.total_cost : null;
    if (vendorTotal !== null) {
      this.entries.push({ phase, vendor: "perplexity", model, ...tokens, requests: 1, usd: round6(vendorTotal) });
      return;
    }
    const searches = Object.values(u.tool_calls_details ?? {})
      .reduce((n, t) => n + (typeof t?.invocation === "number" ? t.invocation : 0), 0);
    this.push({ phase, vendor: "perplexity", model, ...tokens, requests: 1 }, searches * PERPLEXITY_FAST_SEARCH_FEE_USD);
  }

  // Perplexity Search API: raw results, no model, flat per-request pricing.
  addPerplexitySearch(phase: string, requests: number) {
    if (!requests) return;
    this.entries.push({
      phase, vendor: "perplexity", model: "search",
      inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
      requests,
      usd: round6(requests * PERPLEXITY_REQUEST_FEE_USD),
    });
  }

  // Google Flights fares and price calendar (SearchApi or SerpApi): flat
  // per-search pricing. A search answered from SerpApi's one-hour cache is
  // free, so this can overstate a regenerated trip slightly.
  addFlightSearches(vendor: keyof typeof FLIGHT_SEARCH_FEE_USD, phase: string, requests: number) {
    if (!requests) return;
    this.entries.push({
      phase, vendor, model: "google-flights",
      inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
      requests,
      usd: round6(requests * FLIGHT_SEARCH_FEE_USD[vendor]),
    });
  }

  // Google Places Text Search: flat per-request pricing, no usage object.
  addGooglePlaces(phase: string, requests: number) {
    if (!requests) return;
    this.entries.push({
      phase, vendor: "google", model: "places-text-search",
      inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
      requests,
      usd: round6(requests * PLACES_TEXT_SEARCH_FEE_USD),
    });
  }

  // Google Places Place Details: flat per-request pricing, like Text Search.
  addGooglePlaceDetails(phase: string, requests: number) {
    if (!requests) return;
    this.entries.push({
      phase, vendor: "google", model: "places-details",
      inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
      requests,
      usd: round6(requests * PLACES_DETAILS_FEE_USD),
    });
  }

  // Google Places Place Details asked only for the location: a map pin. The
  // id-only search that comes before it is free, so it is not recorded.
  addGooglePlaceLocations(phase: string, requests: number) {
    if (!requests) return;
    this.entries.push({
      phase, vendor: "google", model: "places-location",
      inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
      requests,
      usd: round6(requests * PLACES_LOCATION_FEE_USD),
    });
  }

  // Google Places Place Photo: flat per-request pricing, like Text Search.
  addGooglePlacePhotos(phase: string, requests: number) {
    if (!requests) return;
    this.entries.push({
      phase, vendor: "google", model: "places-photo",
      inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0,
      requests,
      usd: round6(requests * PLACES_PHOTO_FEE_USD),
    });
  }

  // Gemini generateContent usageMetadata. Thinking tokens bill as output.
  addGemini(phase: string, model: string, usage: Record<string, number> | undefined | null) {
    if (!usage) return;
    this.push({
      phase, vendor: "google", model,
      inputTokens: usage.promptTokenCount ?? 0,
      outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      cacheWriteTokens: 0, cacheReadTokens: 0, requests: 1,
    });
  }

  // Gemini through its OpenAI-compatible endpoint reports usage in OpenAI's
  // shape. Thinking tokens bill as output but are not consistently included in
  // completion_tokens, so derive the output side from total_tokens when the
  // vendor gives one — total - prompt captures thoughts under either
  // convention, and completion_tokens is the fallback when it doesn't.
  addGeminiOpenAI(phase: string, model: string, usage: Record<string, number> | undefined | null) {
    if (!usage) return;
    const promptTokens = usage.prompt_tokens ?? 0;
    const completionTokens = usage.completion_tokens ?? 0;
    const totalTokens = usage.total_tokens ?? 0;
    const outputTokens = totalTokens > promptTokens + completionTokens
      ? totalTokens - promptTokens
      : completionTokens;
    this.addGemini(phase, model, {
      promptTokenCount: promptTokens,
      candidatesTokenCount: outputTokens,
    });
  }

  summary() {
    const byPhase: Record<string, number> = {};
    const byVendor: Record<string, number> = {};
    for (const e of this.entries) {
      byPhase[e.phase] = round6((byPhase[e.phase] ?? 0) + e.usd);
      byVendor[e.vendor] = round6((byVendor[e.vendor] ?? 0) + e.usd);
    }
    const total = round6(this.entries.reduce((n, e) => n + e.usd, 0));
    return { total_usd: total, by_phase: byPhase, by_vendor: byVendor, calls: this.entries.length };
  }
}

export type CostRow = {
  function_name: string;
  batch_id?: string | null;
  job_id?: string | null;
  theme?: string | null;
  day_count?: number | null;
  mode?: string | null;
  grounded?: boolean | null;
  request_id?: string | null;
  user_id?: string | null;
};

// Fail-soft by design: cost accounting must never take a generation down, and
// the table may not exist yet if the migration hasn't been pushed. The [cost]
// log line above every insert is the fallback record either way.
export async function persistCost(tracker: CostTracker, row: CostRow): Promise<void> {
  try {
    const client = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );
    const s = tracker.summary();
    const { error } = await client.from("generation_costs").insert({
      ...row,
      total_usd: s.total_usd,
      by_vendor: s.by_vendor,
      by_phase: s.by_phase,
      entries: tracker.entries,
    });
    if (error) console.warn("[cost] persist failed (logged above instead):", error.message);
  } catch (err) {
    console.warn("[cost] persist failed (logged above instead):", err);
  }
}
