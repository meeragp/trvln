#!/usr/bin/env node
// Quality checks for a generated itinerary, encoding the four reported failure
// modes documented in docs/itinerary-quality-criteria.md:
//
//   C1  repetitive days (duplicate activities across days; uniform day structure)
//   C2  disconnected days (location ping-pong across the trip)
//   C3  within-day proximity (stops scattered beyond the day's area)
//   C4  flat descriptions (generic labels, no why-this-why-now)
//   C5  planning talk (copy about how the plan was made, not about the trip)
//   C6  a trip that cannot be done as ordered (altitude, hours; --judge only)
//
// Structural checks run offline on the itinerary JSON alone. C3 and the softer
// halves of C2/C4 need judgment, so `--judge` adds an LLM pass when
// ANTHROPIC_API_KEY is set. Exit code 1 when any check FAILs.
//
// Usage: node scripts/eval-itinerary.mjs <itinerary.json> [--judge]

import { readFileSync } from "node:fs";
// Shared with the edge functions, so the check and the prompt rule agree.
// Node runs a .ts import with no build step (type stripping, Node 22.18+).
import { findPlanningTalk } from "../supabase/functions/_shared/planningTalk.ts";

const [, , filePath, ...flags] = process.argv;
if (!filePath) {
  console.error("Usage: node scripts/eval-itinerary.mjs <itinerary.json> [--judge]");
  process.exit(2);
}
const useJudge = flags.includes("--judge");
const itinerary = JSON.parse(readFileSync(filePath, "utf8"));

const days = (itinerary.days ?? []).filter(
  d => Array.isArray(d.periods) && d.periods.length > 0,
);
if (days.length === 0) {
  console.error("No generated days in this itinerary (all empty/locked?) — nothing to evaluate.");
  process.exit(2);
}

const results = [];
const report = (id, status, detail) => results.push({ id, status, detail });

// ── helpers ─────────────────────────────────────────────────────────────────
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "in", "at", "on", "to", "for", "with",
  "walk", "visit", "explore", "tour", "stroll", "morning", "afternoon", "evening",
]);
const tokens = s =>
  new Set(
    String(s).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
      .filter(w => w.length > 2 && !STOPWORDS.has(w)),
  );
const jaccard = (a, b) => {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
};
const activitiesOf = day =>
  (day.periods ?? []).flatMap(p => p.activities ?? [])
    .filter(a => a?.name && !(a.tags ?? []).includes("transit"));

// ── C1a: duplicate / near-duplicate activities across days ──────────────────
{
  const entries = days.flatMap(day =>
    activitiesOf(day).map(a => ({
      day: day.dayNumber,
      name: a.name,
      toks: tokens(`${a.name} ${a.description ?? ""}`),
    })),
  );
  const dupes = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j];
      if (a.day === b.day) continue; // same-day dupes are a different (rarer) bug
      const exact = a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
      if (exact || jaccard(a.toks, b.toks) >= 0.6) {
        dupes.push(`day ${a.day} "${a.name}" ≈ day ${b.day} "${b.name}"`);
      }
    }
  }
  report(
    "C1a cross-day activity repetition",
    dupes.length === 0 ? "PASS" : "FAIL",
    dupes.length ? dupes.join("; ") : `${entries.length} activities, no cross-day repeats`,
  );
}

// ── C1b: structural monotony ────────────────────────────────────────────────
{
  const counts = days.flatMap(d => (d.periods ?? []).map(p => (p.activities ?? []).length));
  const twos = counts.filter(c => c === 2).length;
  const uniformRate = counts.length ? twos / counts.length : 0;
  // A short trip can legitimately be uniform; only call it monotony with
  // enough days that variation should have appeared somewhere.
  const monotonous = days.length >= 4 && uniformRate > 0.9;
  report(
    "C1b uniform day structure",
    monotonous ? "FAIL" : "PASS",
    `${Math.round(uniformRate * 100)}% of ${counts.length} periods have exactly 2 activities` +
      (days.length < 4 ? " (trip too short to judge monotony)" : ""),
  );
}

// ── C2: location ping-pong across the trip ──────────────────────────────────
{
  const locs = days.map(d => String(d.location ?? "").trim().toLowerCase()).filter(Boolean);
  const revisits = [];
  const seen = new Map(); // location -> last day index it appeared
  locs.forEach((loc, i) => {
    if (seen.has(loc) && seen.get(loc) < i - 1) {
      // Returned to a location after having left it. The final day returning to
      // the first location (gateway city, for departure) is legitimate.
      const isFinalReturn = i === locs.length - 1 && loc === locs[0];
      // So is passing back through a hub on the way to somewhere new (Lima
      // between the coast and the Andes): the next place is one not seen yet.
      const next = locs.slice(i).find(l => l !== loc);
      const isHub = next !== undefined && !seen.has(next);
      if (!isFinalReturn && !isHub) revisits.push(`day ${days[i].dayNumber} returns to "${days[i].location}"`);
    }
    seen.set(loc, i);
  });
  report(
    "C2 day-to-day continuity",
    revisits.length === 0 ? "PASS" : "FAIL",
    revisits.length ? revisits.join("; ") : `route: ${[...new Set(locs)].join(" → ")}`,
  );
}

