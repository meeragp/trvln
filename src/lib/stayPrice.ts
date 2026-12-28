/**
 * A stay's price as its card shows it. `pricePerNight` is meant to be a bare
 * range ("$65–$90"), but plans sometimes carry the fine print with it
 * ("$0–$25 (campsite fee Bs 10–15 per person; often part of a package)"). The
 * range is the price; the rest is a note that reads as ordinary text.
 */
export function splitStayPrice(raw: string | undefined): { price: string; perNight: boolean; note: string } {
  const text = (raw ?? "").trim();
  const cut = text.search(/\s*\(|\s*;|,\s|\s[–—-]\s(?![$€£¥\d])/);
  const head = cut > 0 ? text.slice(0, cut) : text;
  const price = head.replace(/\s*(?:\/|per\s+|a\s+)night\b/i, "").trim();
  let note = cut > 0 ? text.slice(cut).replace(/^[\s;,–—-]+/, "").trim() : "";
  // Only a note that is one whole parenthetical loses its brackets.
  if (/^\([^()]*\)$/.test(note)) note = note.slice(1, -1).trim();
  return {
    price,
    // "Free" or "Included in the trek" is not an amount per night.
    perNight: /\d/.test(price),
    note: note && note[0].toUpperCase() + note.slice(1),
  };
}
