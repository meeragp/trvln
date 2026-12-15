import { describe, expect, it } from "vitest";
import { inspirationItems, postTitle, tripWish, withItemPlaces } from "./tripPrompt";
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

describe("postTitle", () => {
  it("takes the first line with words, without tags, mentions or links", () => {
    expect(postTitle("#lisbon #travel\nBest pastel de nata in Belém 🥐 @mantegaria https://x.co/1")).toBe("Best pastel de nata in Belém 🥐");
  });

  it("cuts a long caption at a word", () => {
    expect(postTitle("Three perfect days wandering the hill towns of the Douro valley with wine at every stop", 40))
      .toBe("Three perfect days wandering the hill…");
  });

  it("is empty for a caption of tags alone, or none", () => {
    expect(postTitle("#fyp #travel #portugal")).toBe("");
    expect(postTitle(undefined)).toBe("");
  });
});

describe("inspirationItems", () => {
  const photo = (url: string): MediaItem => ({ type: "image", url });

  it("names an imported post by its caption, place, platform and poster, and links to it", () => {
    const media: MediaItem[] = [{
      type: "video", url: "https://x/cover.jpg", preview: "https://x/cover.jpg", frameUrls: ["https://x/f1.jpg"],
      caption: "Sunset at Miradouro #lisbon", sourceUrl: "https://www.tiktok.com/@lisbonlocal/video/123",
      places: ["Lisbon, Portugal"],
    }];
    expect(inspirationItems({ media })).toEqual([{
      thumb: "https://x/f1.jpg", kind: "video", title: "Sunset at Miradouro", places: ["Lisbon, Portugal"],
      platform: "TikTok", author: "@lisbonlocal", href: "https://www.tiktok.com/@lisbonlocal/video/123",
    }]);
  });

  it("prefers the poster the service named, and leaves a photo unlinked", () => {
    const [reel, pic] = inspirationItems({ media: [
      { type: "video", url: "https://x/c.jpg", sourceUrl: "https://www.instagram.com/reel/abc/", author: "wanderwithmia" },
      photo("https://x/a.jpg"),
    ] });
    expect([reel.platform, reel.author, reel.href]).toEqual(["Instagram", "wanderwithmia", "https://www.instagram.com/reel/abc/"]);
    expect([pic.kind, pic.platform, pic.href]).toEqual(["photo", "", ""]);
  });

  it("uses a video's first frame, skips blob previews and repeats, and stops at the limit", () => {
    const media: MediaItem[] = [
      { type: "image", preview: "blob:gone" },
      { type: "video", url: "https://x/clip.mp4", preview: "blob:abc", frameUrls: ["https://x/f1.jpg"] },
      photo("https://x/a.jpg"),
      photo("https://x/a.jpg"),
      photo("https://x/b.jpg"),
      photo("https://x/c.jpg"),
    ];
    expect(inspirationItems({ media }, 3).map(i => i.thumb)).toEqual(["https://x/f1.jpg", "https://x/a.jpg", "https://x/b.jpg"]);
  });

  it("finds an older import's link in the notes it was pasted into, only when the counts agree", () => {
    const imported = (n: number): MediaItem => ({ type: "video", url: `https://x/${n}.jpg`, frameUrls: [`https://x/${n}.jpg`] });
    const one = inspirationItems({ media: [imported(1)], additionalNotes: "https://www.tiktok.com/@azoreslove/video/9 " });
    expect([one[0].href, one[0].platform, one[0].author]).toEqual(["https://www.tiktok.com/@azoreslove/video/9", "TikTok", "@azoreslove"]);
    // Two posts but one link: which is which is unknown, so neither is linked
    const two = inspirationItems({ media: [imported(1), imported(2)], additionalNotes: "https://www.instagram.com/reel/a/" });
    expect(two.map(i => i.href)).toEqual(["", ""]);
  });

  it("is empty with no media", () => {
    expect(inspirationItems(null)).toEqual([]);
    expect(inspirationItems({ media: [] })).toEqual([]);
  });
});

describe("withItemPlaces", () => {
  const media: MediaItem[] = [
    { type: "video", url: "https://x/c1.jpg", frameUrls: ["https://x/1a.jpg", "https://x/1b.jpg"] },
    { type: "image", url: "https://x/p.jpg", places: ["Sintra, Portugal"] },
  ];

  it("pins places to the one item whose pictures were read", () => {
    const next = withItemPlaces(media, ["https://x/1a.jpg", "https://x/1b.jpg"], ["Lisbon, Portugal"]);
    expect(next[0].places).toEqual(["Lisbon, Portugal"]);
    expect(next[1]).toBe(media[1]);
  });

  it("adds to an item's places without repeating one", () => {
    const next = withItemPlaces(media, ["https://x/p.jpg"], ["sintra, portugal", "Cascais, Portugal"]);
    expect(next[1].places).toEqual(["Sintra, Portugal", "Cascais, Portugal"]);
  });

  it("leaves the media alone when the pictures came from several items, or nothing was found", () => {
    expect(withItemPlaces(media, ["https://x/1a.jpg", "https://x/p.jpg"], ["Lisbon, Portugal"])).toBe(media);
    expect(withItemPlaces(media, ["https://x/1a.jpg"], [])).toBe(media);
  });
});
