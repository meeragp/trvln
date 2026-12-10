import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import {
  sameHotel,
  bookingPage,
  expediaPage,
  findStayPages,
  hotelPicks,
  namesHotel,
  ownSite,
  pickPages,
} from "./stayPages.ts";

Deno.test("namesHotel needs every distinctive word of the name", () => {
  assert(namesHotel("Hotel El Bosque", "Hotel El Bosque, Monteverde (updated prices 2027)"));
  assert(namesHotel("Hotel El Bosque", "https://www.booking.com/hotel/cr/el-bosque"));
  assert(!namesHotel("Hotel El Bosque", "Hotel Belmar, Monteverde"));
  assert(!namesHotel("Hotel El Bosque", "Hotel Bosque Verde"));
  assert(namesHotel("Café Résidence", "Cafe Residence Lisbon"));
});

Deno.test("property page URLs are recognised and made canonical", () => {
  assertEquals(bookingPage("https://www.booking.com/hotel/cr/el-bosque.en-gb.html?aid=1&label=x"), "https://www.booking.com/hotel/cr/el-bosque.html");
  assertEquals(bookingPage("https://booking.com/hotel/cr/el-bosque.html"), "https://www.booking.com/hotel/cr/el-bosque.html");
  assertEquals(bookingPage("https://www.booking.com/searchresults.html?ss=El+Bosque"), undefined);
  assertEquals(bookingPage("https://www.booking.com/city/cr/monteverde.html"), undefined);
  assertEquals(
    expediaPage("https://www.expedia.co.uk/Monteverde-Hotels-Hotel-El-Bosque.h1234567.Hotel-Information?chkin=2027-01-01"),
    "https://www.expedia.com/Monteverde-Hotels-Hotel-El-Bosque.h1234567.Hotel-Information",
  );
  assertEquals(expediaPage("https://www.expedia.com/Monteverde-Hotels.d6046749.Travel-Guide-Hotels"), undefined);
});

Deno.test("pickPages takes only results that name the hotel", () => {
  const results = [
    { url: "https://www.booking.com/hotel/cr/belmar.html", title: "Hotel Belmar, Monteverde" },
    { url: "https://www.booking.com/hotel/cr/el-bosque.html", title: "Hotel El Bosque, Monteverde – Booking.com" },
    { url: "https://www.expedia.com/Monteverde-Hotels-Hotel-El-Bosque.h1234567.Hotel-Information" },
    { url: "https://www.booking.com/searchresults.html?ss=Hotel+El+Bosque", title: "Hotel El Bosque search" },
  ];
  assertEquals(pickPages("Hotel El Bosque", results), {
    booking: "https://www.booking.com/hotel/cr/el-bosque.html",
    expedia: "https://www.expedia.com/Monteverde-Hotels-Hotel-El-Bosque.h1234567.Hotel-Information",
  });
  assertEquals(pickPages("Hotel Fonda Vela", results), {});
});

Deno.test("ownSite skips social pages and booking sites", () => {
  assertEquals(ownSite("https://www.hotelelbosque.com/"), "https://www.hotelelbosque.com/");
  assertEquals(ownSite("https://www.facebook.com/hotelelbosque"), undefined);
  assertEquals(ownSite("https://www.booking.com/hotel/cr/el-bosque.html"), undefined);
  assertEquals(ownSite("not a url"), undefined);
});

Deno.test("hotelPicks leaves out rentals, area picks and hotels already looked up", () => {
  const acc = [{
    location: "Monteverde",
    options: [
      { name: "Hotel El Bosque", type: "Hotel" },
      { name: "Whole house in Santa Elena", type: "Vacation rental" },
      { name: "Hotels in Santa Elena", type: "Hotel" },
      { name: "Hotel Belmar", type: "Hotel", pages: { for: "Hotel Belmar" } },
    ],
  }];
  assertEquals(hotelPicks(acc).map(p => p.option.name), ["Hotel El Bosque"]);
});

