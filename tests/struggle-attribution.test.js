// @vitest-environment jsdom
/* Which paragraph a struggle belongs to, how long it lasts, and what a card is about. Every case drives the real
 * orchestrator, tracker, state engine and policy with three paragraphs scrolled past a fixed reading line. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createOrchestrator } from '../alcoia/src/content/orchestrator.js';

const loadModule = (p) => import(/* @vite-ignore */ `../alcoia/${p}`);
const slow = (el) => ({ type: 'speed_mismatch', subtype: 'too_slow', el, text: el.innerText, actualWpm: 80, baselineWpm: 220, reliability: { basis: 'personal_z' } });

let ac;
beforeEach(() => { vi.stubGlobal('chrome', { storage: { local: { set: (_o, cb) => cb?.(), get: (_k, cb) => cb({}) } } }); });
afterEach(() => ac?.abort());

async function setup({ rule = false, monitor = {}, scrollRoot } = {}) {
  let offset = 0;
  let clock = 1000;
  const blocks = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((name, i) => ({
    el: { innerText: `${name} paragraph text`, getBoundingClientRect: () => ({ top: i * 400 - offset, bottom: i * 400 - offset + 380, height: 380 }) },
    words: 60, media: false,
  }));
  let current = null;
  const states = [];
  const host = {
    sessionTracker: { recordState: vi.fn(), recordSignal: vi.fn() }, log: vi.fn(),
    findParagraphAt: vi.fn(async () => null),
    getCurrentParagraph: () => current, setCurrentParagraph: (p) => { current = p; }, setPrevParagraphText: vi.fn(),
    setCogState: (l) => states.push(l),
    // what the state was when each paragraph was handed over as read
    onParagraphRead: vi.fn(() => {}), onStruggle: vi.fn(), onIntervention: vi.fn(async () => true),
    learnerEstimateFor: vi.fn(() => null), onUnsure: vi.fn(),
  };
  const next = [];
  const comprehensionMonitor = { enterParagraph: vi.fn(), leaveParagraph: vi.fn(() => next.shift() ?? null), onScroll: vi.fn(() => null), resetParagraph: vi.fn(), ...monitor };
  const orch = await createOrchestrator({
    loadModule, comprehensionMonitor, host, scrollRoot,
    settings: () => ({ assistantEnabled: true, comprehensionCheckEnabled: true, debugEnabled: false }),
    paragraphTrackerOpts: { blockSource: () => blocks, viewportHeight: () => 800, readingLine: 0.1, now: () => clock },
    evidenceRuleOpts: { enabled: rule },
  });
  ac = new AbortController();
  orch.installListeners(ac.signal);
  orch.primeParagraph();
  const go = (i, ms = 20000) => { offset = i * 400; clock += ms; orch.syncParagraph(); };
  return { orch, host, blocks, go, next, states, monitor: comprehensionMonitor };
}

describe('a struggle belongs to the paragraph it happened on', () => {
  it('leaving a slow paragraph reports THAT paragraph and asks about it, not the one just entered', async () => {
    const { host, blocks, go, next } = await setup();
    next.push(slow(blocks[0].el));
    go(1);
    expect(host.onStruggle).toHaveBeenCalledWith('Alpha paragraph text', 0, null, null);
    await vi.waitFor(() => expect(host.onIntervention).toHaveBeenCalled());
    const [, , target, index] = host.onIntervention.mock.calls[0];
    expect(target).toBe(blocks[0].el);
    expect(index).toBe(0);
    expect(host.learnerEstimateFor).toHaveBeenCalledWith(blocks[0].el);
  });

  it('a confirmed re-read is about the paragraph that was re-read', async () => {
    const { host, blocks, orch } = await setup();
    orch.pumpSignals({ type: 'regression', subtype: 'return', distance: 2, sameIndexRereadCount: 2, el: blocks[2].el });
    expect(host.onStruggle).toHaveBeenCalledWith('Charlie paragraph text', 2, 'confusion', false);
  });

  it('a self-report still means the paragraph being read', async () => {
    const { host, go, orch } = await setup();
    go(1);
    orch.pumpSignals({ type: 'self_report', subtype: 'confusion' });
    expect(host.onStruggle).toHaveBeenCalledWith('Bravo paragraph text', 1, 'confusion', true);
  });

  it('every paragraph in a hard stretch is reported, not only the first', async () => {
    const { host, blocks, go, next } = await setup();
    next.push(slow(blocks[0].el), slow(blocks[1].el), slow(blocks[2].el));
    go(1); go(2); go(3);
    expect(host.onStruggle.mock.calls.map((c) => c[1])).toEqual([0, 1, 2]);
  });
});

describe('help comes before a routine check', () => {
  it('a hard paragraph is known to be hard before it is handed over as read', async () => {
    const { host, blocks, go, next, states } = await setup();
    next.push(slow(blocks[0].el));
    let atRead = null;
    host.onParagraphRead.mockImplementation(() => { atRead = states.at(-1); });
    go(1);
    expect(atRead).toBe('struggling');
    expect(host.onStruggle.mock.invocationCallOrder[0]).toBeLessThan(host.onParagraphRead.mock.invocationCallOrder[0]);
  });
});

describe('a struggle ends', () => {
  it('once another paragraph has been read without trouble, and before that paragraph is handed over as read', async () => {
    const { host, blocks, go, next, orch, states } = await setup();
    next.push(slow(blocks[0].el));
    go(1);
    expect(orch.getState().label).toBe('struggling');
    let atRead = null;
    host.onParagraphRead.mockImplementation(() => { atRead = states.at(-1); });
    go(2);
    expect(orch.getState().label).toBe('unknown');
    expect(atRead).toBe('unknown');
  });

  it('leaving the paragraph the reader asked for help on does not end it by itself', async () => {
    const { go, orch } = await setup();
    go(1);
    orch.pumpSignals({ type: 'self_report', subtype: 'overload' });
    go(2);
    expect(orch.getState().label).toBe('struggling');
    go(3);
    expect(orch.getState().label).toBe('unknown');
  });
});

