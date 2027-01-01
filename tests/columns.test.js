// @vitest-environment jsdom
/* Pages in two or three columns: read down one, back up, down the next. */
import { beforeEach, describe, expect, it } from 'vitest';
import { blocksInReadingOrder, columnStretches, createColumnReader } from '../alcoia/src/content/signals/columns.js';
import { createParagraphTracker } from '../alcoia/src/content/signals/paragraph-tracker.js';
import { createComprehensionMonitor } from '../alcoia/src/content/comprehension-monitor.js';
import { groupTextLayerParagraphs } from '../alcoia/src/content/pdf-handler.js';

const box = (left, right, top, bottom, id) => ({ left, right, top, bottom, id });
const ids = (s) => s.map((stretch) => stretch.map((col) => col.map((b) => b.id)));
const column = (n, x, w, top = 100, h = 100, count = 8) => Array.from({ length: count }, (_, i) => box(x, x + w, top + i * (h + 10), top + i * (h + 10) + h, `${n}${i}`));

describe('finding the columns of a page', () => {
  it('two and three columns, left to right, with the title left out', () => {
    const title = box(50, 750, 20, 80, 'title');
    expect(ids(columnStretches([title, ...column('a', 50, 330, 100, 100, 2), ...column('b', 420, 330, 100, 100, 2)]))).toEqual([[['a0', 'a1'], ['b0', 'b1']]]);
    expect(columnStretches([...column('a', 50, 210), ...column('b', 290, 210), ...column('c', 530, 210)])[0].map((c) => c[0].id)).toEqual(['a0', 'b0', 'c0']);
  });
  it('a wide figure in the middle ends one stretch and starts another', () => {
    const page = [...column('a', 50, 330, 100, 100, 2), ...column('b', 420, 330, 100, 100, 2), box(50, 750, 340, 440, 'figure'), ...column('c', 50, 330, 460, 100, 2), ...column('d', 420, 330, 460, 100, 2)];
    expect(ids(columnStretches(page))).toEqual([[['a0', 'a1'], ['b0', 'b1']], [['c0', 'c1'], ['d0', 'd1']]]);
  });
  it('one column, a margin note and a small picture beside text are not columns', () => {
    expect(columnStretches(column('a', 50, 700))).toEqual([]);
    expect(columnStretches([...column('a', 200, 550), ...column('n', 50, 120, 100, 60, 4)])).toEqual([]);
    expect(columnStretches([...column('a', 50, 330), box(420, 750, 100, 160, 'x')])).toEqual([]);
  });
});

/* A reader with a 900 px window and the line at 360, on a page whose columns run from 100 to 1300. `go(y)` is the scroll. */
function reader(cols = 2) {
  let t = 0;
  const r = createColumnReader(Array.from({ length: cols }, (_, i) => [box(i * 300, i * 300 + 280, 100, 1300)]), { now: () => t });
  return { r, wait: (ms) => { t += ms; }, go: (y, x) => r.note({ line: y + 360, from: y, to: y + 900, x }) };
}

describe('which column is being read', () => {
  it('stays in the first on the way down, and goes to the second when the reader goes back up after its foot', () => {
    const { r, go } = reader();
    for (const y of [0, 100, 200, 300]) expect(go(y)).toBe(false);
    expect(r.column()).toBe(0);
    go(400); // its last line is on the screen, far below the reading line: most people never scroll it any higher
    expect(go(300)).toBe(false);
    expect(go(60)).toBe(true);
    expect(r.column()).toBe(1);
    expect([go(200), go(400), go(60)]).toEqual([false, false, false]);
    expect(r.column()).toBe(1);
  });
  it('a small step back before the foot is re-reading, not the next column', () => {
    const { r, go } = reader();
    go(0); go(300); go(50);
    expect(r.column()).toBe(0);
  });
  it('goes through three', () => {
    const { r, go } = reader(3);
    go(0); go(450); go(50); go(450); go(50);
    expect(r.column()).toBe(2);
  });
  it('words selected in a column, or the pointer under them, settle it either way', () => {
    const { r, go } = reader();
    expect(go(100, 400)).toBe(true);
    expect(r.column()).toBe(1);
    expect(go(100, 50)).toBe(false);
    expect(r.column()).toBe(0);
  });
  it('going up a little too far keeps the second column; reading what is above starts again', () => {
    const { r, go, wait } = reader();
    go(0); go(450); go(50);
    go(-500); wait(3000); go(50);
    expect(r.column()).toBe(1);
    go(-500); wait(20000); go(50);
    expect(r.column()).toBe(0);
  });
  it('knows when the end of a column is read below the line, and when all of it fits on the screen', () => {
    const { r, go } = reader();
    go(200);
    expect(r.readingBelow(560)).toBe(false);
    go(420);
    expect(r.readingBelow(780)).toBe(true);
    expect([r.fits(900), r.fits(1200)]).toEqual([false, true]);
  });
});

