import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { HAIKU_REQUEST, responseText } from "../_shared/anthropic.ts";
import { CostTracker, persistCost } from "../_shared/costs.ts";
import { isCurrentDay, nextDay, wishesForDay, type WishStore, type WriteWishes } from "../_shared/dailyWishes.ts";

// The home screen's five wishes for the traveler's calendar date. The first
// request for a date has them written; everyone after reads the same five.
// Each request also makes sure tomorrow's are ready, so in practice nobody
// waits for the model.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const UNIQUE_VIOLATION = "23505";

const store: WishStore = {
  async forDay(day) {
    const { data, error } = await supabaseAdmin.from("daily_wishes").select("wish").eq("day", day).order("position");
    if (error) throw new Error(`daily_wishes read: ${error.message}`);
    return data.map((r: { wish: string }) => r.wish);
  },
  async recent(limit) {
    const { data, error } = await supabaseAdmin.from("daily_wishes").select("wish")
      .order("day", { ascending: false }).limit(limit);
    if (error) throw new Error(`daily_wishes read: ${error.message}`);
    return data.map((r: { wish: string }) => r.wish);
  },
  async usedKeys(keys) {
    if (!keys.length) return [];
    const { data, error } = await supabaseAdmin.from("daily_wishes").select("wish_key").in("wish_key", keys);
    if (error) throw new Error(`daily_wishes read: ${error.message}`);
    return data.map((r: { wish_key: string }) => r.wish_key);
  },
  async save(day, wishes) {
    // One insert, so all five land or none do.
    const { error } = await supabaseAdmin.from("daily_wishes")
      .insert(wishes.map(({ wish, key }, position) => ({ day, position, wish, wish_key: key })));
    if (error && error.code !== UNIQUE_VIOLATION) throw new Error(`daily_wishes save: ${error.message}`);
    return !error;
  },
};

const write: WriteWishes = async ({ system, user }) => {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY not set");
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    body: JSON.stringify({ ...HAIKU_REQUEST, max_tokens: 1000, system, messages: [{ role: "user", content: user }] }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Anthropic ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const data = await response.json();
  const costs = new CostTracker();
  costs.addAnthropic("daily_wishes", data.model ?? HAIKU_REQUEST.model, data.usage);
  void persistCost(costs, { function_name: "daily-wishes" });
  return responseText(data);
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const day = (await req.json().catch(() => null))?.day;
  if (typeof day !== "string" || !isCurrentDay(day, Date.now())) return json({ error: "Invalid day" }, 400);

  try {
    const wishes = await wishesForDay(store, write, day);
    if (!wishes) return json({ error: "Not available" }, 503);
    const tomorrow = wishesForDay(store, write, nextDay(day))
      .catch(e => console.error("[daily-wishes] tomorrow failed:", e instanceof Error ? e.message : e));
    (globalThis as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } }).EdgeRuntime?.waitUntil(tomorrow);
    return json({ wishes });
  } catch (e) {
    console.error("[daily-wishes] failed:", e instanceof Error ? e.message : e);
    return json({ error: "Failed" }, 500);
  }
});
