// The trip's notes, cut down to what the traveler has to act on. The prompts
// ask for that; live trips still came back with a dozen, among them that
// malaria tablets are not needed for Lisbon and which palace is not part of
// the day. A long list hides the note that matters.
//
// Self-contained (no remote imports), so its tests run anywhere.

const HEALTH_OR_ENTRY = /\b(vaccin\w*|immuni[sz]\w*|malaria|yellow[ -]fever|hepatitis|typhoid|rabies|altitude (?:medicine|sickness)|visas?|entry form|e-?visa)\b/i;
const NOT_NEEDED = /(?:\bnot|n['’]t)\s+(?:be\s+)?(?:required|needed|necessary|recommended|advised)\b|\bno (?:special )?(?:visas?|vaccin\w*|malaria tablets?)\b/i;
const ROUTINE = /\broutine (?:vaccin|immuni[sz])/i;
const NORMAL_LEVEL = /\blevel 1\b|\bnormal precautions\b/i;
// A place mentioned only to say the trip does not go there.
const ABSENT = /\b(?:is|are|was|were)\s+not\s+(?:part of|on|in)\s+(?:this|the|your)\s+(?:day|trip|route|plan|itinerary|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|\bdo(?:es)?\s+not\s+suit\s+(?:this|the)\s+(?:day|trip)\b|\bnone of (?:which|these|them)\s+(?:is|are)\s+on\s+(?:this|the|your)\s+(?:route|trip)\b/i;
// "Day 7 dinner is left open: eat at the airport before the flight."
const OBVIOUS_MEAL = /\b(?:breakfast|lunch|dinner) is left open\b.*\b(?:airport|(?:your|the) (?:hotel|flight)|your (?:[\p{Lu}][\p{L}'’-]* )*(?:hotel|stay))\b/u;
// What a traveler has to deal with before leaving outranks what they will
// find out on the day.
const BEFORE_LEAVING = /\b(vaccin\w*|malaria|yellow[ -]fever|clinic|visas?|entry form|do not travel|travel warning)\b/i;

const isEmpty = (part: string) =>
  ABSENT.test(part) || ROUTINE.test(part) || NORMAL_LEVEL.test(part) || (HEALTH_OR_ENTRY.test(part) && NOT_NEEDED.test(part));

const LABEL = /^((?:day \d+[^:.;]{0,60}):\s*)/i;

/** A note or travel line without the parts that ask nothing of the traveler;
 *  "" when nothing is left. Works by sentence and by clause after a
 *  semicolon, so the useful half of a sentence stays. */
export function withoutEmptyParts(text: string): string {
  const whole = text.trim().replace(/^(?:trip-wide|whole trip)\s*:\s*/i, "");
  if (OBVIOUS_MEAL.test(whole)) return "";
  const label = whole.match(LABEL)?.[1] ?? "";
  const body = whole.slice(label.length);
  // After a full stop only where a new sentence plainly starts: "U.S. State"
  // and "a.m. Then" are not ends of sentences.
  const sentences = body.split(/(?<=[^\s.]{3}[.!?]|\)[.!?])\s+(?=\p{Lu})/u);
  const kept = sentences.flatMap(sentence => {
    if (!isEmpty(sentence)) return [sentence];
    const clauses = sentence.split(/;\s+(?![^(]*\))/); // not inside brackets
    const useful = clauses.filter(c => !isEmpty(c));
    if (clauses.length === 1 || useful.length === 0) return [];
    return [useful.join("; ").replace(/[.;,\s]+$/, "") + "."];
  });
  if (kept.length === sentences.length && kept.every((k, i) => k === sentences[i])) return cap(whole);
  const rest = kept.join(" ").trim();
  return rest ? cap(label + rest) : "";
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The overview pass's notes as they ship: empty ones gone, and at most
 *  `max`, keeping what has to be done before leaving and then the pass's own
 *  order. */
export function tidyNotes(notes: string[], max = 5): string[] {
  const clean = notes.map(withoutEmptyParts).filter(Boolean);
  if (clean.length <= max) return clean;
  const first = clean.filter(n => BEFORE_LEAVING.test(n));
  const chosen = new Set([...first, ...clean.filter(n => !BEFORE_LEAVING.test(n))].slice(0, max));
  return clean.filter(n => chosen.has(n));
}
