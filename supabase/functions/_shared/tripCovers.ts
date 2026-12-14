// The photo on each trip option's card, found before its itinerary is
// written: from the option's name, tagline and place alone, the one sight
// that best pictures it is searched on Google Places.

export const MAX_OPTIONS = 6;

export type CoverOption = { id: string; name: string; tagline?: string; place: string };

export function buildCoverPrompt(options: CoverOption[]): string {
  const lines = options.map((o, i) => JSON.stringify({
    option: i + 1,
    name: o.name,
    ...(o.tagline ? { tagline: o.tagline } : {}),
    place: o.place,
  })).join("\n");
  return `A traveler is choosing between these trip options, before any is planned:
${lines}

For each option, name the one real, well-known sight a photo of which best shows what that option is about: its landscape or signature experience, in its place. Options in the same place should get different sights that show how they differ.

Return a JSON object:
{ "covers": [ { "option": number, "sight": string | null } ] }

"sight": the sight's name as a map would know it, then its town or region and country, e.g. "Balandra Beach, La Paz, Mexico". Never a tour company, hotel, restaurant, shop, airport or station. null if you cannot name one with confidence.`;
}

/** The sight to search for each option, by id; options without one are left out. */
export function shapeCovers(answer: unknown, options: CoverOption[]): Map<string, string> {
  const out = new Map<string, string>();
  const covers = (answer && typeof answer === "object" ? (answer as Record<string, unknown>).covers : null);
  if (!Array.isArray(covers)) return out;
  for (const c of covers) {
    if (!c || typeof c !== "object") continue;
    const { option, sight } = c as Record<string, unknown>;
    const o = typeof option === "number" ? options[option - 1] : undefined;
    if (!o || typeof sight !== "string" || !sight.trim() || out.has(o.id)) continue;
    out.set(o.id, sight.trim().slice(0, 200));
  }
  return out;
}