// ── C4: description quality ─────────────────────────────────────────────────
{
  const GENERIC = [
    "hidden gem", "must-see", "must see", "a must", "iconic landmark",
    "charming local", "world-famous", "something for everyone", "a variety of",
    "vibrant atmosphere", "picturesque", "breathtaking views", "quaint",
  ];
  const descs = days.flatMap(d =>
    (d.periods ?? []).flatMap(p => [
      ...(p.activities ?? []).map(a => a.description ?? ""),
      ...(p.dining ?? []).map(x => x.description ?? ""),
    ]),
  ).filter(Boolean);
  const words = s => s.split(/\s+/).filter(Boolean).length;
  const mean = descs.reduce((n, d) => n + words(d), 0) / (descs.length || 1);
  const genericHits = descs.filter(d => GENERIC.some(g => d.toLowerCase().includes(g)));
  const thin = descs.filter(d => words(d) < 8).length;
  // Activity-type shorthand that assumes the reader already knows the sport.
  // Deliberately a short, precise list — a blanket all-caps check would flag
  // legitimate proper nouns (MAAT, MoMA) and airport codes in transit rows.
  const SHORTHAND = [
    { abbr: /\bMTB\b/i, plain: /mountain.bik/i },
    { abbr: /\bSUP\b/, plain: /paddle.?board/i },
    { abbr: /\bATV\b/, plain: /all.terrain|quad/i },
    { abbr: /\bUTV\b/, plain: /side.by.side|utility/i },
    { abbr: /\b4WD\b|\b4x4\b/i, plain: /four.wheel|off.road/i },
    { abbr: /\bXC\b/, plain: /cross.country/i },
  ];
  const jargonHits = [];
  for (const day of days) {
    for (const p of day.periods ?? []) {
      for (const a of p.activities ?? []) {
        const text = `${a.name ?? ""} ${a.description ?? ""}`;
        for (const { abbr, plain } of SHORTHAND) {
          if (abbr.test(text) && !plain.test(text)) {
            jargonHits.push(`day ${day.dayNumber} "${a.name}" uses shorthand with no plain-words explanation`);
          }
        }
      }
    }
  }
  const problems = [];
  if (jargonHits.length > 0) problems.push(jargonHits.join("; "));
  if (genericHits.length > 0) {
    problems.push(`${genericHits.length} generic phrase(s): ${genericHits.slice(0, 3).map(d => `"${d.slice(0, 60)}"`).join("; ")}`);
  }
  if (mean < 12) problems.push(`mean description length ${mean.toFixed(1)} words — one-liners, no room for why-this`);
  if (thin / (descs.length || 1) > 0.3) problems.push(`${thin}/${descs.length} descriptions under 8 words`);
  report(
    "C4 description quality (structural)",
    problems.length === 0 ? "PASS" : "FAIL",
    problems.length ? problems.join("; ") : `${descs.length} descriptions, mean ${mean.toFixed(1)} words, no generic phrases`,
  );
}

// ── C5: planning talk ───────────────────────────────────────────────────────
// Copy speaks to the traveler about the trip, never about how it was put
// together ("trimmed to a single stop", "the plan", "we've kept…").
{
  const fields = [];
  const add = (where, text) => { if (typeof text === "string" && text) fields.push({ where, text }); };
  (itinerary.summary?.highlights ?? []).forEach((h, i) => add(`highlight ${i + 1}`, h));
  (itinerary.summary?.assumptions ?? []).forEach((a, i) => add(`note ${i + 1}`, a));
  add("vibe", itinerary.summary?.vibeSummary);
  for (const loc of itinerary.accommodation ?? []) {
    for (const o of loc.options ?? []) add(`stay "${o.name}"`, o.why);
  }
  for (const day of days) {
    add(`day ${day.dayNumber} title`, day.title);
    add(`day ${day.dayNumber} overview`, day.overview);
    add(`day ${day.dayNumber} transit note`, day.transitNote);
    for (const p of day.periods ?? []) {
      for (const a of p.activities ?? []) add(`day ${day.dayNumber} "${a.name}"`, `${a.name ?? ""}. ${a.description ?? ""}`);
      for (const x of p.dining ?? []) add(`day ${day.dayNumber} "${x.name}"`, x.description);
    }
  }
  const hits = fields.flatMap(({ where, text }) => {
    const found = findPlanningTalk(text);
    return found.length ? [`${where}: "${found.join('", "')}"`] : [];
  });
  report(
    "C5 planning talk",
    hits.length === 0 ? "PASS" : "FAIL",
    hits.length ? hits.slice(0, 6).join("; ") + (hits.length > 6 ? `; +${hits.length - 6} more` : "") : `${fields.length} pieces of copy, none about the planning`,
  );
}