describe('scrolling past a paragraph', () => {
  it('does not end a struggle: it was not read', async () => {
    const { blocks, go, next, orch } = await setup();
    next.push(slow(blocks[0].el));
    go(1); go(2, 500);
    expect(orch.getState().label).toBe('struggling');
  });
});

describe('a wrong answer', () => {
  it('is not filed as a struggle on whatever paragraph is in view, opens no second card and leaves the reading state alone', async () => {
    const { host, go, orch, states } = await setup();
    go(1);
    const before = states.length;
    orch.pumpSignals({ type: 'response', subtype: 'incorrect', correct: false, paragraphIndex: 0 });
    await new Promise((r) => setTimeout(r, 10));
    expect(host.onStruggle).not.toHaveBeenCalled();
    expect(host.onIntervention).not.toHaveBeenCalled();
    expect(states.length).toBe(before);
  });
});

describe('scrolling back a little', () => {
  it('is not a struggle on its own', async () => {
    const { host, orch } = await setup({ rule: true });
    orch.pumpSignals({ type: 'backtrack', backtrackPx: 200 });
    expect(host.onStruggle).not.toHaveBeenCalled();
    expect(orch.getState().label).toBe('unknown');
  });

  it('after a slow paragraph is still only a maybe: a mark, no card, nothing reported', async () => {
    const { host, blocks, go, next, orch } = await setup({ rule: true });
    next.push(slow(blocks[0].el));
    go(1);
    expect(host.onStruggle).not.toHaveBeenCalled();
    orch.pumpSignals({ type: 'backtrack', backtrackPx: 200 });
    expect(host.onUnsure).toHaveBeenCalledWith(blocks[0].el, 0);
    expect(host.onStruggle).not.toHaveBeenCalled();
    expect(host.onIntervention).not.toHaveBeenCalled();
  });
});

describe('full screen', () => {
  it('gives the monitor the position of the box that scrolls, and the paragraphs being tracked', async () => {
    const box = document.createElement('div');
    document.body.appendChild(box);
    const { monitor, blocks } = await setup({ scrollRoot: () => box });
    box.scrollTop = 640;
    box.dispatchEvent(new Event('scroll'));
    const [y, getBlocks] = monitor.onScroll.mock.calls.at(-1);
    expect(y).toBe(640);
    expect(getBlocks().map((b) => b.el)).toEqual(blocks.map((b) => b.el));
    box.remove();
  });
});

describe('waiting for a pause', () => {
  it('hears typing in the page and waits for it to stop', async () => {
    const { orch } = await setup();
    expect(await orch.waitForQuiet()).toBe(true);
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    let done = false;
    orch.waitForQuiet().then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    field.remove();
  });
});

describe('sure gets a card, unsure gets a mark', () => {
  it('one slow paragraph with nothing behind it is marked and never reported', async () => {
    const { host, blocks, go, next, orch } = await setup({ rule: true });
    next.push(slow(blocks[0].el));
    go(1);
    expect(host.onUnsure).toHaveBeenCalledWith(blocks[0].el, 0);
    expect(host.onStruggle).not.toHaveBeenCalled();
    expect(orch.getState().label).toBe('unknown');
  });

  it('a second slow paragraph makes it sure: that one gets the card', async () => {
    const { host, blocks, go, next } = await setup({ rule: true });
    next.push(slow(blocks[0].el)); go(1);
    next.push(slow(blocks[1].el)); go(2);
    expect(host.onStruggle).toHaveBeenCalledWith('Bravo paragraph text', 1, null, null);
    await vi.waitFor(() => expect(host.onIntervention).toHaveBeenCalledTimes(1));
    expect(host.onUnsure).toHaveBeenCalledTimes(1);
  });

  it('going back once is a mark; going back to the same paragraph again is a card', async () => {
    const { host, blocks, orch } = await setup();
    const reread = (n) => ({ type: 'regression', subtype: 'reread', el: blocks[0].el, text: 'Alpha paragraph text', sameIndexRereadCount: n });
    orch.pumpSignals(reread(1));
    expect(host.onUnsure).toHaveBeenCalledWith(blocks[0].el, 0);
    expect(host.onStruggle).not.toHaveBeenCalled();
    orch.pumpSignals(reread(2));
    await vi.waitFor(() => expect(host.onIntervention).toHaveBeenCalled());
    expect(host.onStruggle).toHaveBeenCalled();
  });

  it('a pace compared only with a general speed is not sure', async () => {
    const { host, blocks, go, next } = await setup();
    next.push({ ...slow(blocks[0].el), reliability: { basis: 'generic' } });
    go(1);
    expect(host.onUnsure).toHaveBeenCalled();
    expect(host.onStruggle).not.toHaveBeenCalled();
  });

  it('sure, but too soon after the last card: the help waits as a mark, already counted', async () => {
    const { host, blocks, go, next } = await setup();
    next.push(slow(blocks[0].el)); go(1);
    await vi.waitFor(() => expect(host.onIntervention).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    go(2);
    next.push(slow(blocks[2].el)); go(3);
    await vi.waitFor(() => expect(host.onUnsure).toHaveBeenCalledWith(blocks[2].el, 2, { reported: true }));
    expect(host.onIntervention).toHaveBeenCalledTimes(1);
  });
});
