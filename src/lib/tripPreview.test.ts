import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { previewHtml, previewMeta } from "../../api/trip-preview";

const opts = { pageUrl: "https://app.test/t/abc", coverUrl: "https://fn.test/share-cover?token=abc", fallbackImage: "https://app.test/icon-512.png" };

// What a crawler sees: every meta tag's property/name → content.
const metaOf = (html: string) => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tags = new Map<string, string[]>();
  doc.querySelectorAll("meta[property], meta[name]").forEach(m => {
    const key = m.getAttribute("property") ?? m.getAttribute("name")!;
    tags.set(key, [...(tags.get(key) ?? []), m.getAttribute("content") ?? ""]);
  });
  return { title: doc.title, tags, doc };
};

describe("previewMeta", () => {
  it("leads with the trip and the organizer's ask, on the cover photo", () => {
    const meta = previewMeta({ title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: true }, opts);
    expect(meta.title).toBe("Lisbon · Mar 3 – 9, 2027");
    expect(meta.description).toMatch(/^Maya wants your take\./);
    expect(meta.image).toBe(opts.coverUrl);
    expect(meta.largeImage).toBe(true);
  });

  it("falls back to the app icon and a generic ask", () => {
    const meta = previewMeta({ title: "Kyoto", dates: null, organizerName: null, hasCover: false }, opts);
    expect(meta.title).toBe("Kyoto");
    expect(meta.description).toMatch(/^Your crew wants your take\./);
    expect(meta.image).toBe(opts.fallbackImage);
    expect(previewMeta(null, opts).title).toBe("A trip on Travellin'");
  });

  it("on a whole-trip link, says how many options there are to compare", () => {
    const meta = previewMeta({ title: "Lisbon", dates: null, organizerName: "Maya", hasCover: true, optionCount: 3 }, opts);
    expect(meta.description).toBe("Maya wants your take on 3 ways to do it. Tap to compare them and pick a favorite. No account needed.");
  });
});

describe("previewHtml", () => {
  const meta = previewMeta({ title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: true }, opts);
  const { title, tags, doc } = metaOf(previewHtml(meta, "https://app.test/t/abc?app=1"));

  it("carries exactly one of each tag a preview needs", () => {
    expect(title).toBe("Lisbon · Mar 3 – 9, 2027");
    expect(tags.get("og:title")).toEqual(["Lisbon · Mar 3 – 9, 2027"]);
    expect(tags.get("og:description")).toEqual([meta.description]);
    expect(tags.get("og:image")).toEqual([opts.coverUrl]);
    expect(tags.get("og:url")).toEqual([opts.pageUrl]);
    expect(tags.get("og:type")).toEqual(["website"]);
    expect(tags.get("twitter:card")).toEqual(["summary_large_image"]);
    expect(tags.get("twitter:image")).toEqual([opts.coverUrl]);
    expect(tags.get("robots")).toEqual(["noindex, nofollow"]);
  });

  it("links a person who lands here to the app", () => {
    expect(doc.querySelector("a")?.getAttribute("href")).toBe("https://app.test/t/abc?app=1");
  });

  it("escapes whatever the organizer typed", () => {
    const evil = previewMeta({ title: `"><script>alert(1)</script>`, dates: null, organizerName: `Bo"b <i>`, hasCover: false }, opts);
    const html = previewHtml(evil, "/");
    expect(html).not.toContain("<script>");
    const parsed = metaOf(html);
    expect(parsed.tags.get("og:title")).toEqual([`"><script>alert(1)</script>`]);
    expect(parsed.tags.get("og:description")?.[0]).toMatch(/^Bo"b <i> wants your take/);
  });
});

// The rewrite in vercel.json that sends only crawlers to the preview function.
describe("vercel.json crawler rule", () => {
  const config = JSON.parse(readFileSync(path.resolve(__dirname, "../../vercel.json"), "utf8"));
  const rule = config.rewrites.find((r: { source: string }) => r.source === "/t/:token");
  const pattern = new RegExp(rule.has[0].value.replace(/^\(\?i\)/, ""), "i");

  it("catches the chat apps' preview crawlers", () => {
    for (const ua of [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",
      "WhatsApp/2.23.20.0 A",
      "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
      "TelegramBot (like TwitterBot)",
      "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    ]) expect(pattern.test(ua), ua).toBe(true);
  });

  it("leaves people's browsers to the app", () => {
    for (const ua of [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
      "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0.0",
    ]) expect(pattern.test(ua), ua).toBe(false);
  });
});
