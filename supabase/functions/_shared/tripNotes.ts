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
const BEFORE_LEAVING = /\b(altitude medicine|vaccin\w*|malaria|yellow[ -]fever|clinic|visas?|entry form|do not travel|travel warning)\b/i;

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

// ── Notes from several passes, as one list ──────────────────────────────────

const FILLER = new Set(("the and for with from into your you day days trip before after that this are not can will have has its any all per one " +
  "more than when where which there here them they over take carry").split(" "));
const wordsOf = (note: string) => new Set(
  note.replace(LABEL, "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^\p{L}\p{N}]+/u)
    .filter(w => w.length > 2 && !FILLER.has(w)));
const dayOf = (note: string) => note.match(/^days?\s+(\d+)/i)?.[1];
// General advice about height, which altitudeNote already gives in full. One
// that also names a vaccine or tablets says something more, and stays.
const HEIGHT = /\baltitude (?:sickness|medicine)\b|\bacetazolamide\b|\bdiamox\b|\bacclimati[sz]/i;
const onlyHeight = (n: string) => HEIGHT.test(n) && !/\b(?:vaccin\w*|malaria|fever|visas?|entry form)\b/i.test(n);

/** Whether two notes tell the traveler the same thing. Notes about different
 *  days never do: the same parking limit can matter on both. */
export function sameNote(a: string, b: string): boolean {
  const [dayA, dayB] = [dayOf(a), dayOf(b)];
  if (dayA && dayB && dayA !== dayB) return false;
  if (!dayA && !dayB && onlyHeight(a) && onlyHeight(b)) return true;
  const [wa, wb] = [wordsOf(a), wordsOf(b)];
  const small = Math.min(wa.size, wb.size);
  if (small < 3) return a.trim().toLowerCase() === b.trim().toLowerCase();
  return [...wa].filter(w => wb.has(w)).length / small >= 0.6;
}

/** The trip's notes from every pass, at most `max` in all. `must` always
 *  ships, however many there are: a place left out, a hotel changed for
 *  safety, a part that failed. The planner's notes come before the
 *  overview's, which were written knowing them. */
export function mergeNotes(must: string[], planner: string[], overview: string[], max = 5): string[] {
  const unique = (list: string[], against: string[] = []) => list.reduce<string[]>(
    (kept, n) => [...against, ...kept].some(k => sameNote(k, n)) ? kept : [...kept, n], []);
  // Two places left out can read alike, so only the same words count here.
  const first = [...new Set(must.map(n => n.trim()).filter(Boolean))];
  const rest = unique([...planner, ...overview].map(withoutEmptyParts).filter(Boolean), first);
  const urgent = rest.filter(n => BEFORE_LEAVING.test(n));
  const chosen = new Set([...urgent, ...rest.filter(n => !BEFORE_LEAVING.test(n))].slice(0, Math.max(0, max - first.length)));
  return [...first, ...rest.filter(n => chosen.has(n))];
}