/* A real tracker over one page: `scroll` moves the page, every paragraph has 40 words. */
const words = (id) => `${id} ${Array.from({ length: 39 }, (_, i) => `word${i}`).join(' ')}`;
function page(boxes, { high = 900 } = {}) {
  let t = 1_000_000;
  let scroll = 0;
  const sheet = { getBoundingClientRect: () => ({ left: 0, right: 800, top: -scroll, bottom: 1400 - scroll }) };
  const blocks = boxes.map((b) => {
    const el = { id: b.id, textContent: words(b.id), innerText: words(b.id), getBoundingClientRect: () => ({ left: b.left, right: b.right, width: b.right - b.left, top: b.top - scroll, bottom: b.bottom - scroll, height: b.bottom - b.top }) };
    return { el, words: 40, media: false, sheet };
  });
  const tracker = createParagraphTracker({ blockSource: () => blocks, now: () => t, viewportHeight: () => high, viewportWidth: () => 800, readingLine: 0.4, atEnd: () => false });
  const at = (y, ms = 1000, x) => { scroll = y; t += ms; const tr = tracker.update(x === undefined ? undefined : high * 0.4, x); return { id: tracker.getActive()?.el.id, left: tr?.left ?? null }; };
  return { tracker, at };
}
const twoColumns = () => [...column('L', 50, 330, 100, 140), ...column('R', 420, 330, 100, 140)];

describe('the paragraph tracker on a two-column page', () => {
  it('follows the left column down, then the right one, and never mixes them', () => {
    const { at } = page(twoColumns());
    const seen = [];
    for (const y of [0, 150, 300, 450, 20, 150, 300, 450, 600]) seen.push(at(y).id);
    expect(seen).toEqual(['L1', 'L2', 'L3', 'L4', 'R1', 'R2', 'R3', 'R4', 'R5']);
  });
  it('does not take what is passed on the way up for something read again, unless the reader stops there', () => {
    const { at } = page(twoColumns());
    at(0); at(300); at(450);
    expect(at(260, 300).id).toBe('L4');
    expect(at(20, 300).id).toBe('R1');
    const again = page(twoColumns());
    again.at(0); again.at(450);
    again.at(260, 300);
    expect(again.at(260, 4000).id).toBe('L3');
  });
  it('says the move up was to the next column, for a few seconds', () => {
    const { at, tracker } = page(twoColumns());
    at(0); at(450);
    expect(tracker.movedToNextColumn()).toBe(false);
    at(20);
    expect(tracker.movedToNextColumn()).toBe(true);
    at(40, 6000);
    expect(tracker.movedToNextColumn()).toBe(false);
  });
  it('does not blame the paragraph on the line for the time spent reading under it at the foot', () => {
    const { at } = page(twoColumns());
    at(0); at(150); at(300); at(450);
    at(450, 60000); // a minute on the last four paragraphs, none of which reaches the line
    const { left, id } = at(20);
    expect(id).toBe('R1');
    expect(left).toMatchObject({ untimed: true, dwellMs: 12000 });
  });
  it('selecting words moves it to that column without changing anything else', () => {
    const { at, tracker } = page(twoColumns());
    expect(at(0).id).toBe('L1');
    tracker.noteSeenAt(300, 500);
    expect(tracker.getActive().el.id).toBe('L1');
    expect(at(10).id).toBe('R1');
  });
  it('times nothing when the whole page is on the screen', () => {
    const { tracker, at } = page(twoColumns(), { high: 1500 });
    at(0);
    expect(tracker.list().every((p) => p.media)).toBe(true);
  });
  it('a page in one column is followed as before', () => {
    const { at, tracker } = page(column('P', 50, 700, 100, 140));
    expect([0, 300, 0].map((y) => at(y).id)).toEqual(['P1', 'P3', 'P1']);
    expect(tracker.movedToNextColumn()).toBe(false);
  });
  it('only the column being read counts as read on a screen', () => {
    const { at, tracker } = page(twoColumns());
    at(0);
    const shown = tracker.list().filter((p) => p.rect()).map((p) => p.el.id);
    expect(shown.every((id) => id.startsWith('L'))).toBe(true);
    expect(createComprehensionMonitor).toBeTypeOf('function');
  });
});

