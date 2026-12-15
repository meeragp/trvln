import { describe, expect, it } from "vitest";
import { inspirationThumbs, tripWish } from "./tripPrompt";
import type { MediaItem } from "@/components/MediaDropZone";

describe("tripWish", () => {
  it("keeps the traveler's words and drops pasted links", () => {
    expect(tripWish({ additionalNotes: "https://www.tiktok.com/@a/video/1  somewhere warm,\n  great food " }))
      .toBe("somewhere warm, great food");
  });

  it("is empty for links alone, blank notes, or a trip saved without preferences", () => {
    expect(tripWish({ additionalNotes: "https://instagram.com/reel/x www.tiktok.com/t/y" })).toBe("");
    expect(tripWish({ additionalNotes: "   " })).toBe("");
    expect(tripWish(null)).toBe("");
  });
});

describe("inspirationThumbs", () => {
  const photo = (url: string): MediaItem => ({ type: "image", url });

  it("uses a photo's stored url and a video's first frame", () => {
    const media: MediaItem[] = [
      photo("https://x/a.jpg"),
      { type: "video", url: "https://x/clip.mp4", preview: "blob:abc", frameUrls: ["https://x/f1.jpg"] },
    ];
    expect(inspirationThumbs({ media })).toEqual(["https://x/a.jpg", "https://x/f1.jpg"]);
  });

  it("skips blob previews, repeats, and stops at the limit", () => {
    const media: MediaItem[] = [
      { type: "image", preview: "blob:gone" },
      photo("https://x/a.jpg"),
      photo("https://x/a.jpg"),
      photo("https://x/b.jpg"),
      photo("https://x/c.jpg"),
      photo("https://x/d.jpg"),
    ];
    expect(inspirationThumbs({ media })).toEqual(["https://x/a.jpg", "https://x/b.jpg", "https://x/c.jpg"]);
  });

  it("is empty with no media", () => {
    expect(inspirationThumbs(null)).toEqual([]);
    expect(inspirationThumbs({ media: [] })).toEqual([]);
  });
});
