/* sources.js: explanations written by people, which the instructor added to an ASSIGNED reading.
 *
 *   GET {ASSIGNMENTS_URL}/:assignmentId/sources/for/:unitId?kind=hard|wrong_idea -> 200 { sources: [{ id, type, title, body, url, sourceName, license, checkedOn }] }
 *
 * The last step of the help ladder: alcoia's own explanations come first, and one of these is offered when they did not do it
 * (host.js). Nothing about the reader is sent beyond the session the other assignment calls carry, and only the paragraph's
 * hash names the place. Same injectable, never-throws shape as teaching-focus.js. Answers are kept for this page load, so a
 * paragraph is asked about once. */
export const SOURCE_TYPES = ['own_words', 'link', 'wikipedia', 'simple_wikipedia', 'wikibooks'];

/* Only an https address without credentials becomes a link; anything else is shown without one. */
export function safeSourceUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch (e) { return null; }
}

function clean(s) {
  if (!s || !SOURCE_TYPES.includes(s.type) || typeof s.id !== 'string') return null;
  const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const out = {
    id: s.id, type: s.type, title: text(s.title, 160), body: text(s.body, 1500), url: safeSourceUrl(s.url),
    sourceName: text(s.sourceName, 80), icon: safeIcon(s.icon), license: text(s.license, 80), checkedOn: /^\d{4}-\d{2}-\d{2}/.test(s.checkedOn || '') ? s.checkedOn.slice(0, 10) : null,
  };
  return out.body || out.url ? out : null;
}

// The site's small icon, as image data our own server fetched when the instructor added the link: showing it never
// contacts that site, so it does not learn that anyone is reading.
export function safeIcon(v) {
  return typeof v === 'string' && v.length <= 60000 && /^data:image\/(png|gif|jpeg|webp|x-icon);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : null;
}

export function createSourcesManager(opts = {}) {
  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  const { getSession, sourcesUrl } = opts;
  const cache = new Map();

  async function load(unitId, kind) {
    try {
      const session = await getSession();
      if (!session?.token || !sourcesUrl || !fetchImpl) return [];
      const resp = await fetchImpl(`${sourcesUrl}/${encodeURIComponent(unitId)}?kind=${kind}`, { method: 'GET', headers: { Authorization: `Bearer ${session.token}` } });
      if (!resp?.ok) return [];
      const data = await resp.json().catch(() => null);
      return Array.isArray(data?.sources) ? data.sources.map(clean).filter(Boolean) : [];
    } catch (e) { return []; }
  }

  /* kind: 'repair' (they got it wrong) or anything else (they could not follow it). */
  function forUnit(unitId, kind) {
    if (typeof unitId !== 'string' || !unitId) return Promise.resolve([]);
    const k = kind === 'repair' ? 'wrong_idea' : 'hard';
    const key = `${unitId}|${k}`;
    if (!cache.has(key)) cache.set(key, load(unitId, k));
    return cache.get(key);
  }
  return { forUnit };
}
