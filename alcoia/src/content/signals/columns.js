/* columns.js: pages with their text in two or three columns.
 *
 * Columns side by side cross the reading line together, so a height on the screen does not say which paragraph is being
 * read. What does is the order people read in: down a column to its foot, back up, down the next one. So going back up
 * after the foot of a column is taken as the next column, not as a second reading of the first.
 *
 * What is given up, on purpose (owner): someone who goes back up to re-read the FIRST column looks exactly the same and is
 * followed down the second. They can still say so ("I'm stuck", or selecting words), and selecting words in a column, or
 * following the text with the pointer, always settles which one it is.
 *
 * Pure: boxes and numbers in, no page access.
 */

const MIN_COLUMN_PX = 120; // text this short beside other text is a caption or a label, not a column
const MIN_WIDTH_RATIO = 0.55; // a margin note is much narrower than the text beside it
const SLACK = 4;

const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const extent = (list) => ({
  left: Math.min(...list.map((b) => b.left)), right: Math.max(...list.map((b) => b.right)),
  top: Math.min(...list.map((b) => b.top)), bottom: Math.max(...list.map((b) => b.bottom)),
});
const tall = (list) => sum(list, (b) => b.bottom - b.top) >= MIN_COLUMN_PX;
const beside = (l, r) => l.some((a) => r.some((b) => a.top < b.bottom && b.top < a.bottom));

/* Where to cut a set of boxes into columns, left to right: [boxes of the first, boxes of the second, ...]. One set back
 * means there is nothing to cut. Boxes across a cut (a title, a wide figure) belong to neither side. */
function split(boxes, depth = 0) {
  let best = null;
  if (depth < 2) {
    for (const x of new Set(boxes.map((b) => Math.round(b.right) + 1))) {
      const l = boxes.filter((b) => b.right <= x + SLACK);
      const r = boxes.filter((b) => b.left >= x - SLACK);
      if (!l.length || !r.length || !tall(l) || !tall(r) || !beside(l, r)) continue;
      const across = sum(boxes.filter((b) => b.right > x + SLACK && b.left < x - SLACK), (b) => b.bottom - b.top);
      if (!best || across < best.across) best = { across, l, r };
    }
  }
  return best ? [...split(best.l, depth + 1), ...split(best.r, depth + 1)] : [boxes];
}

/* boxes: [{ left, right, top, bottom, ... }] of ONE page, in any order.
 * Returns the stretches of the page that are in columns: [[column, column, ...], ...], each column its own boxes. What is
 * not in any of them runs across the page or stands alone. A wide heading or figure between two stretches ends the first:
 * both its columns are read before the text goes on below. */
export function columnStretches(boxes) {
  const cols = split(boxes);
  if (cols.length < 2 || cols.length > 3) return [];
  const widths = cols.map((c) => { const e = extent(c); return e.right - e.left; });
  if (Math.min(...widths) < Math.max(...widths) * MIN_WIDTH_RATIO) return [];
  const inside = new Set(cols.flat());
  const first = extent(cols[0]);
  const wide = boxes.filter((b) => !inside.has(b) && b.left < first.right - SLACK && b.right > first.right + SLACK);
  const breaks = wide.filter((w) => cols.every((c) => !c.some((b) => b.top < w.bottom - SLACK && w.top < b.bottom - SLACK))).map((w) => w.top).sort((a, b) => a - b);
  const stretches = [];
  for (let i = 0; i <= breaks.length; i++) {
    const from = i ? breaks[i - 1] : -Infinity;
    const to = i < breaks.length ? breaks[i] : Infinity;
    const part = cols.map((c) => c.filter((b) => b.top >= from && b.top < to)).filter((c) => c.length);
    if (part.length > 1 && part.every((c, n) => !n || beside(part[n - 1], c))) stretches.push(part);
  }
  return stretches;
}

/* Which column of one stretch is being read. Fed with every position; heights are measured from the top of the stretch. */
export function createColumnReader(columns, { now = () => Date.now() } = {}) {
  const at = columns.map(extent);
  const top = Math.min(...at.map((c) => c.top));
  let col = 0;
  let foot = false;   // the end of this column has been on the screen
  let lowest = -Infinity;
  let aboveSince = null;
  let upSince = null; // on the way back up from the foot

  const go = (n) => { const changed = n !== col; col = n; foot = false; lowest = -Infinity; upSince = null; return changed; };

  return {
    column: () => col,
    /* line: where on the page reading happens. from, to: the part of the page on the screen. All in the boxes' measure.
     * x: where across the page, only when the reader has shown it (selected words, the pointer under the text).
     * Returns true when this took the reader on to the NEXT column. */
    note({ line, from, to, x = null }) {
      if (Number.isFinite(x)) {
        const n = at.findIndex((c) => x >= c.left - SLACK && x <= c.right + SLACK);
        if (n >= 0) { const next = n > col; return go(n) && next; }
      }
      if (line < top - 120) { aboveSince ??= now(); return false; }
      // Well above it for a while: reading what comes before, so this is a fresh start. A moment is only going up too far.
      if (aboveSince !== null) { const away = now() - aboveSince; aboveSince = null; if (away > 15000) go(0); }
      if (col >= at.length - 1) return false;
      const here = at[col];
      const next = at[col + 1];
      lowest = Math.max(lowest, line);
      if (here.bottom <= to || line > here.bottom - 60) foot = true;
      const back = next.top >= from - 10 || line < next.top + (next.bottom - next.top) * 0.35;
      if (foot && back && lowest - line > 40) { go(col + 1); return true; }
      upSince = foot && lowest - line > 40 ? upSince ?? now() : null;
      return false;
    },
    /* Passing the middle of the column on the way up to the next one. Someone who stops there is reading there. */
    passing: () => upSince !== null && now() - upSince < 3000,
    /* The end of the column is in view but below the line: what is read there never reaches the line, so the time goes to
     * the paragraph on the line and would look like slow reading. */
    readingBelow: (line) => foot && col < at.length - 1 && line < at[col].bottom - 60,
    /* All of it on the screen at once: no scrolling says which column is being read, so nothing in it can be timed. */
    fits: (height) => Math.max(...at.map((c) => c.bottom)) - top <= height * 1.05,
  };
}