Deno.test("findStayPages attaches pages from the search results and the place found", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("perplexity")) {
      return Promise.resolve(new Response(JSON.stringify({
        results: [{ url: "https://www.booking.com/hotel/cr/el-bosque.html", title: "Hotel El Bosque", snippet: "" }],
      })));
    }
    return Promise.resolve(new Response(JSON.stringify({
      places: [{ displayName: { text: "Hotel El Bosque" }, types: ["lodging", "hotel"], websiteUri: "https://www.hotelelbosque.com/" }],
    })));
  }) as typeof fetch;
  try {
    const acc = [{ location: "Monteverde", options: [{ name: "Hotel El Bosque", type: "Hotel" } as Record<string, unknown>] }];
    await findStayPages(acc, { perplexityKey: "k", placesKey: "k", deadline: Date.now() + 5_000 });
    assertEquals(acc[0].options[0].pages, {
      for: "Hotel El Bosque",
      booking: "https://www.booking.com/hotel/cr/el-bosque.html",
      website: "https://www.hotelelbosque.com/",
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("findStayPages ships without pages when the lookups fail", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error("down"))) as typeof fetch;
  try {
    const acc = [{ location: "Monteverde", options: [{ name: "Hotel El Bosque", type: "Hotel" } as Record<string, unknown>] }];
    await findStayPages(acc, { perplexityKey: "k", placesKey: "k", deadline: Date.now() + 5_000 });
    assertEquals(acc[0].options[0].pages, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("findStayPages records a hotel no lookup found, so it is not paid for again", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("perplexity")) {
      return Promise.resolve(new Response(JSON.stringify({
        results: [{ url: "https://www.booking.com/hotel/us/pepper-tree-inn.html", title: "Pepper Tree Inn Tahoe City" }],
      })));
    }
    return Promise.resolve(new Response(JSON.stringify({ places: [] })));
  }) as typeof fetch;
  try {
    const acc = [{ location: "Tahoe City", options: [{ name: "Tahoe City Inn", type: "Hotel" } as Record<string, unknown>] }];
    await findStayPages(acc, { perplexityKey: "k", placesKey: "k", deadline: Date.now() + 5_000 });
    // Pepper Tree's page is not Tahoe City Inn's
    assertEquals(acc[0].options[0].pages, { for: "Tahoe City Inn" });
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("findStayPages leaves a hotel unrecorded when a lookup failed, to try again", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("perplexity")) return Promise.resolve(new Response("rate limited", { status: 429 }));
    return Promise.resolve(new Response(JSON.stringify({ places: [] })));
  }) as typeof fetch;
  try {
    const acc = [{ location: "Tahoe City", options: [{ name: "Tahoe City Inn", type: "Hotel" } as Record<string, unknown>] }];
    await findStayPages(acc, { perplexityKey: "k", placesKey: "k", deadline: Date.now() + 5_000 });
    assertEquals(acc[0].options[0].pages, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test("sameHotel does not take another hotel that shares the town's name", () => {
  assert(sameHotel("Pepper Tree Inn", "Pepper Tree Inn Tahoe City", "Tahoe City"));
  assert(!sameHotel("Tahoe City Inn", "Pepper Tree Inn Tahoe City", "Tahoe City"));
  assert(sameHotel("Tahoe City Inn", "Tahoe City Inn", "Tahoe City"));
  assert(!sameHotel("Tahoe City Inn", "Tahoe City Lodge", "Tahoe City"));
  assert(sameHotel("Hotel El Bosque", "el bosque", "Monteverde"));
  assert(sameHotel("Hotel El Bosque", "Hotel El Bosque in Monteverde", "Monteverde"));
});

Deno.test("pickPages reads the listing's name from a title or a page address", () => {
  const tahoe = [
    { url: "https://www.booking.com/hotel/us/pepper-tree-inn.html", title: "Pepper Tree Inn Tahoe City, Tahoe City – Updated 2027 Prices" },
    { url: "https://www.expedia.com/Tahoe-City-Hotels-Pepper-Tree-Inn.h111.Hotel-Information" },
    { url: "https://www.expedia.com/Tahoe-City-Hotels-Tahoe-City-Inn.h222.Hotel-Information" },
  ];
  assertEquals(pickPages("Pepper Tree Inn", tahoe, "Tahoe City"), {
    booking: "https://www.booking.com/hotel/us/pepper-tree-inn.html",
    expedia: "https://www.expedia.com/Tahoe-City-Hotels-Pepper-Tree-Inn.h111.Hotel-Information",
  });
  assertEquals(pickPages("Tahoe City Inn", tahoe, "Tahoe City"), {
    expedia: "https://www.expedia.com/Tahoe-City-Hotels-Tahoe-City-Inn.h222.Hotel-Information",
  });
});

Deno.test("findStayPages treats a reply without results as a failure, not as not listed", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("perplexity")) return Promise.resolve(new Response(JSON.stringify({ error: "changed" })));
    return Promise.resolve(new Response(JSON.stringify({ places: [] })));
  }) as typeof fetch;
  try {
    const acc = [{ location: "Tahoe City", options: [{ name: "Tahoe City Inn", type: "Hotel" } as Record<string, unknown>] }];
    await findStayPages(acc, { perplexityKey: "k", placesKey: "k", deadline: Date.now() + 5_000 });
    assertEquals(acc[0].options[0].pages, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});
