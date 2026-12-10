import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { injectPreviewMeta, previewMeta } from "@/lib/sharePreview";

const indexHtml = readFileSync(path.resolve(__dirname, "../../index.html"), "utf8");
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
});

describe("injectPreviewMeta on the real index.html", () => {
  const meta = previewMeta({ title: "Lisbon", dates: "Mar 3 – 9, 2027", organizerName: "Maya", hasCover: true }, opts);
  const { title, tags, doc } = metaOf(injectPreviewMeta(indexHtml, meta));

  it("replaces the title and every OG/Twitter tag, with exactly one of each", () => {
    expect(title).toBe("Lisbon · Mar 3 – 9, 2027");
    expect(tags.get("og:title")).toEqual(["Lisbon · Mar 3 – 9, 2027"]);
    expect(tags.get("og:description")).toEqual([meta.description]);
    expect(tags.get("og:image")).toEqual([opts.coverUrl]);
    expect(tags.get("og:url")).toEqual([opts.pageUrl]);
    expect(tags.get("og:type")).toEqual(["website"]);
    expect(tags.get("twitter:card")).toEqual(["summary_large_image"]);
    expect(tags.get("twitter:image")).toEqual([opts.coverUrl]);
    expect(tags.get("description")).toEqual([meta.description]);
    expect(tags.get("robots")).toEqual(["noindex, nofollow"]);
  });

  it("keeps the rest of the page (app script, icons, viewport)", () => {
    expect(doc.querySelector('script[src="/src/main.tsx"]')).not.toBeNull();
    expect(doc.querySelector('link[rel="manifest"]')).not.toBeNull();
    expect(tags.get("viewport")).toHaveLength(1);
    expect(doc.getElementById("root")).not.toBeNull();
  });

  it("escapes whatever the organizer typed", () => {
    const evil = previewMeta({ title: `"><script>alert(1)</script>`, dates: null, organizerName: `Bo"b <i>`, hasCover: false }, opts);
    const html = injectPreviewMeta(indexHtml, evil);
    expect(html).not.toContain("<script>alert(1)</script>");
    const parsed = metaOf(html);
    expect(parsed.tags.get("og:title")).toEqual([`"><script>alert(1)</script>`]);
    expect(parsed.tags.get("og:description")?.[0]).toMatch(/^Bo"b <i> wants your take/);
  });
});
