// Writes a trip workbook as an .xlsx file. The same file is downloaded for
// Excel and uploaded to Google Drive, which turns it into a Google Sheet, so
// the two can never look different.
//
// Loaded only when someone exports: it brings the spreadsheet library with it.

import writeExcelFile, { type Feature, type FileContent } from "write-excel-file/browser";
import { insertElementMarkupAccordingToOrderOfSiblings, sanitizeAttributeValue, sanitizeTextContent } from "write-excel-file/utility";
import { BOOKED, LINK, LINK_MARK, type SheetTab, type TripWorkbook } from "./tripSheet";

/** Lists of answers to pick from, which the library has no option for. */
const dropdowns = (tabs: SheetTab[]): Feature<FileContent> => ({
  files: {
    transform: {
      "xl/worksheets/sheet{id}.xml": {
        transform: (xml, _options, { sheetIndex }) => {
          const lists = tabs[sheetIndex]?.dropdowns ?? [];
          if (!lists.length) return xml;
          const markup = lists.map(({ range, options }) =>
            `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${sanitizeAttributeValue(range)}">` +
            `<formula1>${sanitizeTextContent(`"${options.join(",")}"`)}</formula1></dataValidation>`).join("");
          return insertElementMarkupAccordingToOrderOfSiblings(
            xml, "xl/worksheets/sheet{id}.xml", "worksheet", `<dataValidations count="${lists.length}">${markup}</dataValidations>`,
          );
        },
      },
    },
  },
});

const run = (text: string, color?: string) => text &&
  `<r><rPr>${color ? "<b/>" : ""}<u val="none"/><sz val="10"/>${color ? `<color rgb="FF${color.slice(1)}"/>` : ""}<rFont val="Arial"/></rPr>` +
  `<t xml:space="preserve">${sanitizeTextContent(text)}</t></r>`;

/** Plain text with its link mark in the link colour. A file can only link a
 *  whole cell, so the mark is what says the cell opens something. */
const markedText = (text: string) => {
  const at = text.indexOf(LINK_MARK);
  if (at < 0) return run(text);
  const end = at + LINK_MARK.length;
  return run(text.slice(0, at)) + run(text.slice(at, end), LINK) + run(text.slice(end));
};

/** Links on ordinary cells. The library only links through formulas. */
const cellLinks = (tabs: SheetTab[]): Feature<FileContent> => ({
  files: {
    transform: {
      "xl/worksheets/sheet{id}.xml": {
        transform: (xml, _options, { sheetIndex }) => {
          const links = tabs[sheetIndex]?.links ?? [];
          if (!links.length) return xml;
          const markup = links.map(({ cell }, i) => `<hyperlink ref="${cell}" r:id="rId-link-${i + 1}"/>`).join("");
          let marked = xml;
          for (const { cell, text } of links) {
            marked = marked.replace(new RegExp(`<c r="${cell}"([^>]*?) t="s"([^>]*)><v>\\d+</v></c>`),
              (_whole, before: string, after: string) =>
                `<c r="${cell}"${before} t="inlineStr"${after}><is>${markedText(text)}</is></c>`);
          }
          return insertElementMarkupAccordingToOrderOfSiblings(
            marked, "xl/worksheets/sheet{id}.xml", "worksheet", `<hyperlinks>${markup}</hyperlinks>`,
          );
        },
      },
      "xl/worksheets/_rels/sheet{id}.xml.rels": {
        insert: (_options, { sheetIndex }) => (tabs[sheetIndex]?.links ?? []).map(({ url }, i) =>
          `<Relationship Id="rId-link-${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"` +
          ` Target="${sanitizeAttributeValue(url)}" TargetMode="External"/>`).join(""),
      },
    },
  },
});

export async function workbookFile(workbook: TripWorkbook): Promise<Blob> {
  return writeExcelFile(
    workbook.tabs.map(tab => ({
      sheet: tab.name,
      data: tab.rows,
      columns: tab.widths.map(width => ({ width })),
      stickyRowsCount: tab.frozenRows,
      stickyColumnsCount: tab.frozenColumns,
      conditionalFormatting: tab.bookedRows && [{
        cellRange: { from: { row: tab.bookedRows.from, column: 1 }, to: { row: tab.bookedRows.to, column: tab.bookedRows.columns } },
        condition: { formula: `$A${tab.bookedRows.from}="${BOOKED}"` },
        style: { backgroundColor: "#DDE8D3" },
      }],
      showGridLines: false,
      orientation: "landscape" as const,
    })),
    { fontFamily: "Arial", fontSize: 10, features: [dropdowns(workbook.tabs), cellLinks(workbook.tabs)] },
  ).toBlob();
}
