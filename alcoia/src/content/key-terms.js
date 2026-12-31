/* key-terms.js — mark the passage's key words while an explanation is shown
 *
 * When an explain or repair card opens for a paragraph, one to three short phrases of that paragraph are marked on the
 * page itself: the ones that would bring the idea back if they were all the reader remembered. They stay until the reader
 * removes them (hover shows a small x, a click removes that one mark) or reloads the page. Settings > "Mark key words when
 * explaining" turns this off (sra_auto_key_terms, on by default; follows the account as auto_key_terms).
 *
 * The phrases are picked by the model that writes the explanation, in the same call (keyword-highlight.js); the server
 * checks that each one is in the paragraph. With none, nothing is marked: counting words only ever found the topic.
 *
 * Only text nodes are touched: each mark wraps the first whole-word match in a <mark>, never inside a link,
 * button, form field, code, or anything editable, so clicking a mark never follows a link. Nothing here is
 * stored or sent anywhere.
 */

const MIN_LEN = 4;
const MAX_LEN = 40;
export const STOP = new Set([
  'this', 'that', 'these', 'those', 'with', 'from', 'have', 'has', 'had', 'will', 'would', 'could', 'should',
  'about', 'into', 'onto', 'over', 'under', 'after', 'before', 'while', 'because', 'since', 'than', 'then',
  'were', 'been', 'being', 'they', 'them', 'their', 'there', 'where', 'when', 'what', 'which', 'whom', 'whose',
  'your', 'yours', 'also', 'only', 'just', 'more', 'most', 'some', 'such', 'each', 'every', 'both', 'either',
  'neither', 'itself', 'here', 'like', 'very', 'much', 'many', 'other', 'another', 'does', 'doing', 'done',
  'make', 'makes', 'made', 'means', 'mean', 'example', 'think', 'thing', 'things', 'something', 'paragraph',
  'passage', 'text', 'reading', 'idea', 'ideas', 'same', 'different', 'still', 'even', 'well', 'into', 'upon',
  'dans', 'pour', 'avec', 'sans', 'mais', 'donc', 'elle', 'elles', 'nous', 'vous', 'leur', 'leurs', 'cette',
  'comme', 'plus', 'tout', 'tous', 'sont', 'être', 'avoir', 'para', 'como', 'pero', 'esta', 'este', 'sobre',
]);
const CLASS = 'alcoia-key-term';
const SKIP = 'a, button, input, textarea, select, code, pre, script, style, [contenteditable=""], [contenteditable="true"], mark';

const words = (text) => String(text || '').toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) || [];
const ok = (w) => w.length >= MIN_LEN && w.length <= MAX_LEN && !STOP.has(w) && !/^\d+$/.test(w);

// Languages written without spaces have no word edges to respect.
const edge = (term, rule) => (/[\u3040-\u30ff\u3400-\u9fff\u0e00-\u0e7f]/.test(term) ? '' : rule);
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function ensureStyle(doc) {
  if (doc.getElementById('alcoia-key-term-style')) return;
  const style = doc.createElement('style');
  style.id = 'alcoia-key-term-style';
  style.textContent = `
mark.${CLASS}{background:rgba(169,211,193,.55);color:inherit;border-radius:2px;padding:0 1px;cursor:pointer;position:relative;box-decoration-break:clone;-webkit-box-decoration-break:clone}
mark.${CLASS}:hover,mark.${CLASS}:focus-visible{background:rgba(169,211,193,.3);outline:1px dashed #1F5A47;outline-offset:1px}
mark.${CLASS}:hover::after,mark.${CLASS}:focus-visible::after{content:"\\00d7";position:absolute;top:-.7em;right:-.6em;font:600 11px/14px system-ui,sans-serif;width:14px;height:14px;text-align:center;border-radius:50%;background:#14342A;color:#fff}
mark.${CLASS}-sentence{background:rgba(220,207,240,.6)}
mark.${CLASS}-sentence:hover{background:rgba(220,207,240,.35)}
@media (prefers-reduced-motion:no-preference){mark.${CLASS}{transition:background .15s}}`;
  (doc.head || doc.documentElement).appendChild(style);
}

function unwrap(mark) {
  const parent = mark.parentNode;
  if (!parent) return;
  while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
  parent.removeChild(mark);
  parent.normalize?.();
}

