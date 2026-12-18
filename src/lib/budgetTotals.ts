// A trip's budget is priced per person (see budget.perPerson). These say so
// and work out what it comes to for the whole party.
//
// Older trips priced the whole party, and their totals are the model's own
// words, sometimes in two currencies and two parts: "C$4,150–$6,050 plus
// $2,000–$2,800 flights". A friend reading the plan wants one number: their
// share, in one currency. So a total is read into a low and high in US
// dollars (converting the few currencies trips came back in, roughly) and
// said per person.

// Rough US-dollar values, for reading totals an older trip wrote in local
// money. The figure shown is marked "≈"; new trips are priced in US dollars.
const TO_USD: Record<string, number> = {
  USD: 1, CAD: 0.72, AUD: 0.65, NZD: 0.59, EUR: 1.08, GBP: 1.27, MXN: 0.055,
};

// A currency in front of an amount. A bare "$" is US dollars.
const PREFIX: [RegExp, string][] = [
  [/^(?:US\$|USD\s?\$?)$/i, "USD"],
  [/^(?:C\$|CA\$|CAD\s?\$?)$/i, "CAD"],
  [/^(?:A\$|AU\$|AUD\s?\$?)$/i, "AUD"],
  [/^(?:NZ\$|NZD\s?\$?)$/i, "NZD"],
  [/^(?:MX\$|MXN\s?\$?)$/i, "MXN"],
  [/^(?:€|EUR\s?)$/i, "EUR"],
  [/^(?:£|GBP\s?)$/i, "GBP"],
  [/^\$$/, "USD"],
];

const AMOUNT = /(US\$|USD\s?\$?|CA\$|C\$|CAD\s?\$?|AU\$|A\$|AUD\s?\$?|NZ\$|NZD\s?\$?|MX\$|MXN\s?\$?|€|EUR\s?|£|GBP\s?|\$)\s?(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/gi;

// Money this can't read. A total that mentions it is left as written rather
// than added up without it.
const UNREAD = /[¥₹₩฿₫₱₺₪]|\b(?:JPY|INR|KRW|THB|VND|PHP|TRY|ILS|CHF|SEK|NOK|DKK|BRL|ZAR|R\$)\b/i;

// What joins the two ends of one range.
const RANGE_JOIN = /^\s*(?:–|-|—|to)\s*$/i;

export type Money = {
  low: number;
  high: number;
  /** "$2,500+": no top end. */
  open: boolean;
  /** Some of it was another currency, so the dollars are approximate. */
  converted: boolean;
};

const currencyOf = (prefix: string): string | null =>
  PREFIX.find(([re]) => re.test(prefix.trim()))?.[1] ?? null;

/** A budget total read as US dollars: one price or range, or several parts
 *  ("… plus … flights") added up. Null when there is no amount to read, or
 *  money in a currency this can't convert. */
export function readTotal(text: string | undefined): Money | null {
  if (!text || UNREAD.test(text)) return null;
  const matches = [...text.matchAll(AMOUNT)];
  if (matches.length === 0) return null;

  let low = 0, high = 0, converted = false;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const currency = currencyOf(m[1]);
    if (!currency) return null;
    const value = (n: RegExpMatchArray) => parseFloat(n[2].replace(/,/g, "")) * (n[3] ? 1000 : 1);
    const lo = value(m);
    let hi = lo;
    const next = matches[i + 1];
    if (next && RANGE_JOIN.test(text.slice(m.index! + m[0].length, next.index))) {
      // "C$4,150–$6,050": the far end is in the near end's currency.
      const nextCurrency = currencyOf(next[1]);
      if (nextCurrency !== currency && nextCurrency !== "USD") return null;
      hi = value(next);
      i++;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || hi < lo) return null;
    if (currency !== "USD") converted = true;
    low += lo * TO_USD[currency];
    high += hi * TO_USD[currency];
  }
  return { low, high, open: /\+\s*$/.test(text.trim()), converted };
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

// Worked-out figures are rounded to $10, so they don't look more exact
// than the estimate they come from.
const rough = (n: number) => usd(Math.round(n / 10) * 10);

function format(m: Money, by: number, worked: boolean): string {
  const say = worked || m.converted ? rough : usd;
  const lo = say(m.low * by), hi = say(m.high * by);
  const range = lo === hi ? lo : `${lo}–${hi}`;
  return `${worked || m.converted ? "≈ " : ""}${range}${m.open ? "+" : ""}`;
}

/** A budget line in US dollars: as written when it already is, else
 *  converted and marked "≈". */
export function inDollars(range: string): string {
  const m = readTotal(range);
  return m?.converted ? format(m, 1, false) : range;
}

/** A price or range multiplied for `people`: "$620–$865" × 4 is
 *  "$2,480–$3,460". Keeps a trailing "+". Null when no amount can be read. */
export function scaleRange(range: string, people: number): string | null {
  const m = readTotal(range);
  if (!m) return null;
  const lo = usd(m.low * people), hi = usd(m.high * people);
  return `${lo === hi ? lo : `${lo}–${hi}`}${m.open ? "+" : ""}`;
}

export type BudgetTotals = {
  /** What one traveler pays: "$620–$865", "≈ $1,260–$1,800". */
  each: string | null;
  /** What everyone together pays, saying who: "≈ $2,480–$3,460 for all 4". */
  party: string | null;
};

const everyone = (headCount: number) => (headCount === 2 ? "both of you" : `all ${headCount}`);

/**
 * The total as each traveler's share and the party's, in US dollars.
 * A per-person total is the share; an older whole-party total is split
 * evenly. A total that can't be read gives the share only when it was
 * already per person, as written.
 */
export function budgetTotals(total: string | undefined, perPerson: boolean | undefined, headCount: number | null): BudgetTotals {
  if (!total) return { each: null, party: null };
  const m = readTotal(total);
  const group = headCount !== null && headCount > 1 ? headCount : null;
  if (perPerson) {
    return {
      each: m ? format(m, 1, false) : total,
      party: m && group ? `${format(m, group, true)} for ${everyone(group)}` : null,
    };
  }
  if (!m) return { each: null, party: null };
  if (headCount === 1) return { each: format(m, 1, false), party: null };
  if (!group) return { each: null, party: null };
  return {
    each: format(m, 1 / group, true),
    party: `${format(m, 1, false)} for ${everyone(group)}`,
  };
}

/** The total for everyone going: "≈ $2,480–$3,460 for all 4". Null for one
 *  person or an unknown party. */
export function partyTotal(total: string | undefined, perPerson: boolean | undefined, headCount: number | null): string | null {
  return budgetTotals(total, perPerson, headCount).party;
}

/** The trip's total as a short fact, as each traveler's share where it can
 *  be worked out: "$620–$865 per person", "≈ $1,260–$1,800 per person".
 *  Otherwise the total as one figure, or as written. */
export function totalLabel(total: string | undefined, perPerson: boolean | undefined, headCount: number | null): string {
  if (!total) return "";
  const { each } = budgetTotals(total, perPerson, headCount);
  if (each) return `${each} per person`;
  const m = readTotal(total);
  if (m?.converted) return format(m, 1, false);
  return headCount === null ? total : `${total} for ${headCount} ${headCount === 1 ? "person" : "people"}`;
}
