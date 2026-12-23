/**
 * What a moment or day is, read from its title, for the drawing shown when
 * it has no photo. The first kind with a matching word wins, so the more
 * telling kinds (a celebration, stargazing) come before the general ones
 * (food, walking).
 */
export type MomentKind =
  | "celebration" | "stars" | "sunrise" | "sunset" | "glacier" | "hot-springs"
  | "wildlife" | "wine" | "food" | "boat" | "beach" | "music" | "market"
  | "culture" | "bike" | "camp" | "forest" | "mountain" | "walk" | "explore";

const KINDS: [MomentKind, RegExp][] = [
  ["celebration", /\b(new year'?s?|christmas|festival|fiesta|carnival|celebrat\w*|party|birthday|anniversary)\b/],
  ["stars", /\b(stars?|stargaz\w*|astronom\w*|observator\w*|night sky|milky way|telescope)\b/],
  ["sunrise", /\b(sunrise|dawn)\b/],
  ["sunset", /\b(sunset|dusk|golden hour)\b/],
  ["glacier", /\b(glaciers?|ice ?fields?|icebergs?|snow\w*|ski\w*)\b/],
  ["hot-springs", /\b(hot springs?|thermal|thermas|termas|onsen|spa|soak\w*|baths?)\b/],
  ["wildlife", /\b(wildlife|safari|penguins?|whales?|birds?|birding|flamingos?|condors?|pumas?|sea lions?|seals?|dolphins?|animals?)\b/],
  ["wine", /\b(wines?|winer(y|ies)|vineyards?|pisco|tasting|bodega)\b/],
  ["food", /\b(dinner|lunch|breakfast|brunch|meal|food|seafood|restaurant|cooking|cuisine|feast|picnic|asado|tapas|street food|cafe|coffee)\b/],
  ["boat", /\b(boat|catamaran|cruise|ferry|kayak\w*|sail\w*|raft\w*|canoe\w*|paddl\w*|navigation)\b/],
  ["beach", /\b(beach(es)?|playa|coast|surf\w*|snorkel\w*|swim\w*|island)\b/],
  ["music", /\b(music|concert|tango|dance|dancing|salsa|show|theat(er|re)|opera)\b/],
  ["market", /\b(markets?|mercado|shopping|bazaar|souk|crafts?)\b/],
  ["culture", /\b(museums?|ruins?|temples?|cathedral|church|monaster(y|ies)|palace|castle|citadel|fortress|historic\w*|old town|plaza|archaeolog\w*|inca|gallery)\b/],
  ["bike", /\b(bikes?|biking|cycl\w*)\b/],
  ["camp", /\b(camp\w*|refugio|hut)\b/],
  ["forest", /\b(forests?|jungle|rainforest|woods|cloud forest)\b/],
  ["mountain", /\b(mountains?|volcano(es)?|summit|peaks?|pass|trek\w*|climb\w*|towers|torres|valley|canyon|lagoons?|lakes?|geysers?|salt flats?|dunes?|desert)\b/],
  ["walk", /\b(walk\w*|hik\w*|stroll|wander\w*|tour|trail)\b/],
];

export function momentKind(title: string): MomentKind {
  const t = title.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/’/g, "'");
  for (const [kind, re] of KINDS) if (re.test(t)) return kind;
  return "explore";
}

// What an activity's tags say it is, for a name that says nothing ("Arches
// scenic drive"). The first tag listed here wins.
const TAG_KINDS: [string, MomentKind][] = [
  ["hiking", "walk"], ["wildlife", "wildlife"], ["beach", "beach"], ["food", "food"],
  ["shopping", "market"], ["cultural", "culture"], ["history", "culture"], ["art", "culture"],
  ["music", "music"], ["nightlife", "music"], ["nature", "mountain"], ["walking", "walk"],
];

/** What a stop is, from its name, else its tags. */
export function stopKind(stop: { name: string; tags?: string[] }): MomentKind {
  const named = momentKind(stop.name);
  if (named !== "explore") return named;
  const tags = (stop.tags ?? []).map(t => t.toLowerCase());
  return TAG_KINDS.find(([tag]) => tags.includes(tag))?.[1] ?? "explore";
}

/** The few families a stop's picture is tinted by, so a day's meals, outdoor
 *  stops and sights can be told apart at a glance. */
export type KindFamily = "food" | "outdoors" | "water" | "culture";

export function kindFamily(kind: MomentKind): KindFamily {
  switch (kind) {
    case "food": case "wine":
      return "food";
    case "boat": case "beach": case "hot-springs": case "glacier":
      return "water";
    case "mountain": case "forest": case "walk": case "wildlife": case "camp":
    case "bike": case "sunrise": case "sunset": case "stars":
      return "outdoors";
    default:
      return "culture";
  }
}

/** The place in a moment's title after its last comma ("…dinner, Puerto
 *  Natales"), when there is one. */
export function titlePlace(title: string): string | null {
  const i = title.lastIndexOf(",");
  if (i < 0) return null;
  const place = title.slice(i + 1).trim();
  return place && place.split(/\s+/).length <= 4 ? place : null;
}
