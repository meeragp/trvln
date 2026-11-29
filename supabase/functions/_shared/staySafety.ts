// A safety check on the places to stay, run once the plan exists and before
// anything is written out.
//
// The generation prompt already forbids recommending a stay in an unsafe
// area, but that is one rule among dozens in a long prompt, competing with
// budget and location for the model's attention — and a cheap, well-reviewed
// hotel two streets into a neighborhood the research warned about is exactly
// the pick a budget rule pulls toward. So the stays are read once more, on
// their own, by a pass whose only question is safety, and anything it flags
// is replaced in code rather than left to the next prompt to remember.
//
// Fails open: an error, a timeout or an unreadable answer ships the stays as
// generated. The prompt rule still applied to them, and losing the whole
// itinerary to a failed check would leave the traveler with nothing.
//
// Self-contained on purpose (no remote imports) so its tests run anywhere.

export const SAFETY_MODEL = "claude-haiku-4-5";
const SAFETY_TIMEOUT_MS = 15_000;
const MAX_RESEARCH_CHARS = 8_000;

type Usage = Record<string, number> | undefined | null;
export type SafetyCosts = { addAnthropic(phase: string, model: string, usage: Usage): void };
export type SafetyTimePhase = <T>(name: string, fn: () => Promise<T>) => Promise<T>;

export type StayOption = {
  name: string;
  type?: string;
  area?: string;
  pricePerNight: string;
  why?: string;
  url: string;
  isPrimary: boolean;
};
export type StayLocation = { location: string; nights: number; options: StayOption[] };

export type Replacement = { name: string; type?: string; area: string; pricePerNight?: string; why?: string };

export type SafetyVerdict = {
  location: number;
  option: number;
  verdict: "safe" | "unsafe" | "unknown";
  unsafeArea?: string;
  reason?: string;
  replacement?: Replacement;
};

export type SafetyChange = {
  location: string;
  removed: string;
  unsafeArea?: string;
  reason?: string;
  replacedWith?: string;
};

const str = (v: unknown, max = 300): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;

// The accommodation array as the model wrote it, narrowed to what the check
// needs. Malformed entries pass through untouched — they are not ours to fix.
export function readStays(raw: unknown): StayLocation[] | null {
  if (!Array.isArray(raw)) return null;
  const out: StayLocation[] = [];
  for (const loc of raw) {
    if (!loc || typeof loc !== "object" || !Array.isArray((loc as StayLocation).options)) return null;
    out.push(loc as StayLocation);
  }
  return out;
}

// ── The question ────────────────────────────────────────────────────────────
export function buildSafetyPrompt(args: {
  destination: string;
  stays: StayLocation[];
  research: string;
  travelersLabel: string;
  budget: string;
}): string {
  const listing = args.stays.flatMap((loc, li) =>
    (loc.options ?? []).map((opt, oi) => ({
      location: li,
      option: oi,
      stop: loc.location,
      name: opt.name,
      type: opt.type,
      area: opt.area,
      why: opt.why,
    })));
  const research = args.research.trim().slice(0, MAX_RESEARCH_CHARS);

  return `You are checking the places to stay in a travel itinerary for safety before it goes to a traveler. Safety is the only question.

Destination: ${args.destination}
Traveling as: ${args.travelersLabel}
Accommodation budget: ${args.budget}

The places to stay:
${JSON.stringify(listing)}

${research ? `What web research found about where to stay and which areas to avoid:\n<research>\n${research}\n</research>` : "No web research is available; rely on what is widely known."}

For each place, judge the neighborhood it is in — its "area", or where the named property actually is — and answer:
- "unsafe" if the research above describes that area as unsafe, high-crime, sketchy or deserted after dark, or one to avoid as a base; or if government travel advice or common traveler knowledge widely says so. A visitor walks back to their bed at night, so an area that is fine by day but not after dark is unsafe for this purpose.
- "safe" if it is in a neighborhood visitors are commonly and comfortably based in.
- "unknown" if you cannot tell where the place is or what the area is like.

Do not flag an area for the ordinary pickpocketing or scam warnings that apply to every busy part of the city, or for being lively, touristy, gritty-looking, or full of nightlife. Flag real reputations for crime against visitors.

For every "unsafe" place, give a replacement in a neighborhood that IS safe, at a similar price where possible. Prefer a hotel or guesthouse the research names that sits in a safe area. If none fits, describe the area instead of inventing a property: name it like "Hotels in Chiado" (or "Whole apartment in Chiado" if the original was a rental), never a property you are not confident exists. Its "why" says in at most 30 words why it suits this traveler and that it is in a safer area.

Respond with ONLY a JSON object:
{"checks": [{"location": 0, "option": 0, "verdict": "safe" | "unsafe" | "unknown", "unsafeArea": "only when unsafe: the area's name", "reason": "only when unsafe: one short sentence, with its source", "replacement": {"name": "...", "type": "Hotel" | "Guesthouse" | "Vacation rental" | "...", "area": "NEIGHBORHOOD, CITY", "pricePerNight": "$X–$Y", "why": "..."}}]}
Include an entry for every place. "replacement" only on unsafe ones.`;
}

