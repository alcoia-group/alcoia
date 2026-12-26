// The questions this reader has already been shown, so none is shown twice. Kept on this device (chrome.storage.local; in
// the workspace, the same call backed by the browser): random question ids only, in one list per assigned reading, or per
// passage elsewhere. fetchQuestions (host.js) sends the ids of that one list as `seen`, so the server answers with others,
// and never the list of another page, which would tell it what else was read.
const STORAGE_KEY = 'sra_asked_questions';
export const MAX_IDS = 300;
export const MAX_LISTS = 200;

export function createAskedQuestions({ storage = globalThis.chrome?.storage?.local ?? null } = {}) {
  let lists = {};
  const ready = new Promise((resolve) => {
    if (!storage) { resolve(); return; }
    const timer = setTimeout(resolve, 1000); // never holds a card back
    try {
      storage.get({ [STORAGE_KEY]: {} }, (got) => {
        const kept = got?.[STORAGE_KEY];
        // Anything marked while this was loading is newer.
        if (kept && typeof kept === 'object') for (const [k, ids] of Object.entries(kept)) if (Array.isArray(ids)) lists[k] = [...new Set([...ids, ...(lists[k] ?? [])])];
        clearTimeout(timer);
        resolve();
      });
    } catch (e) { clearTimeout(timer); resolve(); }
  });
  return {
    async idsFor(list) { await ready; return lists[list] ?? []; },
    async mark(list, id) {
      if (!list || !id) return;
      await ready;
      const ids = [...(lists[list] ?? []).filter((x) => x !== id), id].slice(-MAX_IDS);
      delete lists[list]; // the list used last is the last to go
      lists[list] = ids;
      const names = Object.keys(lists);
      for (const old of names.slice(0, Math.max(0, names.length - MAX_LISTS))) delete lists[old];
      try { storage?.set({ [STORAGE_KEY]: lists }, () => {}); } catch (e) { /* storage full or gone: this page still remembers */ }
    },
  };
}
