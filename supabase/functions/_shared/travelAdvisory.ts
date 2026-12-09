// Destinations the app must never pick for a traveler on its own.
//
// When the traveler names no destination, an AI chooses one (research-trip's
// resolver) and suggest-themes sets each theme somewhere. Left alone, those
// picks have included places under a government "do not travel" advisory —
// Kamchatka, Russia was suggested for a New York couple. The prompts are told
// to avoid such places, and this list is the check that does not depend on
// the model remembering: any AI-picked destination in one of these countries
// is refused.
//
// A destination the traveler typed themselves is never refused here; this
// only governs what the app suggests.
//
// Countries under the US State Department's Level 4 "Do Not Travel" advisory
// as of late 2026, erring towards inclusion where reports disagreed. The list
// changes: check https://travel.state.gov/en/international-travel/travel-advisories.html
// when updating, and update the date. Last reviewed: 2026-12-09.
export const DO_NOT_TRAVEL: { country: string; aliases: string[] }[] = [
  { country: "Afghanistan", aliases: ["afghanistan"] },
  { country: "Belarus", aliases: ["belarus"] },
  { country: "Burkina Faso", aliases: ["burkina faso"] },
  { country: "Burma (Myanmar)", aliases: ["burma", "myanmar"] },
  { country: "Central African Republic", aliases: ["central african republic"] },
  { country: "Chad", aliases: ["chad"] },
  { country: "Democratic Republic of the Congo", aliases: ["democratic republic of the congo", "dr congo", "drc", "congo-kinshasa"] },
  { country: "Gaza", aliases: ["gaza", "gaza strip"] },
  { country: "Haiti", aliases: ["haiti"] },
  { country: "Iran", aliases: ["iran"] },
  { country: "Iraq", aliases: ["iraq", "kurdistan region"] },
  { country: "Lebanon", aliases: ["lebanon"] },
  { country: "Libya", aliases: ["libya"] },
  { country: "Mali", aliases: ["mali"] },
  { country: "Niger", aliases: ["niger"] },
  { country: "North Korea", aliases: ["north korea", "dprk"] },
  { country: "Russia", aliases: ["russia", "russian federation"] },
  { country: "Somalia", aliases: ["somalia", "somaliland"] },
  { country: "South Sudan", aliases: ["south sudan"] },
  { country: "Sudan", aliases: ["sudan"] },
  { country: "Syria", aliases: ["syria"] },
  { country: "Uganda", aliases: ["uganda"] },
  { country: "Ukraine", aliases: ["ukraine", "crimea"] },
  { country: "Venezuela", aliases: ["venezuela"] },
  { country: "Yemen", aliases: ["yemen"] },
];

const normalize = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

// Destinations are written "Place, Country (anchor towns)". Only the parts
// after the place name are matched, so a place that merely shares a word with
// a country ("Mali Lošinj, Croatia") is not refused; a bare country name is.
function countryParts(destination: string): string[] {
  const parts = normalize(destination.replace(/\([^)]*\)/g, "")).split(",").map(p => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts.slice(1) : parts;
}

// The advisory country a destination falls in, or null.
export function advisoryCountry(destination: string): string | null {
  for (const part of countryParts(destination)) {
    for (const { country, aliases } of DO_NOT_TRAVEL) {
      if (aliases.some(a => new RegExp(`(^|[^a-z])${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z])`).test(part))) {
        return country;
      }
    }
  }
  return null;
}

// The advisory countries among a list of destinations, de-duplicated.
export function advisoryCountries(destinations: string[]): string[] {
  return [...new Set(destinations.map(advisoryCountry).filter((c): c is string => !!c))];
}

// For prompts that choose a destination.
export const ADVISORY_RULE = `Never choose a destination under a government "do not travel" advisory or in an active conflict zone, nor one where official advice is to reconsider travel because of crime, kidnapping, terrorism or unrest. That rules out, among others: ${DO_NOT_TRAVEL.map(d => d.country).join(", ")}. Within an otherwise safe country, avoid regions with their own do-not-travel warnings.`;
