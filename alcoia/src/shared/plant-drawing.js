/* plant-drawing.js: the drawings of the five plants, at their real heights, for the bed of ideas (workspace) and the line
 * under an answered card. Drawn here by hand, no library and no file to load. The small line icons in plants.js stay for
 * places with no room. Always beside the idea's name and the plant's name: a drawing is never the only sign. */
const C = { stem: '#2F6B50', dark: '#1F5A47', mid: '#3E8A68', pale: '#86B79A', wood: '#7A5C46', bark: '#5E4634', seed: '#9A7650', seedLight: '#C6A27A', lilac: '#8E6BBF', lilacPale: '#C9B3E6' };
const n = (v) => Math.round(v * 10) / 10;

/* A leaf growing from (x, y): len long, turned by deg (0 points right, -90 up). */
function leaf(x, y, len, deg, fill, wide = 0.32) {
  const w = len * wide;
  return `<path d="M0 0C${n(len * 0.25)} ${n(-w)} ${n(len * 0.75)} ${n(-w)} ${n(len)} 0C${n(len * 0.75)} ${n(w * 0.8)} ${n(len * 0.25)} ${n(w * 0.8)} 0 0Z" fill="${fill}" transform="translate(${n(x)} ${n(y)}) rotate(${deg})"/>`;
}
const line = (d, w, stroke = C.stem) => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round"/>`;
function flower(x, y, r) {
  const petals = [0, 72, 144, 216, 288].map((a) => `<ellipse cx="${n(r * 0.62)}" cy="0" rx="${n(r * 0.62)}" ry="${n(r * 0.42)}" fill="${C.lilac}" transform="rotate(${a})"/>`).join('');
  return `<g transform="translate(${n(x)} ${n(y)})">${petals}<circle r="${n(r * 0.3)}" fill="#F2D675"/></g>`;
}
/* Leaves in pairs up a stem, from y0 to y1, getting smaller toward the top. */
function pairs(x, y0, y1, count, len) {
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 0 : i / (count - 1);
    const y = y0 + (y1 - y0) * t;
    const l = len * (1 - 0.35 * t);
    out += leaf(x, y, l, -28 - 14 * t, i % 2 ? C.mid : C.dark) + leaf(x, y, l, 208 + 14 * t, i % 2 ? C.pale : C.mid);
  }
  return out;
}

const DRAW = [
  // Not planted yet: an empty place in the bed.
  () => '<ellipse cx="30" cy="87" rx="5" ry="2" fill="none" stroke="#9AA79F" stroke-width="1.4" stroke-dasharray="2 2.4"/>',
  // Seed, half in the ground.
  () => `<path d="M23 86C22 78 27 73.5 32 74.5C37.500 75.500 38.500 82 36 88H24Z" fill="${C.seed}"/><path d="M27 83C26.500 79.500 28.500 77 31 76.800" fill="none" stroke="${C.seedLight}" stroke-width="1.8" stroke-linecap="round"/>`,
  // Sprout: two first leaves.
  () => line('M30 88C30 81 29.500 76 30 69', 2.4) + leaf(30, 70, 14, -32, C.mid, 0.4) + leaf(30, 70, 14, 212, C.pale, 0.4),
  // Young plant.
  () => line('M30 88C29 74 31 62 30 47', 2.6) + pairs(30, 78, 54, 3, 18) + leaf(30, 48, 12, -70, C.mid, 0.34) + leaf(30, 48, 10, -115, C.pale, 0.34),
  // Shrub: several stems, the first flowers.
  () => line('M30 88C28 74 20 62 15 50', 2.6) + line('M30 88C30 70 31 54 30 36', 2.8) + line('M30 88C32 74 40 62 46 48', 2.6)
    + pairs(24, 76, 70, 1, 14) + pairs(17, 58, 50, 2, 14) + pairs(30, 66, 40, 3, 17) + pairs(37, 76, 70, 1, 14) + pairs(44, 58, 49, 2, 14)
    + leaf(30, 37, 11, -90, C.mid) + flower(14, 47, 5) + flower(47, 45, 5),
  // Tree: a trunk, a full crown, in flower.
  () => `<path d="M27 88C28 74 27.500 62 27 50H33C32.500 62 32 74 34 88Z" fill="${C.wood}"/>` + line('M30 60C24 54 20 50 16 44', 2.8, C.wood) + line('M30 56C36 50 41 46 45 40', 2.8, C.wood)
    + `<path d="M8 43C3 34 9 24 17 24C17 12 30 4 39 11C49 9 57 19 53 29C59 37 52 48 43 46C36 53 24 53 19 47C15 48 10 47 8 43Z" fill="${C.dark}"/>`
    + `<path d="M13 38C10 32 14 27 20 28C21 18 31 12 38 17C45 16 50 22 47 29C50 35 45 41 39 39C33 44 25 43 22 39C19 41 15 41 13 38Z" fill="${C.mid}"/>`
    + `<path d="M22 27C24 20 31 18 35 21" fill="none" stroke="${C.pale}" stroke-width="2.4" stroke-linecap="round"/>`
    + flower(17, 35, 4.6) + flower(30, 27, 5) + flower(43, 24, 4.6) + flower(41, 38, 4.4) + flower(27, 42, 4),
];

/* An SVG string, the bottom of the picture being the ground. height in pixels. `tallest` is the tallest plant standing on the
 * same bed: while everything is still small the picture moves closer, so sprouts are not specks under an empty sky, and
 * plants on one bed always keep their heights beside each other. */
const ROOM = [45, 45, 45, 56, 90, 90];
const clamp = (v, fallback) => Math.max(0, Math.min(5, Number(v) || fallback));
export function plantDrawing(stage, height = 90, tallest = 5) {
  const i = clamp(stage, 0);
  const room = ROOM[Math.max(i, clamp(tallest, 0))];
  const wide = room === 90 ? 60 : 36; // small plants are narrow too
  return `<svg class="plant-drawing" viewBox="${(60 - wide) / 2} ${90 - room} ${wide} ${room}" width="${n(height * wide / room)}" height="${height}" aria-hidden="true" focusable="false">${DRAW[i]()}</svg>`;
}
