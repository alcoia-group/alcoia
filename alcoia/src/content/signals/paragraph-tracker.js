/* paragraph-tracker.js — which paragraph is being read, from the viewport alone
 *
 * Why this exists: enterParagraph/leaveParagraph used to be called only from
 * inside onGaze(), so with the camera off — the default — they never fired.
 * No paragraph timing meant no WPM baseline, no speed_mismatch signal and no
 * reading-time expectation. Scroll backtrack was the only signal
 * that worked. This replaces the gaze point with the viewport, which is
 * always available and costs no permission.
 *
 * The active paragraph is the one crossing the reading line: a horizontal band
 * some way down the viewport, roughly where people hold their focus. That is a
 * heuristic, not a measurement, and it is deliberately the only one here — the
 * detectors downstream are what turn it into signals.
 *
 * Optional injected block source (item 30b): a caller may pass opts.blockSource,
 * a function returning `[{ el, words, media }, ...]` in reading order, and scan()
 * uses those blocks instead of querying the DOM. This exists so a non-DOM reading
 * surface (a PDF viewer's own .textLayer-derived paragraph model, wired up in a
 * later item) can drive this same tracker without it knowing anything about PDFs
 * — no PDF-specific code is imported here, and nothing about that wiring lives in
 * this file. When blockSource is omitted, behaviour is byte-for-byte identical to
 * scanning the DOM: same selector, same word-count/media filtering, same index
 * assignment order. `el` for an injected block must implement getBoundingClientRect()
 * (elementAtReadingLine() calls it identically for both paths) and, if the caller
 * wants intervention-policy.js's never-twice-on-the-same-paragraph dedup to work
 * correctly for injected blocks, should also expose .innerText or .textContent
 * returning the block's real text — paragraphKey() in intervention-policy.js reads
 * `el.innerText || el.textContent`, independently of this tracker's own `index`,
 * and that file is unchanged by this item. `words`/`media` are supplied directly
 * by the caller rather than computed here, since word-counting injected text
 * through the DOM-oriented segmentation path would not make sense for every
 * future source. Document-order `index` is still assigned here, sequentially, in
 * whatever order blockSource() returns — scroll-regression.js only needs correctly
 * ordered integers, not DOM identity, so this is sufficient for it regardless of
 * source; supplying blocks in true reading order is the caller's responsibility.
 */

import { countWords, detectLanguage, readingAxis } from './segmentation.js';

const TEXT_SELECTOR = 'p, li, blockquote';

/* Figures, tables, code blocks and bare images used to be invisible to this
 * tracker — not in BLOCK_SELECTOR, so never a candidate for the reading line.
 * A reader who stopped to study one didn't get their own dwell bucket; the
 * time landed on whichever text paragraph was nearest, inflating that
 * paragraph's elapsed reading time and making a reader studying a chart
 * register as "slow on easy text". Tracking them as candidates — with no
 * word-count floor, since most have little or no text — fixes the boundary;
 * `media: true` on the entry is what tells the caller not to run pace maths
 * against something that was never prose. `img`/`svg`/`canvas` already
 * wrapped in a tracked `figure` are excluded so a captioned image isn't
 * counted twice. */
const MEDIA_SELECTOR =
  'figure, table, pre, img:not(figure img), svg:not(figure svg), canvas:not(figure canvas)';
const BLOCK_SELECTOR = `${TEXT_SELECTOR}, ${MEDIA_SELECTOR}`;

function isMediaEl(el) {
  const tag = (el.tagName || el.nodeName || '').toLowerCase();
  return tag === 'figure' || tag === 'table' || tag === 'pre'
    || tag === 'img' || tag === 'svg' || tag === 'canvas';
}

/* Fraction of viewport height treated as the reading line. Slightly above
 * centre: readers sit ahead of the middle rather than on it. */
const READING_LINE = 0.4;