// Marks the first match of `re` (flags must include g) in the text of `el`, across inline elements if needed: one <mark>
// per text piece, removed together. A match touching a link, field, code or an existing mark is passed over, unless
// `partial`, which leaves only those pieces unmarked. Returns true when something was marked.
function markMatch(el, re, { className, title, label, partial = false }) {
  const doc = el.ownerDocument;
  const nodes = [];
  const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  let full = '';
  let node;
  while ((node = walker.nextNode())) { nodes.push({ node, start: full.length }); full += node.nodeValue; }
  for (const m of full.matchAll(re)) {
    const from = m.index;
    const to = from + m[0].length;
    const touched = nodes.filter(({ node: n, start }) => start + n.nodeValue.length > from && start < to);
    const usable = touched.filter(({ node: n }) => !n.parentElement?.closest(SKIP));
    if (!usable.length || (!partial && usable.length < touched.length)) continue;
    const group = [];
    for (const { node: n, start } of usable) {
      let piece = n;
      const a = Math.max(0, from - start);
      const b = Math.min(n.nodeValue.length, to - start);
      if (a > 0) piece = piece.splitText(a);
      if (b - a < piece.nodeValue.length) piece.splitText(b - a);
      if (!piece.nodeValue.trim()) continue;
      const mark = doc.createElement('mark');
      mark.className = className;
      mark.title = title;
      piece.parentNode.insertBefore(mark, piece);
      mark.appendChild(piece);
      group.push(mark);
    }
    if (!group.length) continue;
    group[0].tabIndex = 0;
    group[0].setAttribute('aria-label', label(m[0]));
    const removeAll = (e) => { e.preventDefault(); e.stopPropagation(); for (const g of group) unwrap(g); };
    for (const g of group) {
      g.addEventListener('click', removeAll);
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Delete') removeAll(e); });
    }
    return true;
  }
  return false;
}

// Marks the first occurrence of each phrase inside `el`, as whole words. Returns how many were marked.
export function markKeyTerms(el, terms, { title = 'Key phrase. Click to remove this mark.' } = {}) {
  if (!el || !Array.isArray(terms) || !terms.length || !el.ownerDocument?.createTreeWalker) return 0;
  ensureStyle(el.ownerDocument);
  let marked = 0;
  for (const term of terms) {
    const re = new RegExp(`${edge(term, '(?<![\\p{L}\\p{N}])')}${term.trim().split(/\s+/).map(escapeRe).join('\\s+')}${edge(term, '(?![\\p{L}\\p{N}])')}`, 'giu');
    if (markMatch(el, re, { className: CLASS, title, label: (t) => `${t}, key phrase. Press Enter to remove the mark.` })) marked += 1;
  }
  return marked;
}

export function clearKeyTerms(root) {
  for (const m of [...(root?.querySelectorAll?.(`mark.${CLASS}`) || [])]) unwrap(m);
}

// ── The central sentence ─────────────────────────────────────────────────────
// Sometimes one sentence carries a paragraph: the others restate it, give an example of it or lead up to it. Then
// the explanation is asked to explain THAT sentence (the rest of the paragraph only as support), the sentence is
// marked on the page, and the card does not mark words of its own. Chosen without a model: the sentence that shares
// the most content words with the rest of the paragraph, relative to its own length, and only when it clearly
// stands out (at least 1.3 times the next one). Short paragraphs (under 3 sentences or 60 words) never qualify, so
// most explanations stay about the whole paragraph.
const MIN_SENTENCES = 3;
const MIN_PARA_WORDS = 60;
const MIN_SENTENCE_WORDS = 8;
const MAX_SENTENCE_CHARS = 400;
const LEAD = 1.3;

// A decimal point (0.5) is not the end of a sentence.
export function splitSentences(text) {
  const out = [];
  const re = /(?:[^.!?。！？]|(?<=\d)\.(?=\d))+(?:[.!?。！？]+["'”’)\]]*|$)/gu;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const s = m[0].trim();
    if (s) out.push(s);
    if (m[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

export function centralSentence(paragraphText) {
  const sentences = splitSentences(paragraphText);
  if (sentences.length < MIN_SENTENCES || words(paragraphText).length < MIN_PARA_WORDS) return null;
  const sets = sentences.map((s) => new Set(words(s).filter(ok)));
  const scored = sentences.map((s, i) => {
    const n = words(s).length;
    if (n < MIN_SENTENCE_WORDS || s.length > MAX_SENTENCE_CHARS || !sets[i].size) return { s, score: 0 };
    let shared = 0;
    for (const w of sets[i]) if (sets.some((other, j) => j !== i && other.has(w))) shared += 1;
    return { s, score: shared / Math.sqrt(n) };
  }).sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.score <= 0) return null;
  if (next && next.score > 0 && best.score < LEAD * next.score) return null;
  return best.s;
}

// Marks `sentence` inside `el`. Pieces inside links and the like are left unmarked. Returns true when something was marked.
export function markSentence(el, sentence, { title = 'The sentence this explanation is about. Click to remove this mark.' } = {}) {
  if (!el || !sentence || !el.ownerDocument?.createTreeWalker) return false;
  ensureStyle(el.ownerDocument);
  // Whitespace may differ between the page and the text that was read: match with flexible spaces.
  const re = new RegExp(sentence.trim().split(/\s+/).map(escapeRe).join('\\s+'), 'gu');
  return markMatch(el, re, { className: `${CLASS} ${CLASS}-sentence`, title, partial: true, label: () => 'Sentence this explanation is about. Press Enter to remove the mark.' });
}
