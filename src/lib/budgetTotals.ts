// A trip's budget is priced per person (see budget.perPerson). These say so
// and work out what it comes to for the whole party.

const AMOUNT = /\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?/gi;

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** A price or range multiplied for `people`: "$620–$865" × 4 is
 *  "$2,480–$3,460". Keeps a trailing "+". Null when no dollar amount can be
 *  read from it. */
export function scaleRange(range: string, people: number): string | null {
  const amounts = [...range.matchAll(AMOUNT)]
    .slice(0, 2)
    .map(m => parseFloat(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1))
    .filter(n => Number.isFinite(n) && n > 0);
  if (amounts.length === 0) return null;
  const scaled = amounts.map(n => usd(n * people)).join("–");
  return /\+\s*$/.test(range.trim()) ? `${scaled}+` : scaled;
}

/** The total for everyone going, for a per-person budget with more than one
 *  person: "≈ $2,480–$3,460 for all 4". Null otherwise. */
export function partyTotal(total: string | undefined, perPerson: boolean | undefined, headCount: number | null): string | null {
  if (!perPerson || !total || !headCount || headCount < 2) return null;
  const scaled = scaleRange(total, headCount);
  return scaled ? `≈ ${scaled} for ${headCount === 2 ? "both of you" : `all ${headCount}`}` : null;
}

/** The trip's total as a short fact, saying who it is for when known:
 *  "$620–$865 per person", or the older whole-party "$2,000 for 4 people". */
export function totalLabel(total: string | undefined, perPerson: boolean | undefined, headCount: number | null): string {
  if (!total) return "";
  if (perPerson) return `${total} per person`;
  return headCount === null ? total : `${total} for ${headCount} ${headCount === 1 ? "person" : "people"}`;
}
