/* margin-marks.js: the quiet half of help. A small "?" in the margin beside a paragraph that may have been hard, for when
 * alcoia is not sure enough to put a card up, or is sure but a card would come too soon after the last one.
 *
 * The reader decides. Clicking it brings an explanation of that paragraph; ignoring it costs nothing and is not recorded.
 * It never moves, never counts, never asks twice about one paragraph, and there are never more than MAX_MARKS on a page.
 *
 * A mark follows its paragraph through getBoundingClientRect(), because a PDF paragraph is not a real element on the page
 * (reader-blocks.js), so there is nothing to attach it to. It hides while its paragraph is off screen or under a bar that
 * stays on top of the page.
 */
export const MAX_MARKS = 12;
export const MARK_SIZE = 24;
const GAP = 8;
const EDGE = 4;

/* Where a mark goes: the left margin, else the right one, else (a phone, where text runs edge to edge) the end of the
 * paragraph, in the space under its last line. Returns null when it should not be drawn. */
export function markPosition(rect, vw, vh, size = MARK_SIZE) {
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  const left = rect.left - size - GAP;
  const right = rect.right + GAP;
  const side = left >= EDGE ? 'left' : right + size <= vw - EDGE ? 'right' : 'end';
  const x = side === 'left' ? left : side === 'right' ? right : Math.min(vw - size - EDGE, rect.right - size);
  const y = side === 'end' ? rect.bottom - 4 : rect.top + 2;
  if (y < 0 || y + size > vh) return null;
  return { x: Math.round(x), y: Math.round(y), side };
}

export function createMarginMarks({ createLayer, onOpen, words = {}, explainOnce = async () => false, scrollBox = () => null, doc = document, win = window }) {
  const marks = new Map(); // key -> { key, el, wasInPage, btn, data }
  const done = new Set();  // paragraphs already marked once on this page
  let layer = null;
  let timer = null;
  let frame = 0;
  let bubble = null;       // the one-time explanation, beside the first mark

  /* A bar that stays put (a site header, the workspace's reading tools) covers the text under it. */
  function covered(el, rect, y) {
    if (typeof doc.elementFromPoint !== 'function') return false;
    let node = doc.elementFromPoint(Math.min(Math.max(rect.left + 12, 1), win.innerWidth - 2), Math.min(Math.max(y + MARK_SIZE / 2, 1), win.innerHeight - 2));
    const box = scrollBox();
    for (; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
      if (node === box || node.contains(el)) return false;
      if (node.hasAttribute?.('data-alcoia-host')) return false;
      const pos = win.getComputedStyle(node).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
    }
    return false;
  }

  function place() {
    frame = 0;
    if (layer && !layer.host.isConnected) { stop(); return; } // the assistant was switched off, or the reader left
    for (const m of [...marks.values()]) {
      if (m.wasInPage && !m.el.isConnected) { remove(m.key); continue; }
      const rect = m.el.getBoundingClientRect();
      const at = markPosition(rect, win.innerWidth, win.innerHeight);
      const show = at && !covered(m.el, rect, at.y);
      m.btn.hidden = !show;
      if (show) {
        m.side = at.side;
        m.btn.style.left = `${at.x}px`;
        m.btn.style.top = `${at.y}px`;
      }
    }
    placeBubble();
  }
  const queue = () => { if (!frame) frame = win.requestAnimationFrame ? win.requestAnimationFrame(place) : (place(), 0); };

  function placeBubble() {
    if (!bubble) return;
    const m = marks.get(bubble.key);
    if (!m) { closeBubble(); return; }
    bubble.el.hidden = m.btn.hidden;
    if (m.btn.hidden) return;
    const x = parseFloat(m.btn.style.left);
    const y = parseFloat(m.btn.style.top);
    // Out in the margin when there is room for it, so it covers no text; else just under the mark.
    const room = x - 8 - 12;
    const outside = m.side === 'left' && room >= 170;
    const w = outside ? Math.min(240, room) : Math.min(260, win.innerWidth - 24);
    bubble.el.style.width = `${w}px`;
    bubble.el.style.left = `${outside ? x - 8 - w : Math.max(12, Math.min(win.innerWidth - w - 12, x))}px`;
    bubble.el.style.top = `${outside ? y - 8 : y + MARK_SIZE + 8}px`;
  }
  function closeBubble() { bubble?.el.remove(); bubble = null; }

  function start() {
    if (layer) return;
    layer = createLayer();
    doc.addEventListener('scroll', queue, { passive: true, capture: true });
    win.addEventListener('resize', queue);
    timer = setInterval(queue, 700); // pictures loading, zoom, a panel opening: the text moves without a scroll
  }
  function stop() {
    doc.removeEventListener('scroll', queue, { capture: true });
    win.removeEventListener('resize', queue);
    clearInterval(timer);
    closeBubble();
    marks.clear();
    layer?.host.remove();
    layer = null;
  }

  function remove(key) {
    const m = marks.get(key);
    if (!m) return;
    m.btn.remove();
    marks.delete(key);
    if (bubble?.key === key) closeBubble();
    if (!marks.size) stop();
  }

  async function open(m) {
    if (m.btn.getAttribute('aria-busy') === 'true') return;
    closeBubble();
    m.btn.setAttribute('aria-busy', 'true');
    let shown = false;
    try { shown = (await onOpen(m.data, m.el)) === true; } catch (e) { shown = false; }
    if (shown) remove(m.key);
    else m.btn.removeAttribute('aria-busy'); // nothing came: the reader can try again
  }

  /* Returns true when a new mark went up. again: a paragraph may have it a second time (help that was closed without
   * settling anything, or a part the reader came back to). quiet: do not explain what the mark is. */
  function add(key, el, data, { again = false, quiet = false } = {}) {
    if (!key || !el || marks.has(key) || (done.has(key) && !again)) return false;
    done.add(key);
    if (marks.size >= MAX_MARKS) remove(marks.keys().next().value);
    start();
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'sra-mark';
    btn.textContent = '?';
    btn.title = words.help || '';
    btn.setAttribute('aria-label', words.help || '');
    const m = { key, el, wasInPage: !!el.isConnected, btn, data };
    btn.addEventListener('click', () => open(m));
    layer.shadow.appendChild(btn);
    marks.set(key, m);
    place();
    if (!quiet) explainOnce().then((yes) => {
      if (!yes || bubble || !marks.has(key)) return;
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'sra-mark-note';
      b.textContent = words.first || '';
      b.addEventListener('click', () => open(m)); // it says "click for help", so it does
      layer.shadow.appendChild(b);
      bubble = { key, el: b };
      placeBubble();
    }).catch(() => {});
    return true;
  }

  return { add, remove, clear() { stop(); done.clear(); }, has: (key) => marks.has(key), size: () => marks.size, place };
}
