/* keyword-highlight.js: the memory cues of an explanation
 *
 * One to three short phrases that would bring the idea back if they were all the reader remembered ("depends on where
 * you start"), marked inside the explanation text. The model that writes the explanation picks them, in the same call
 * (alcoiaServer src/ai/cues.js); they arrive beside the clean text. Nothing is guessed here: word counting picks long
 * or repeated words ("percentage"), which name the topic and carry none of the meaning, so with no cues nothing is
 * marked.
 *
 * Never in the question, the options or the quoted sentence, and never after a right answer (no explanation is shown).
 * Marks wrap text in the ALREADY-ESCAPED string; the only tag this file introduces is its own <span class="sra-term">.
 */

/* fetchSummary hands out plain strings to many callers, so the cues of each explanation are kept beside it here, by its
 * text. This tab only, capped. */
const MAX_KEPT = 200;
const kept = new Map(); // explanation text -> { cues, passageCues }
const phrases = (list) => (Array.isArray(list) ? list.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim()).slice(0, 3) : []);

export function rememberCues(text, { cues, passageCues } = {}) {
  if (typeof text !== 'string' || !text) return;
  kept.set(text, { cues: phrases(cues), passageCues: phrases(passageCues) });
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
}
export const cuesOf = (text) => kept.get(text) ?? { cues: [], passageCues: [] };

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SPACED = /^[^\u3040-\u30ff\u3400-\u9fff\u0e00-\u0e7f]*$/; // scripts without spaces have no word edges to respect

/* `escapedHtml` and `terms` must both be HTML-escaped. Each term is marked once, as whole words. */
export function wrapTerms(escapedHtml, terms) {
  const list = terms.filter(Boolean).sort((a, b) => b.length - a.length);
  if (!list.length) return escapedHtml;
  const one = (t) => { const p = escapeRegExp(t); return SPACED.test(t) ? `(?<![\\p{L}\\p{N}])${p}(?![\\p{L}\\p{N}])` : p; };
  const done = new Set();
  return escapedHtml.replace(new RegExp(list.map(one).join('|'), 'giu'), (hit) => {
    const key = hit.toLowerCase();
    if (done.has(key)) return hit;
    done.add(key);
    return `<span class="sra-term">${hit}</span>`;
  });
}

/* Escape, then mark the cues: the ones given (a question carries its own), else the ones kept for this text. */
export function renderHighlightedExplanation(text, esc, cues = null) {
  return wrapTerms(esc(text), phrases(cues ?? cuesOf(text).cues).map((c) => esc(c)));
}