export function createParagraphTracker(opts = {}) {
  const minWords     = opts.minWords ?? 20;
  const now          = opts.now || (() => Date.now());
  const doc          = opts.document || (typeof document !== 'undefined' ? document : null);
  const viewportH    = opts.viewportHeight || (() => window.innerHeight);
  const viewportW    = opts.viewportWidth || (() => window.innerWidth);
  // A number, or a function returning one so the line can follow what is learned about this reader (reading-line.js).
  const readingLineOpt = opts.readingLine ?? READING_LINE;
  const getReadingLine = typeof readingLineOpt === 'function' ? readingLineOpt : () => readingLineOpt;
  // True when the page cannot scroll any further down. A function so a scrolling box other than the window can say so.
  const atEndOpt = opts.atEnd || null;
  /* Read live: an SPA can change the page language without a reload, and a
     captured copy would keep counting words with the wrong segmenter. */
  const getLang      = opts.lang || (() => detectLanguage(doc));
  const getAxis      = opts.axis || (() => readingAxis(doc));
  const blockSource  = opts.blockSource || null;

  let paragraphs = [];       // [{ el, index, words }]
  let indexOf    = new WeakMap();
  let active     = null;     // { el, index, enteredAt, words }
  let pending    = null;
  let lastScan   = 0;

  /* Was `t.split(/\s+/).length`, which returns 1 for an entire Chinese or
     Japanese paragraph — so every one of them fell under `minWords` and no
     paragraph on those pages was ever tracked. */
  function wordCount(el) {
    const t = (el.innerText || el.textContent || '').trim();
    return t ? countWords(t, getLang()) : 0;
  }

  /* Both paths funnel through here so index assignment and the found/lastScan
   * write happen in exactly one place, in whatever order `blocks` arrives in. */
  function buildIndex(blocks) {
    const found = [];
    let i = 0;
    for (const b of blocks) {
      const entry = { el: b.el, index: i++, words: b.words, media: b.media };
      found.push(entry);
      indexOf.set(b.el, entry.index);
    }
    paragraphs = found;
    lastScan = now();
  }

  /* Document order defines the index, which is what regression detection
   * compares against. Rescanned lazily — pages mutate. */
  function scan() {
    // A source may answer null to mean "nothing of mine on this page, scan
    // the DOM" (the web reader's PDF source does, for Word and PowerPoint).
    const injected = blockSource ? blockSource() : null;
    if (injected) {
      const blocks = [];
      for (const block of injected) {
        if (!block || !block.el) continue;
        const media = !!block.media;
        const words = media ? 0 : (block.words || 0);
        if (!media && words < minWords) continue;
        blocks.push({ el: block.el, words, media });
      }
      buildIndex(blocks);
      return;
    }
    if (!doc) return;
    const blocks = [];
    for (const el of doc.querySelectorAll(BLOCK_SELECTOR)) {
      const media = isMediaEl(el);
      const words = media ? 0 : wordCount(el);
      if (!media && words < minWords) continue;
      blocks.push({ el, words, media });
    }
    buildIndex(blocks);
  }

  /* `overrideY` is a measured reading position — currently the cursor, when the
   * reader is using it as a pointer. It beats the viewport heuristic outright
   * because it is an observation rather than an assumption. */
  /* Vertical Japanese and Chinese (writing-mode: vertical-rl) scroll sideways
     and read down columns, so the reading line is a vertical band and the
     relevant extent of a paragraph is its horizontal one. Everything else
     about the heuristic is unchanged; only the axis moves. */
  function pageIsAtEnd() {
    try {
      const a = atEndOpt ? atEndOpt() : undefined;
      if (a !== undefined) return !!a;
      const el = doc && (doc.scrollingElement || doc.documentElement);
      if (!el) return false;
      return el.scrollHeight > el.clientHeight + 8 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    } catch (e) { return false; }
  }

  function elementAtReadingLine(overrideY) {
    if (!paragraphs.length) return null;
    const axis = getAxis();
    const span = axis.vertical ? viewportW() : viewportH();
    const rl = Math.min(0.9, Math.max(0.1, Number(getReadingLine()) || READING_LINE));
    const frac = axis.vertical && axis.rtl ? 1 - rl : rl;
    let line = Number.isFinite(overrideY) && !axis.vertical ? overrideY : span * frac;

    // At the very end of the page the last paragraph can never be scrolled up to the line, so a reader finishing it was
    // judged on the one before. When the page cannot scroll further and the last paragraph starts below the line, the
    // line moves to its first lines.
    if (!axis.vertical && !Number.isFinite(overrideY) && pageIsAtEnd()) {
      try {
        const lr = paragraphs[paragraphs.length - 1].el.getBoundingClientRect();
        if (lr.height > 0 && lr.top > line && lr.top < span) line = Math.min(span - 1, lr.top + 4);
      } catch (e) { /* keep the line where it was */ }
    }

    let best = null;
    let bestDist = Infinity;

    for (const p of paragraphs) {
      let r;
      try { r = p.el.getBoundingClientRect(); } catch (e) { continue; }
      const near = axis.vertical ? r.left : r.top;
      const far  = axis.vertical ? r.right : r.bottom;
      if ((axis.vertical ? r.width : r.height) === 0) continue;
      // Straddling the line wins outright.
      if (near <= line && far >= line) return p;
      const dist = near > line ? near - line : line - far;
      if (dist < bestDist) { bestDist = dist; best = p; }
    }
    // Only fall back to the nearest paragraph if it is close to the line;
    // otherwise the reader is between blocks and we should say nothing.
    return bestDist < span * 0.35 ? best : null;
  }

  /* Call on scroll and on a slow interval. Returns a transition or null. */
  function update(overrideY) {
    if (!paragraphs.length || now() - lastScan > 10000) scan();

    const next = elementAtReadingLine(overrideY);
    const nextEl = next ? next.el : null;
    const activeEl = active ? active.el : null;
    if (nextEl === activeEl) return null;

    const t = now();
    const left = active
      ? { el: active.el, index: active.index, words: active.words, media: active.media, dwellMs: t - active.enteredAt }
      : null;

    active = next ? { el: next.el, index: next.index, words: next.words, media: next.media, enteredAt: t } : null;

    const transition = {
      type: 'paragraph_change',
      left,
      entered: active ? { el: active.el, index: active.index, words: active.words, media: active.media } : null,
      at: t,
    };
    pending = transition;
    return transition;
  }

  function signal() { const s = pending; pending = null; return s; }

  /* Move the active paragraph's start forward by time the reader was away, so
   * its dwell counts only time at the page. */
  function shiftTime(ms) {
    if (active && Number.isFinite(ms) && ms > 0) active.enteredAt += ms;
  }

  /* Discard in-flight tracking state without producing a transition — a
   * genuine SPA route change swaps the DOM out from under `paragraphs`, and
   * without this the next `update()` would report the OLD document's active
   * paragraph as "left", carrying its full stale dwell time into a
   * transition that syncParagraph() attributes to the NEW document's
   * coverage-gate key (documentKey() is read live, at record time). Callers
   * still need `rescan()` afterward to populate `paragraphs` from the new
   * DOM; this only clears state that would otherwise misattribute. */
  function reset() {
    paragraphs = [];
    indexOf = new WeakMap();
    active = null;
    pending = null;
    lastScan = 0;
  }

  return {
    update,
    signal, shiftTime,
    rescan: scan,
    // Every tracked block in reading order.
    list: () => paragraphs.slice(),
    reset,
    getActive: () => (active ? { ...active } : null),
    getIndex: (el) => (el && indexOf.has(el) ? indexOf.get(el) : null),
    // Default keeps counting every tracked candidate, media included — the
    // reading-line heuristic needs that to find a figure at all. Coverage
    // maths (coverage-gate.js) wants only the paragraphs that were ever
    // prose, since a media landmark can never itself be "read".
    count: (opts = {}) => (opts.excludeMedia ? paragraphs.filter((p) => !p.media).length : paragraphs.length),
  };
}
