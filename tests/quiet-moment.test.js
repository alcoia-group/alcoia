// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { createQuietMoment, QUIET } from '../alcoia/src/content/quiet-moment.js';

function setup() {
  let t = 100000;
  const q = createQuietMoment({ now: () => t, wait: async (ms) => { t += ms; } });
  return { q, pass: (ms) => { t += ms; }, at: () => t };
}

describe('quiet moment', () => {
  it('a reader who is just reading is never waited for', async () => {
    const { q, at } = setup();
    expect(await q.wait()).toBe(true);
    expect(at()).toBe(100000);
  });
  it('waits for typing in a field to stop, and ignores keys pressed on the page itself', async () => {
    const { q, at } = setup();
    q.note('key', document.body);
    expect(q.busy()).toBe(false);
    q.note('key', document.createElement('textarea'));
    expect(await q.wait()).toBe(true);
    expect(at() - 100000).toBe(QUIET.TYPING_MS);
  });
  it('waits while the pointer is held down, while text is being selected and while the page moves', async () => {
    const { q, pass } = setup();
    q.note('press'); expect(q.busy()).toBe(true);
    q.note('release'); expect(q.busy()).toBe(false);
    q.note('selection'); expect(q.busy()).toBe(true); pass(QUIET.SELECTING_MS); expect(q.busy()).toBe(false);
    q.note('scroll'); expect(q.busy()).toBe(true); pass(QUIET.SCROLLING_MS); expect(q.busy()).toBe(false);
  });
  it('gives up when no pause comes', async () => {
    let t = 0;
    const field = document.createElement('input');
    const q = createQuietMoment({ now: () => t, wait: async (ms) => { t += ms; q.note('key', field); } });
    q.note('key', field);
    expect(await q.wait()).toBe(false);
    expect(t).toBe(QUIET.MAX_WAIT_MS);
  });
});
