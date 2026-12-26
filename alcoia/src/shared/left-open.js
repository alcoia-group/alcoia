/* left-open.js: the parts of a reading that this reader left without settling them.
 *
 * Why. A student gets help, does not follow it, and scrolls on. Or skips the question, passes a dense paragraph in two
 * seconds, or never opens the "?" beside it. Interrupting them again at that moment is what makes people turn a tool off,
 * so nothing happens then. But if nothing ever happens, the hard part stays hard and it looks as if the help did not work.
 * So it is remembered here, quietly, and the reader sees the list once: at the end of the reading, where they can go back.
 *
 * One entry per paragraph, the latest and most telling reason. It goes away when they answer about it on their own, say the
 * help worked, or (for a part they rushed past) come back and read it.
 *
 * On this device only: the paragraph's first words, its place and the reason. Never sent anywhere, and no instructor sees it. */
export const REASONS = Object.freeze(['help_no', 'dont_know', 'missed', 'help', 'slow', 'skimmed', 'skipped']); // most telling first
export const SKIM_WPM = 700; // nobody takes in a dense paragraph at this pace. Provisional.
export const SKIM_MIN_WORDS = 40;
const STORE_KEY = 'sra_left_open';
const MAX_READINGS = 20;
const MAX_PARTS = 40;
const MAX_READ = 400;
const FIRST_WORDS = 90;

export const isSkim = (words, dwellMs) => words >= SKIM_MIN_WORDS && dwellMs > 0 && words / (dwellMs / 60000) > SKIM_WPM;

export function createLeftOpen({ readingId, storage = null } = {}) {
  let parts = new Map(); // knowledgeUnitId -> { reason, text, index }
  const read = new Set(); // read at a real reading pace at least once, so flicking past it later means nothing
  const listeners = new Set();
  let loaded = Promise.resolve();

  const get = () => new Promise((resolve) => { try { storage.get({ [STORE_KEY]: {} }, (r) => resolve(r?.[STORE_KEY] || {})); } catch (e) { resolve({}); } });
  if (storage && readingId) {
    loaded = get().then((all) => {
      const kept = Array.isArray(all[readingId]?.parts) ? all[readingId].parts : [];
      parts = new Map([...kept.filter((p) => p?.unitId && REASONS.includes(p.reason)).map((p) => [p.unitId, { reason: p.reason, text: String(p.text || ''), index: p.index ?? null }]), ...parts]);
      for (const id of Array.isArray(all[readingId]?.read) ? all[readingId].read : []) read.add(id);
      for (const id of read) if (parts.get(id)?.reason === 'skimmed') parts.delete(id);
      tell();
    });
  }

  function list() {
    return [...parts].map(([unitId, p]) => ({ unitId, ...p }))
      .sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) || (a.index ?? 1e9) - (b.index ?? 1e9));
  }
  function tell() { const now = list(); for (const fn of listeners) { try { fn(now); } catch (e) { /* a listener never matters here */ } } }
  function changed() {
    tell();
    if (!storage || !readingId) return;
    loaded.then(get).then((all) => {
      delete all[readingId];
      all[readingId] = { at: Date.now(), parts: list(), read: [...read].slice(-MAX_READ) };
      const newest = Object.entries(all).sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(0, MAX_READINGS);
      storage.set({ [STORE_KEY]: Object.fromEntries(newest) });
    }).catch(() => {});
  }

  /* A later reason replaces an earlier one only when it says more: "you skipped a question" must not hide "the
   * explanation did not help". */
  function note(unitId, reason, { text = '', index = null } = {}) {
    if (!unitId || !REASONS.includes(reason)) return;
    const had = parts.get(unitId);
    if (had && REASONS.indexOf(had.reason) <= REASONS.indexOf(reason)) return;
    if (!had && parts.size >= MAX_PARTS) return;
    parts.set(unitId, {
      reason,
      text: String(text || had?.text || '').replace(/\s+/g, ' ').trim().slice(0, FIRST_WORDS),
      index: Number.isInteger(index) ? index : had?.index ?? null,
    });
    changed();
  }
  function settle(unitId) {
    if (!parts.has(unitId)) return;
    parts.delete(unitId);
    changed();
  }
  /* A paragraph was read, or passed too fast to be read. Reading it settles "went past it quickly" and nothing else. */
  function passed(unitId, { text = '', words = 0, dwellMs = 0, index = null, known = false } = {}) {
    if (!unitId || known || words < SKIM_MIN_WORDS || !(dwellMs > 0)) return;
    if (isSkim(words, dwellMs)) { if (!read.has(unitId)) note(unitId, 'skimmed', { text, index }); return; }
    if (read.has(unitId)) return;
    read.add(unitId);
    if (parts.get(unitId)?.reason === 'skimmed') parts.delete(unitId);
    changed();
  }
  function subscribe(fn) { listeners.add(fn); fn(list()); return () => listeners.delete(fn); }

  return { note, settle, passed, list, subscribe };
}
