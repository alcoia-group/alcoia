// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { createLeftOpen, isSkim } from '../alcoia/src/shared/left-open.js';
import { plantDrawing } from '../alcoia/src/shared/plant-drawing.js';

const memory = () => { const data = {}; return { data, get: (d, cb) => cb({ ...d, ...JSON.parse(JSON.stringify(data)) }), set: (v) => Object.assign(data, JSON.parse(JSON.stringify(v))) }; };
const tick = () => new Promise((r) => setTimeout(r, 5));

describe('the parts a reader leaves open', () => {
  it('keeps the most telling reason, and an answer given alone settles it', () => {
    const l = createLeftOpen();
    l.note('a', 'help', { text: 'First words of a', index: 3 });
    l.note('a', 'skipped');
    expect(l.list()).toEqual([{ unitId: 'a', reason: 'help', text: 'First words of a', index: 3 }]);
    l.note('a', 'help_no');
    expect(l.list()[0]).toMatchObject({ reason: 'help_no', text: 'First words of a', index: 3 });
    l.settle('a');
    expect(l.list()).toEqual([]);
  });

  it('a part flicked past is open until it is read; reading it never settles "still stuck"', () => {
    const l = createLeftOpen();
    l.passed('a', { text: 'x', words: 90, dwellMs: 1500, index: 0 });
    l.note('b', 'help_no', { text: 'y', index: 1 });
    expect(l.list().map((p) => p.reason)).toEqual(['help_no', 'skimmed']);
    l.passed('a', { text: 'x', words: 90, dwellMs: 30000, index: 0 });
    l.passed('b', { text: 'y', words: 90, dwellMs: 30000, index: 1 });
    expect(l.list().map((p) => p.unitId)).toEqual(['b']);
  });

  it('scrolling back over a part that was read, a part they know, or a short one is not rushing', () => {
    const l = createLeftOpen();
    l.passed('a', { words: 90, dwellMs: 30000 });
    l.passed('a', { words: 90, dwellMs: 300 });
    l.passed('k', { words: 90, dwellMs: 300, known: true });
    l.passed('s', { words: 12, dwellMs: 300 });
    expect(l.list()).toEqual([]);
    expect(isSkim(90, 1500)).toBe(true);
    expect(isSkim(90, 18000)).toBe(false); // 300 words a minute is a fast reader, not a skimmer
  });

  it('is kept on the device for that reading only, and tells listeners', async () => {
    const storage = memory();
    const l = createLeftOpen({ readingId: 'r1', storage });
    const seen = vi.fn();
    l.subscribe(seen);
    l.note('a', 'missed', { text: 'words '.repeat(60), index: 2 });
    l.passed('b', { words: 90, dwellMs: 30000 });
    await tick();
    expect(seen).toHaveBeenLastCalledWith([expect.objectContaining({ unitId: 'a' })]);
    expect(storage.data.sra_left_open.r1.parts[0].text.length).toBeLessThanOrEqual(90);
    const again = createLeftOpen({ readingId: 'r1', storage });
    await tick();
    expect(again.list().map((p) => p.unitId)).toEqual(['a']);
    again.passed('b', { words: 90, dwellMs: 300 });
    expect(again.list()).toHaveLength(1); // still known to have been read
    const other = createLeftOpen({ readingId: 'r2', storage });
    await tick();
    expect(other.list()).toEqual([]);
  });
});

describe('the plant drawings', () => {
  it('one for every stage, a safe one for anything else, hidden from screen readers', () => {
    const all = [0, 1, 2, 3, 4, 5].map((i) => plantDrawing(i, 60));
    expect(new Set(all).size).toBe(6);
    for (const s of all) { const d = new DOMParser().parseFromString(s, 'image/svg+xml'); expect(d.querySelector('parsererror')).toBeNull(); expect(s).toContain('aria-hidden="true"'); }
    expect(plantDrawing('9"><script>', 60)).toBe(all[0]);
    expect(plantDrawing(12, 60)).toBe(all[5]);
  });
  it('a bed of small plants is drawn closer, and one tall plant brings back the full height for all of them', () => {
    const box = (s) => s.match(/viewBox="([^"]+)"/)[1];
    expect(box(plantDrawing(1, 60, 2))).toBe(box(plantDrawing(2, 60, 2)));
    expect(box(plantDrawing(2, 60, 2))).toBe('12 45 36 45');
    expect(box(plantDrawing(2, 60, 5))).toBe(box(plantDrawing(5, 60, 5)));
  });
});