describe('a web page that sets its text in columns', () => {
  beforeEach(() => { document.body.innerHTML = ''; });
  it('is found by its style; text beside an article is not', () => {
    const text = words('w');
    document.body.innerHTML = `<div id="c" style="column-count:2">${`<p>${text}</p>`.repeat(4)}</div><main><p>${text}</p></main>`;
    const places = [[50, 380, 100, 700], [50, 380, 710, 1300], [420, 750, 100, 700], [420, 750, 710, 1300]];
    const c = document.getElementById('c');
    let scroll = 0;
    c.getBoundingClientRect = () => ({ left: 0, right: 800, top: -scroll, bottom: 1400 - scroll });
    [...c.children].forEach((p, i) => { const [l, r, t, b] = places[i]; p.getClientRects = () => [{ left: l, right: r, top: t - scroll, bottom: b - scroll }]; });
    document.querySelector('main p').getBoundingClientRect = () => ({ left: 50, right: 750, top: 1500 - scroll, bottom: 1600 - scroll, width: 700, height: 100 });
    const tracker = createParagraphTracker({ document, viewportHeight: () => 900, viewportWidth: () => 800, readingLine: 0.4, atEnd: () => false });
    const at = (y) => { scroll = y; tracker.update(); return [...document.querySelectorAll('p')].indexOf(tracker.getActive().el); };
    expect([0, 500, 20, 500, 1180].map(at)).toEqual([0, 1, 2, 3, 4]);
  });
});

/* A PDF page as loose lines, the way pdf.js lays them out. */
function pdfPage(list) {
  document.body.innerHTML = '<div class="textLayer"></div>';
  const layer = document.querySelector('.textLayer');
  for (const { text, left, width, top } of list) {
    const s = document.createElement('span');
    s.textContent = text;
    s.getBoundingClientRect = () => ({ left, right: left + width, top, bottom: top + 12, width, height: 12 });
    layer.appendChild(s);
  }
}
const lines = (name, left, width, n = 12, top = 100) => Array.from({ length: n }, (_, i) => ({ text: `${name} line ${i}${i % 4 === 3 ? '.' : ''}`, left: i % 4 === 0 ? left + 10 : left, width: i % 4 === 0 ? width - 10 : width, top: top + i * 15 }));

describe('the extension\'s own PDF page', () => {
  it('reads each column on its own, and finds the paragraphs by their indent', () => {
    // in the order a file often gives them: across the page
    const l = lines('left', 50, 240); const r = lines('right', 320, 240);
    pdfPage([{ text: 'A title across the page', left: 50, width: 510, top: 60 }, ...l.flatMap((x, i) => [x, r[i]])]);
    const out = groupTextLayerParagraphs(document).map((g) => g.text.replace(/\n/g, ' '));
    expect(out).toHaveLength(7);
    expect(out[0]).toBe('A title across the page');
    expect(out[1]).toBe('left line 0 left line 1 left line 2 left line 3.');
    expect(out[4]).toBe('right line 0 right line 1 right line 2 right line 3.');
    expect(out.some((t) => /left.*right|right.*left/.test(t))).toBe(false);
  });
  it('three columns too', () => {
    const c = ['one', 'two', 'three'].map((n, i) => lines(n, 50 + i * 180, 160));
    const blocks = blocksInReadingOrder(c[0].flatMap((_, i) => c.map((x) => x[i])).map((x) => ({ ...x, right: x.left + x.width, bottom: x.top + 12 })));
    expect(blocks.map((b) => [...new Set(b.map((i) => i.text.split(' ')[0]))])).toEqual([['one'], ['two'], ['three']]);
  });
  it('a table of short values and ordinary text stay as they were', () => {
    const table = Array.from({ length: 14 }, (_, i) => [{ left: 50, right: 110, top: 100 + i * 15, bottom: 112 + i * 15 }, { left: 320, right: 350, top: 100 + i * 15, bottom: 112 + i * 15 }]).flat();
    expect(blocksInReadingOrder(table)).toEqual([table]);
    const plain = lines('x', 50, 500, 30).map((x) => ({ ...x, right: x.left + x.width, bottom: x.top + 12 }));
    expect(blocksInReadingOrder(plain)).toEqual([plain]);
  });
});
