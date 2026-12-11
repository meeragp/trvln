import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { callGeminiWithFallback, classifyGeminiError, fetchGeminiChat, GEMINI_FAST, GEMINI_GENERAL } from "./gemini.ts";

const GENERAL = GEMINI_GENERAL;
const FAST = GEMINI_FAST;

// Shapes of Google's real 429 bodies (OpenAI-compatible endpoint wraps them in an array)
const freeTier429 = JSON.stringify([{ error: {
  code: 429, status: "RESOURCE_EXHAUSTED",
  message: "You exceeded your current quota, please check your plan and billing details.",
  details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
    quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests" }] }],
} }]);
const perMinute429 = JSON.stringify({ error: {
  code: 429, status: "RESOURCE_EXHAUSTED", message: "Resource has been exhausted.",
  details: [{ violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel" }] }],
} });

const json = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

Deno.test("classifies quota, rate limit, outage and other errors", () => {
  const q = classifyGeminiError(429, freeTier429, GENERAL);
  assertEquals(q.kind, "quota");
  assertEquals(q.message, "You exceeded your current quota, please check your plan and billing details.");
  assertEquals(classifyGeminiError(429, perMinute429, GENERAL).kind, "rate_limit");
  assertEquals(classifyGeminiError(503, "overloaded", GENERAL).kind, "unavailable");
  assertEquals(classifyGeminiError(400, "{}", GENERAL).kind, "other");
  assertEquals(classifyGeminiError(429, "not json", GENERAL).message, "not json");
});

Deno.test("uses Pro when it works", async () => {
  const calls: string[] = [];
  const r = await callGeminiWithFallback([GENERAL, FAST], (m) => { calls.push(m); return Promise.resolve(json(200, { m })); });
  assertEquals(r.ok && r.model, GENERAL);
  assertEquals(calls, [GENERAL]);
});

Deno.test("falls back to Flash when Pro is out of quota", async () => {
  const r = await callGeminiWithFallback([GENERAL, FAST], (m) =>
    Promise.resolve(m === GENERAL ? json(429, freeTier429) : json(200, { ok: 1 })));
  assertEquals(r.ok, true);
  if (r.ok) {
    assertEquals(r.model, FAST);
    assertEquals(r.data, { ok: 1 });
    assertEquals(r.failures.map((f) => f.kind), ["quota"]);
  }
});

Deno.test("falls back on outage and network error", async () => {
  const r1 = await callGeminiWithFallback([GENERAL, FAST], (m) =>
    Promise.resolve(m === GENERAL ? json(503, "overloaded") : json(200, {})));
  assertEquals(r1.ok && r1.model, FAST);
  const r2 = await callGeminiWithFallback([GENERAL, FAST], (m) =>
    m === GENERAL ? Promise.reject(new Error("reset")) : Promise.resolve(json(200, {})));
  assertEquals(r2.ok && r2.model, FAST);
});

Deno.test("does not retry a bad request on another model", async () => {
  const calls: string[] = [];
  const r = await callGeminiWithFallback([GENERAL, FAST], (m) => { calls.push(m); return Promise.resolve(json(400, "bad")); });
  assertEquals(r.ok, false);
  assertEquals(calls, [GENERAL]);
});

Deno.test("reports every failure when all models fail", async () => {
  const r = await callGeminiWithFallback([GENERAL, FAST], (m) =>
    Promise.resolve(json(429, m === GENERAL ? freeTier429 : perMinute429)));
  assertEquals(r.ok, false);
  assertEquals(r.failures.map((f) => [f.model, f.kind]), [[GENERAL, "quota"], [FAST, "rate_limit"]]);
});

// Stands in for fetch, recording each request body it was sent
function stubFetch(statuses: number[]) {
  const sent: Record<string, unknown>[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    return Promise.resolve(new Response("{}", { status: statuses[sent.length - 1] ?? 200 }));
  }) as typeof fetch;
  return { sent, restore: () => { globalThis.fetch = original; } };
}

Deno.test("an effort is sent as reasoning_effort on every model, and left out when not asked for", async () => {
  const stub = stubFetch([200, 200, 200]);
  try {
    await fetchGeminiChat("key", FAST, { messages: [] }, { effort: "minimal" });
    await fetchGeminiChat("key", GENERAL, { messages: [] }, { effort: "medium" });
    await fetchGeminiChat("key", GENERAL, { messages: [] });
    assertEquals(stub.sent.map((b) => b.reasoning_effort), ["minimal", "medium", undefined]);
    assertEquals(stub.sent.map((b) => b.model), [FAST, GENERAL, GENERAL]);
  } finally { stub.restore(); }
});

Deno.test("an effort the API refuses is asked again with the model's default", async () => {
  const stub = stubFetch([400, 200]);
  try {
    const response = await fetchGeminiChat("key", FAST, { messages: [] }, { effort: "minimal" });
    assertEquals(response.status, 200);
    assertEquals(stub.sent.map((b) => b.reasoning_effort), ["minimal", undefined]);
  } finally { stub.restore(); }
});
