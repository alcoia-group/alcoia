/* Which paragraphs the smooth-reading carousel asks about (pure, no page access, no model).
 *
 * The carousel asks at most a few questions, one per paragraph, drawn from the paragraphs read since the last card.
 * Taking the first few, or random ones, can ask about the same idea twice and miss another. This chooses instead:
 *   1. spread out: the picks are taken from evenly spaced positions in the stretch (start, middle, end);
 *   2. no repeats: a paragraph whose key words mostly match one already picked is skipped for the next nearest one;
 *   3. prefer the new: a paragraph nothing is known about yet comes before one the learner already has evidence on.
 * Similarity is a plain comparison of the longer words two paragraphs share (no model call, nothing leaves the device).
 * The threshold is a provisional number, not a validated one; it only decides which paragraph is asked, never what a
 * student is told. */

// Words shorter than this are mostly function words and say little about the topic.
const MIN_WORD_LEN = 6;
export const SIMILAR_AT = 0.12; // provisional (checked on one reading: flags about a quarter of same-topic pairs, 1% across topics)

// Common long words that appear in any paragraph and say nothing about its idea.
const GENERIC = new Set(['through', 'because', 'between', 'across', 'however', 'whereas', 'within', 'without', 'another', 'various', 'during', 'thereby', 'therefore', 'although', 'should', 'would', 'could', 'rather', 'indeed', 'number', 'according', 'example', 'following', 'including', 'several', 'toward', 'towards', 'around', 'before', 'after', 'process', 'result', 'results', 'because', 'about']);

const keyWords = (text) => new Set(
  (String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length >= MIN_WORD_LEN && !GENERIC.has(w) && !/^\d+$/.test(w)),
);

/* How much of the smaller paragraph's key words also appear in the other (0 to 1). */
export function overlap(a, b) {
  const A = keyWords(a);
  const B = keyWords(b);
  const smaller = Math.min(A.size, B.size);
  if (smaller === 0) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  return shared / smaller;
}

export const sameIdea = (a, b) => overlap(a, b) >= SIMILAR_AT;

/* Two paragraphs that already have their stored question. The server knows which ideas each one states (`question.ideas`), which
 * beats counting shared words: 'repeat' (drop it), 'related' (another side of one idea: only when the run would be short)
 * or 'different'. Without the server's answer for both, the words decide. */
export function compare(a, b) {
  const A = a.question?.ideas;
  const B = b.question?.ideas;
  if (!Array.isArray(A) || !Array.isArray(B) || !A.length || !B.length) return sameIdea(a.text, b.text) ? 'repeat' : 'different';
  if (!A.some((x) => B.includes(x))) return 'different';
  return sameIdea(a.text, b.text) ? 'repeat' : 'related';
}

/* candidates: [{ text, hasEvidence? }] in reading order. Returns all of them, best picks first: up to `cap` spread-out,
 * not-repeating picks, then the rest in reading order (the caller walks the list until it has enough questions, so a
 * paragraph with no stored question just falls through to the next). The caller still skips repeats among what it keeps. */
export function orderCandidates(candidates, cap = 3) {
  const n = candidates.length;
  if (n <= 1) return candidates.slice();
  const picks = [];
  const used = new Set();
  const targets = Array.from({ length: Math.min(cap, n) }, (_, i) => Math.floor(((i + 0.5) * n) / Math.min(cap, n)));
  const search = (t, onlyNew) => {
    for (let d = 0; d < n; d += 1) {
      for (const j of d === 0 ? [t] : [t - d, t + d]) {
        if (j < 0 || j >= n || used.has(j)) continue;
        const c = candidates[j];
        if (onlyNew && c.hasEvidence) continue;
        if (picks.some((p) => sameIdea(p.text, c.text))) continue;
        return j;
      }
    }
    return -1;
  };
  for (const t of targets) {
    let j = search(t, true);
    if (j < 0) j = search(t, false);
    if (j < 0) continue;
    used.add(j);
    picks.push(candidates[j]);
  }
  const rest = candidates.filter((_, j) => !used.has(j));
  return [...picks, ...rest];
}
