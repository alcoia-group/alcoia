/* plants.js: the five plants an idea grows through (server: alcoiaServer src/knowledgeState/growth.js decides which one).
 * Drawings from the Vadivam icon set (MIT, notice in docs/NOTICE.md), the same five the workspace uses. They stand beside
 * the plant's name and are never the only sign. */
export const PLANTS = Object.freeze([
  { key: 'seed', path: 'M5.889 11.24c1.146-.528 2.161-1.176 3.146-2.17c1.013-1.02 1.867-2.463 2.403-3.63c1.374-2.429 2.83-4.474 6.774-2.871C30.988 7.768 7.777 30.845 2.59 18.328c-1.742-4.206.679-5.601 3.299-7.088c1.114-.632 2.265-1.281 3.146-2.17c1.001-1.01 1.691-2.372 2.403-3.63c2.201 1.207 2.378 4.781.593 6.593c-1.76 1.787-4.92 1.441-6.142-.793' },
  { key: 'sprout', path: 'M12 10.759a7.5 7.5 0 0 1 8-7a7.5 7.5 0 0 1-8 7a7.5 7.5 0 0 1-8-7a7.5 7.5 0 0 1 8 7v8m7 1.5c-1.5-1-4.25-1.5-7-1.5s-5.5.5-7 1.5' },
  { key: 'young', path: 'M4 12h16M5.5 12L7 19.5A2 2 0 0 0 9 21h6a2 2 0 0 0 2-1.5l1.5-7.5M12 12V7.5A4.5 4.5 0 0 1 18 3a4.5 4.5 0 0 1-6 4.5M6 3a4.5 4.5 0 0 1 6 4.5A4.5 4.5 0 0 1 6 3' },
  { key: 'shrub', path: 'M8.5 17H7a4.5 4.5 0 0 1-1.5-8.7a5 5 0 0 1 9-2.8A5.884 5.884 0 0 1 17 17h-1.5M12 21v-9m7 9H5m7-6l3-3m-3 1.5l-3-3' },
  { key: 'tree', path: 'M8.5 17h-1A4.5 4.5 0 0 1 6 8.3a6 6 0 1 1 12 0a4.5 4.5 0 0 1-1.5 8.7h-1M12 22V11.5m0 3.5l3-3m-3 1.5L9.5 11' },
]);
export const plantOf = (stage) => PLANTS[stage - 1] || null;

/* The line for what one answer did. `growth` is { idea, from, stage } from the server; null when it makes no sense. */
export function growthLine(growth, t, lang) {
  const now = plantOf(growth?.stage);
  if (!now) return null;
  // The name starts the line, so it gets a capital, except a name like mRNA.
  const idea = growth.idea?.replace(/^\p{Ll}(?=\p{Ll}*(?:\P{L}|$))/u, (c) => c.toUpperCase()) || t('grow.thisIdea', lang);
  const name = (p) => t(`grow.${p.key}`, lang);
  const before = plantOf(growth.from);
  if (!before && growth.stage === 1) return t('grow.new', lang, { idea });
  if (before && before !== now) return t('grow.up', lang, { idea, from: name(before), to: name(now) });
  return t(before ? 'grow.more' : 'grow.up1', lang, { idea, to: name(now) });
}