// ── Reading the answer ──────────────────────────────────────────────────────
export function parseSafetyResponse(text: string): SafetyVerdict[] | null {
  let parsed: unknown;
  try {
    const cleaned = text.replace(/```[a-z]*\n?/gi, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
  const checks = (parsed as { checks?: unknown })?.checks;
  if (!Array.isArray(checks)) return null;

  const verdicts: SafetyVerdict[] = [];
  for (const c of checks) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    if (!Number.isInteger(o.location) || !Number.isInteger(o.option)) continue;
    const verdict = o.verdict === "unsafe" || o.verdict === "safe" ? o.verdict : "unknown";
    const r = o.replacement as Record<string, unknown> | undefined;
    const name = str(r?.name, 120);
    const area = str(r?.area, 120);
    verdicts.push({
      location: o.location as number,
      option: o.option as number,
      verdict,
      unsafeArea: str(o.unsafeArea, 120),
      reason: str(o.reason, 240),
      replacement: name && area
        ? { name, area, type: str(r?.type, 40), pricePerNight: str(r?.pricePerNight, 40), why: str(r?.why, 300) }
        : undefined,
    });
  }
  return verdicts;
}

// ── Applying it ─────────────────────────────────────────────────────────────
const RENTAL_TYPE = /\b(apartment|rental|holiday let|house|home|villa|cabin|condo|chalet|cottage|flat|loft|bungalow|townhouse|airbnb|vrbo)s?\b/i;

// Links are built here rather than taken from the checker: a URL it made up
// is exactly what the rest of the pipeline refuses to ship.
export function stayUrl(
  option: { name: string; type?: string; area?: string },
  location: string,
  dates?: { checkin?: string; checkout?: string },
): string {
  const q = (s: string) => encodeURIComponent(s);
  const datePart = (inKey: string, outKey: string) =>
    dates?.checkin && dates?.checkout ? `${inKey}=${dates.checkin}&${outKey}=${dates.checkout}` : "";
  if (RENTAL_TYPE.test(option.type ?? "")) {
    const d = datePart("checkin", "checkout");
    return `https://www.airbnb.com/s/${q(option.area || location)}/homes${d ? `?${d}` : ""}`;
  }
  // An area-level pick ("Hotels in Chiado") searches the area, not that phrase.
  const term = /^(hotels?|stays?) in /i.test(option.name) ? (option.area || location) : `${option.name}, ${location}`;
  const d = datePart("checkin", "checkout");
  return `https://www.booking.com/searchresults.html?ss=${q(term)}${d ? `&${d}` : ""}`;
}

const norm = (s: string | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// The replacement must not sit in an area this same check flagged.
function inFlaggedArea(rep: Replacement, flagged: string[]): boolean {
  const area = norm(rep.area);
  const name = norm(rep.name);
  return flagged.some(f => {
    const key = norm(f);
    if (!key) return false;
    return area.includes(key) || name.includes(key);
  });
}

export function applySafetyVerdicts(
  stays: StayLocation[],
  verdicts: SafetyVerdict[],
  dates?: { checkin?: string; checkout?: string },
): { stays: StayLocation[]; changes: SafetyChange[] } {
  const unsafe = verdicts.filter(v => v.verdict === "unsafe");
  if (unsafe.length === 0) return { stays, changes: [] };
  const flaggedAreas = unsafe.map(v => v.unsafeArea).filter((a): a is string => !!a);
  const changes: SafetyChange[] = [];

  const next = stays.map((loc, li) => {
    const flaggedHere = new Map(unsafe.filter(v => v.location === li).map(v => [v.option, v]));
    if (flaggedHere.size === 0) return loc;

    const taken = new Set(loc.options.map(o => norm(o.name)));
    const options: StayOption[] = [];
    loc.options.forEach((opt, oi) => {
      const v = flaggedHere.get(oi);
      if (!v) { options.push(opt); return; }
      const rep = v.replacement;
      const usable = rep && !inFlaggedArea(rep, flaggedAreas) && !taken.has(norm(rep.name));
      changes.push({
        location: loc.location,
        removed: opt.name,
        unsafeArea: v.unsafeArea,
        reason: v.reason,
        replacedWith: usable ? rep.name : undefined,
      });
      if (!usable) return;
      taken.add(norm(rep.name));
      options.push({
        name: rep.name,
        ...(rep.type ?? opt.type ? { type: rep.type ?? opt.type } : {}),
        area: rep.area,
        pricePerNight: rep.pricePerNight ?? opt.pricePerNight,
        ...(rep.why ? { why: rep.why } : {}),
        url: stayUrl({ name: rep.name, type: rep.type ?? opt.type, area: rep.area }, loc.location, dates),
        isPrimary: opt.isPrimary,
      });
    });

    // Every option here was unsafe and none had a usable replacement. Never
    // ship the flagged picks; send the traveler to search the town instead,
    // with the reason, rather than leaving the stop with nowhere to sleep.
    if (options.length === 0) {
      const avoid = [...flaggedHere.values()].map(v => v.unsafeArea).filter(Boolean);
      const fallback = { name: `Stays in central ${loc.location}`, type: "Hotel", area: loc.location };
      options.push({
        ...fallback,
        pricePerNight: loc.options[0]?.pricePerNight ?? "",
        why: `We could not confirm a pick in a safe area, so this searches the whole town — choose a well-reviewed stay in the main visitor area${avoid.length ? `, not ${avoid.join(" or ")}` : ""}.`,
        url: stayUrl(fallback, loc.location, dates),
        isPrimary: true,
      });
    }

    // Exactly one recommended pick per stop, whatever was removed.
    if (!options.some(o => o.isPrimary)) options[0] = { ...options[0], isPrimary: true };
    let seenPrimary = false;
    for (let i = 0; i < options.length; i++) {
      if (options[i].isPrimary && seenPrimary) options[i] = { ...options[i], isPrimary: false };
      if (options[i].isPrimary) seenPrimary = true;
    }
    return { ...loc, options };
  });

  return { stays: next, changes };
}

// What the traveler is told. The area is the useful part: it is where not to
// book if they look elsewhere themselves.
export function describeChanges(changes: SafetyChange[]): string[] {
  return changes.map(c => {
    const where = c.unsafeArea ? ` away from ${c.unsafeArea}` : "";
    const why = c.reason ? ` (${c.reason.replace(/\.$/, "")})` : "";
    return `${c.location}: we moved a suggested stay${where}${why} — book in a safer area rather than going back to it.`;
  });
}

// ── The whole check ─────────────────────────────────────────────────────────
export async function checkStaySafety(args: {
  accommodation: unknown;
  destination: string;
  research: string;
  travelersLabel: string;
  budget: string;
  dates?: { checkin?: string; checkout?: string };
  apiKey: string;
  costs: SafetyCosts;
  timePhase: SafetyTimePhase;
  fetchImpl?: typeof fetch;
}): Promise<{ accommodation: unknown; changes: SafetyChange[] }> {
  const unchanged = { accommodation: args.accommodation, changes: [] as SafetyChange[] };
  const stays = readStays(args.accommodation);
  if (!stays || stays.every(l => l.options.length === 0)) return unchanged;
  const doFetch = args.fetchImpl ?? fetch;

  try {
    const response = await args.timePhase("stay_safety_check", () =>
      doFetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": args.apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: SAFETY_MODEL,
          messages: [{
            role: "user",
            content: buildSafetyPrompt({
              destination: args.destination, stays, research: args.research,
              travelersLabel: args.travelersLabel, budget: args.budget,
            }),
          }],
          max_tokens: 1500,
        }),
        signal: AbortSignal.timeout(SAFETY_TIMEOUT_MS),
      }));
    if (!response.ok) {
      console.error(`[safety] check failed: ${response.status} — shipping stays unchecked`);
      return unchanged;
    }
    const data = await response.json();
    args.costs.addAnthropic("stay_safety_check", SAFETY_MODEL, data.usage);
    const text = Array.isArray(data.content)
      ? data.content.filter((b: { type?: string }) => b?.type === "text").map((b: { text?: string }) => b.text ?? "").join("")
      : "";
    const verdicts = parseSafetyResponse(text);
    if (!verdicts) {
      console.error("[safety] unreadable answer — shipping stays unchecked");
      return unchanged;
    }
    const { stays: checked, changes } = applySafetyVerdicts(stays, verdicts, args.dates);
    const counts = { safe: 0, unsafe: 0, unknown: 0 };
    for (const v of verdicts) counts[v.verdict]++;
    console.log(`[safety] ${JSON.stringify(counts)}` + (changes.length ? ` changes=${JSON.stringify(changes)}` : ""));
    return { accommodation: checked, changes };
  } catch (err) {
    console.error("[safety] check skipped — shipping stays unchecked:", err);
    return unchanged;
  }
}