/* The same question for loose lines of text, before they are paragraphs: a PDF page drawn as pieces.
 * items: [{ left, right, top, bottom, ... }]. Returns them as blocks in reading order, each to be grouped into paragraphs
 * on its own. A page in one column comes back as it was given, in one block. (The server does the same with its own copy
 * of this rule, alcoiaServer pdf-paragraphs.js.) */
export function blocksInReadingOrder(items) {
  const rows = [];
  for (const it of [...items].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const high = it.bottom - it.top;
    const row = rows.find((r) => Math.abs(r.top - it.top) <= Math.max(2, high * 0.3));
    if (row) { row.items.push(it); row.high = Math.max(row.high, high); } else rows.push({ top: it.top, high, items: [it] });
  }
  const cuts = gutters(rows);
  if (!cuts.length) return [items];
  const blocks = [];
  let band = null;
  const close = () => { if (band) blocks.push(...band.filter((c) => c.length)); band = null; };
  for (const row of rows) {
    const sides = Array.from({ length: cuts.length + 1 }, () => []);
    for (const it of row.items.sort((a, b) => a.left - b.left)) sides[cuts.filter((x) => (it.left + it.right) / 2 >= x).length].push(it);
    const crosses = cuts.some((x, n) => row.items.some((i) => i.left < x - 3 && i.right > x + 3)
      || (sides[n].length && sides[n + 1].length && Math.min(...sides[n + 1].map((i) => i.left)) - Math.max(...sides[n].map((i) => i.right)) < row.high * 0.6));
    if (crosses) {
      if (band) close();
      const last = blocks[blocks.length - 1];
      if (last?.wide) last.push(...row.items); else { const b = [...row.items]; b.wide = true; blocks.push(b); }
    } else {
      band ??= sides.map(() => []);
      sides.forEach((side, n) => band[n].push(...side));
    }
  }
  close();
  return blocks;
}

// Where the empty strips between columns are: [], [x] or [x, x].
function gutters(rows) {
  const pieces = [];
  rows.forEach((r, n) => {
    let last = null;
    for (const i of [...r.items].sort((a, b) => a.left - b.left)) {
      if (last && i.left - last.b <= r.high * 0.8) last.b = Math.max(last.b, i.right); else pieces.push(last = { a: i.left, b: i.right, row: n });
    }
  });
  if (pieces.length < 16) return [];
  const min = Math.min(...pieces.map((p) => p.a));
  const width = Math.max(...pieces.map((p) => p.b)) - min;
  const judge = (cuts) => {
    const edges = [min, ...cuts, min + width];
    const across = pieces.filter((p) => cuts.some((x) => p.a < x - 1 && p.b > x + 1)).length;
    // Lines that fill their column: the labels and values of a table, or a list, do not.
    const full = cuts.concat(0).map((_, n) => new Set(pieces.filter((p) => p.a >= edges[n] - 1 && p.b <= edges[n + 1] + 1 && p.b - p.a > (edges[n + 1] - edges[n]) * 0.6).map((p) => p.row)));
    const good = Math.min(...full.map((f) => f.size));
    const together = [...full[0]].filter((r) => full.every((f) => f.has(r))).length;
    return good < 6 || (across > (pieces.length - across) * 0.2 && together < 8) ? null : across * 4 - good;
  };
  const step = Math.max(2, width / 300);
  let best = null;
  const offer = (cuts) => {
    const score = judge(cuts);
    if (score !== null && (!best || score < best.score)) best = { score, all: [cuts] };
    else if (score !== null && score === best.score) best.all.push(cuts);
  };
  for (let x = min + width * 0.35; x <= min + width * 0.65; x += step) offer([x]);
  // Three are tried even when two fit: a cut through the middle column can look like a page with a wide figure.
  const wide = Math.max(2, width / 80);
  for (let x = min + width * 0.27; x <= min + width * 0.4; x += wide) for (let y = min + width * 0.6; y <= min + width * 0.73; y += wide) offer([x, y]);
  return best ? best.all[Math.floor(best.all.length / 2)] : [];
}
