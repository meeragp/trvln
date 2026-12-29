import { describe, expect, it } from "vitest";
import type { CellObject } from "write-excel-file/browser";
import { unzipSync, strFromU8 } from "fflate";
import { portugalPreferences, portugalTrip } from "@/test/fixtures/portugalTrip";
import { buildTripWorkbook, dayBlocks, type SheetTab } from "./tripSheet";
import { workbookFile } from "./tripSheetFile";

const values = (tab: SheetTab) => tab.rows.map(r => r.map(c => (c as CellObject | null)?.value));
const build = (data = portugalTrip, prefs = portugalPreferences) => buildTripWorkbook(data, prefs, "Slow Portugal");
const linkOn = (tab: SheetTab, name: string) => {
  const rows = values(tab);
  for (const { cell, url } of tab.links ?? []) {
    if (String(rows[Number(cell.slice(1)) - 1][cell.charCodeAt(0) - 65]).startsWith(name)) return url;
  }
  return undefined;
};

// jsdom's Blob has no arrayBuffer().
const bytes = (blob: Blob) => new Promise<Uint8Array>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(blob);
});

describe("trip workbook", () => {
  it("has a tab for each thing the trip has, and none for what it lacks", () => {
    expect(build().tabs.map(t => t.name)).toEqual(["Schedule", "Flights & stays", "To book", "Budget", "Ideas & notes"]);
    const bare = build({
      ...portugalTrip, summary: { ...portugalTrip.summary, assumptions: [], weather: undefined },
      accommodation: [], bookingChecklist: [], alternatives: [], flights: { options: [] }, budget: { items: [], total: "" },
    });
    expect(bare.tabs.map(t => t.name)).toEqual(["Schedule"]);
  });

  it("splits a long trip into even blocks", () => {
    expect(dayBlocks(8).map(b => b.length)).toEqual([8]);
    expect(dayBlocks(10).map(b => b.length)).toEqual([5, 5]);
    expect(dayBlocks(15).map(b => b.length)).toEqual([5, 5, 5]);
    expect(dayBlocks(15).flat()).toEqual(Array.from({ length: 15 }, (_, i) => i));
  });

  it("dates the days only when the dates are settled", () => {
    expect(values(build().tabs[0])[3][1]).toBe("Day 1\nFri, Jun 4");
    expect(values(build(portugalTrip, { ...portugalPreferences, flexibleDays: 3 }).tabs[0])[3][1]).toBe("Day 1");
  });

  it("opens stops where the app does, and leaves checkouts and trains plain", () => {
    const schedule = build().tabs[0];
    expect(linkOn(schedule, "Pena Palace")).toBe("https://www.parquesdesintra.pt/en/");
    expect(linkOn(schedule, "Casa Guedes")).toContain("google.com/maps");
    expect(linkOn(schedule, "Cervejaria Ramiro")).toContain("Cervejaria%20Ramiro%20Lisboa");
    expect(linkOn(schedule, "Check out")).toBeUndefined();
    expect(linkOn(schedule, "Train to Porto")).toBeUndefined();
  });

  it("says which days are locked", () => {
    const days = portugalTrip.days.map((d, i) => (i === 1 ? { ...d, periods: [], locked: true } : d));
    expect(values(build({ ...portugalTrip, days }).tabs[0])[3][2]).toContain("Unlock the trip");
  });

  it("writes links and the status list into the file", async () => {
    const blob = await workbookFile(build());
    const files = unzipSync(await bytes(blob));
    const read = (path: string) => strFromU8(files[path]);
    expect(read("xl/worksheets/sheet1.xml")).toContain("<hyperlinks>");
    // The mark is its own coloured piece of text; the name before it is plain.
    expect(read("xl/worksheets/sheet1.xml").match(/t="inlineStr"/g)).toHaveLength(build().tabs[0].links!.length);
    expect(read("xl/worksheets/sheet1.xml")).toMatch(/FF0E7490"\/><rFont val="Arial"\/><\/rPr><t xml:space="preserve"> ↗<\/t>/);
    expect(read("xl/worksheets/_rels/sheet1.xml.rels")).toContain("api=1&amp;query=");
    expect(read("xl/worksheets/sheet3.xml")).toContain("To book,Booked,Skip");
  });
});
