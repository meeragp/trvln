// The network behind friends' ideas (see inspiration.ts for the logic): the
// social video service for TikTok and Instagram, a careful page fetch for any
// other link, Gemini to spot the place, and Google Places to pin it.

import type { CostTracker } from "./costs.ts";
import { callGeminiWithFallback, fetchGeminiChat, GEMINI_FAST, GEMINI_GENERAL } from "./gemini.ts";
import { identifyPrompt, isFetchable, readIdentify, type IdeaDeps } from "./inspiration.ts";
import { placesSearch } from "./placesSearch.ts";

const PAGE_MAX_BYTES = 512 * 1024;
const MAX_HOPS = 5;
// A plain, generic client name: some sites refuse requests with none.
const USER_AGENT = "Mozilla/5.0 (compatible; trvln-link-reader/1.0)";

/**
 * Fetches a pasted URL one redirect at a time, checking every hop: a friend's
 * link must never lead the server to an internal address.
 */
async function follow(start: string): Promise<{ response: Response; url: string } | null> {
  let url = start;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!isFetchable(url)) return null;
    const response = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(8_000),
    });
    const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!next) return { response, url };
    await response.body?.cancel();
    url = new URL(next, url).toString();
  }
  return null;
}

async function readCapped(response: Response): Promise<string | null> {
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !/text\/html|application\/xhtml/i.test(type) || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < PAGE_MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  const bytes = new Uint8Array(Math.min(size, PAGE_MAX_BYTES));
  let at = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, bytes.length - at);
    bytes.set(c.subarray(0, take), at);
    at += take;
    if (at >= bytes.length) break;
  }
  return new TextDecoder().decode(bytes);
}

export function liveIdeaDeps(costs: CostTracker): IdeaDeps {
  return {
    async extractVideo(url) {
      const service = Deno.env.get("SOCIAL_VIDEO_SERVICE_URL");
      if (!service) throw new Error("SOCIAL_VIDEO_SERVICE_URL is not configured");
      // A sleeping host answers its first request with a gateway error: retry.
      let response: Response | null = null;
      for (const delayMs of [0, 3000, 6000]) {
        if (delayMs) await new Promise(r => setTimeout(r, delayMs));
        response = await fetch(`${service}/extract`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
          signal: AbortSignal.timeout(60_000),
        });
        if (response.status !== 502 && response.status !== 503) break;
        await response.body?.cancel();
      }
      if (!response?.ok) throw new Error(`video service ${response?.status}`);
      const data = await response.json();
      const frameUrls = Array.isArray(data.frameUrls) ? data.frameUrls.filter((u: unknown) => typeof u === "string") : [];
      return {
        frameUrls,
        ...(typeof data.thumbnailUrl === "string" ? { thumbnailUrl: data.thumbnailUrl } : {}),
        ...(typeof data.caption === "string" ? { caption: data.caption } : {}),
      };
    },

    async resolveRedirect(url) {
      const landed = await follow(url).catch(() => null);
      if (!landed) return null;
      await landed.response.body?.cancel();
      return landed.url;
    },

    async fetchPage(url) {
      const landed = await follow(url).catch(() => null);
      return landed ? await readCapped(landed.response).catch(() => null) : null;
    },

    async identify({ destination, text, imageUrls }) {
      const apiKey = Deno.env.get("GOOGLE_API_KEY");
      if (!apiKey) return { summary: "", places: [] };
      const content: unknown[] = [{ type: "text", text: `<shared>\n${text.slice(0, 2000) || "(no text)"}\n</shared>` }];
      for (const u of imageUrls) content.push({ type: "image_url", image_url: { url: u } });
      // Frames need the general model's eyes; text alone is quick work.
      const models = imageUrls.length ? [GEMINI_GENERAL, GEMINI_FAST] : [GEMINI_FAST, GEMINI_GENERAL];
      const result = await callGeminiWithFallback(models, model => fetchGeminiChat(apiKey, model, {
        messages: [{ role: "system", content: identifyPrompt(destination) }, { role: "user", content }],
        response_format: { type: "json_object" },
      }, { effort: "low" }));
      for (const f of result.failures) console.error(`[ideas] ${f.model}: HTTP ${f.status} (${f.kind}) ${f.message.slice(0, 200)}`);
      if (!result.ok) return { summary: "", places: [] };
      costs.addGeminiOpenAI(imageUrls.length ? "idea_video_identify" : "idea_page_identify", result.model, result.data.usage);
      return readIdentify(result.data.choices?.[0]?.message?.content ?? "");
    },

    lookupPlace: placesSearch(costs, { phase: "idea_places", logTag: "ideas" }),
  };
}