// ── C3 + nuance: LLM judge ──────────────────────────────────────────────────
async function judge() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    report("C3 within-day proximity (judge)", "SKIP", "no ANTHROPIC_API_KEY — structural checks only");
    return;
  }
  const compact = days.map(d => ({
    day: d.dayNumber,
    title: d.title,
    location: d.location,
    transitNote: d.transitNote,
    periods: (d.periods ?? []).map(p => ({
      label: p.label,
      activities: (p.activities ?? []).map(a => ({ name: a.name, description: a.description })),
      dining: (p.dining ?? []).map(x => x.name),
    })),
  }));
  const prompt = `You are auditing a travel itinerary against five quality criteria. Judge harshly, the way a local would.

C1 Repetition: do any two days feel like variations of each other, in content or rhythm?
C2 Continuity: do consecutive days relate geographically, or does the trip ping-pong between areas? Going back through a hub city because the way to the next region runs through it is right, not a fault.
C3 Proximity: within each day, are the activities and the assigned restaurants plausibly near each other and ordered without backtracking? Name any day whose stops are scattered.
C4 Excitement and clarity: do descriptions say plainly WHAT each activity is — could a reader who has never heard of the sport, operator, or abbreviation follow it, the way an old-school travel agent would prescribe it? — and why each pick is right for this trip at that hour, rather than generic labels that would survive being moved to another city?
C6 Feasibility: can this traveler really do it, in this order? Altitude (the first high night low enough, days above 4,000 m only after two nights at altitude and near 5,000 m after three, the highest outing late), days whose travel and outings fit their hours, and things that only run at certain hours, on certain days or in certain seasons. Is there a clearly better order of the regions, and does the last day depend on a boat or small plane before a long flight home? Conditions should be prepared for, not avoided: leaving out a highlight because it is high or hard, when acclimatising or reordering would make it work, is a failure too. Is the traveler told what they would not know to ask? Name the day.

The itinerary:
${JSON.stringify(compact)}

Respond with ONLY JSON: {"scores": {"C1": 1-5, "C2": 1-5, "C3": 1-5, "C4": 1-5, "C6": 1-5}, "failures": ["specific problem naming the day", ...]}. 5 = a knowledgeable local planned it; 3 = acceptable; 1 = clearly generated. An empty failures array is a normal outcome.`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      // The judge stays on Sonnet 4.6 by default so scores before and after the
      // generator's move to Sonnet 5.5 are judged the same way. Newer judges
      // think before answering, and the thinking counts against max_tokens.
      model: process.env.EVAL_JUDGE_MODEL || "claude-sonnet-4-6",
      max_tokens: 8000,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) {
    report("LLM judge", "SKIP", `API error ${res.status}`);
    return;
  }
  const data = await res.json();
  // By block type: on newer models a thinking block comes first.
  const text = (data.content ?? []).filter((b) => typeof b?.text === "string").map((b) => b.text).join("");
  const raw = text.replace(/```[a-z]*\n?/gi, "").trim();
  try {
    const parsed = JSON.parse(raw);
    const scores = parsed.scores ?? {};
    for (const c of ["C1", "C2", "C3", "C4", "C6"]) {
      const s = Number(scores[c]);
      report(`${c} (judge)`, s >= 3 ? "PASS" : "FAIL", `score ${s}/5`);
    }
    for (const f of parsed.failures ?? []) report("judge finding", "INFO", String(f));
  } catch {
    report("LLM judge", "SKIP", `unparseable judge response: ${raw.slice(0, 200)}`);
  }
}

if (useJudge) await judge();
else report("C3 within-day proximity (judge)", "SKIP", "run with --judge and ANTHROPIC_API_KEY for C3 and nuance checks");

// ── report ──────────────────────────────────────────────────────────────────
let failed = false;
for (const r of results) {
  if (r.status === "FAIL") failed = true;
  console.log(`${r.status.padEnd(4)} ${r.id}${r.detail ? ` — ${r.detail}` : ""}`);
}
console.log(failed ? "\nRESULT: FAIL" : "\nRESULT: PASS");
process.exit(failed ? 1 : 0);
