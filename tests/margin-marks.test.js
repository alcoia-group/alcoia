// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMarginMarks, markPosition, MAX_MARKS } from '../alcoia/src/content/margin-marks.js';

const rect = (r) => ({ width: r.right - r.left, height: r.bottom - r.top, ...r });

describe('where a mark goes', () => {
  it('takes the left margin, then the right one, then the end of the paragraph', () => {
    expect(markPosition(rect({ left: 200, right: 800, top: 100, bottom: 180 }), 1000, 700)).toEqual({ x: 168, y: 102, side: 'left' });
    expect(markPosition(rect({ left: 10, right: 800, top: 100, bottom: 180 }), 1000, 700).side).toBe('right');
    expect(markPosition(rect({ left: 16, right: 374, top: 100, bottom: 180 }), 390, 700)).toEqual({ x: 350, y: 176, side: 'end' });
  });
  it('is not drawn off screen, or for a paragraph that is not laid out', () => {
    expect(markPosition(rect({ left: 200, right: 800, top: -40, bottom: 60 }), 1000, 700)).toBeNull();
    expect(markPosition(rect({ left: 0, right: 0, top: 0, bottom: 0 }), 1000, 700)).toBeNull();
  });
});

describe('marks on a page', () => {
  let made;
  let el;
  beforeEach(() => { document.body.innerHTML = ''; made = []; el = () => { const p = document.createElement('p'); p.textContent = 'text'; p.getBoundingClientRect = () => rect({ left: 200, right: 800, top: 100, bottom: 180 }); document.body.appendChild(p); return p; }; });
  const createLayer = () => { const host = document.createElement('div'); host.setAttribute('data-alcoia-host', 'true'); document.body.appendChild(host); const l = { host, shadow: host.attachShadow({ mode: 'open' }) }; made.push(l); return l; };
  const make = (over = {}) => createMarginMarks({ createLayer, onOpen: vi.fn(async () => true), words: { help: 'Help', first: 'What this is' }, ...over });
  const buttons = () => [...(made.at(-1)?.shadow.querySelectorAll('.sra-mark') ?? [])];
  let m;
  afterEach(() => m?.clear());

  it('opens on a click, brings the help once, and goes away', async () => {
    const onOpen = vi.fn(async () => true);
    m = make({ onOpen });
    m.add('a', el(), { n: 1 });
    const b = buttons()[0];
    expect(b.getAttribute('aria-label')).toBe('Help');
    b.click(); b.click();
    await vi.waitFor(() => expect(m.size()).toBe(0));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(m.add('a', el(), {})).toBe(false); // never twice for one paragraph
    expect(made.at(-1).host.isConnected).toBe(false); // nothing left behind
  });

  it('may stand there again after help that settled nothing, without explaining itself again', async () => {
    const explainOnce = vi.fn(async () => true);
    m = make({ explainOnce });
    const p = el();
    m.add('a', p, {}); m.remove('a');
    expect(m.add('a', p, {})).toBe(false);
    explainOnce.mockClear();
    expect(m.add('a', p, {}, { again: true, quiet: true })).toBe(true);
    expect(explainOnce).not.toHaveBeenCalled();
    expect(m.add('a', p, {}, { again: true, quiet: true })).toBe(false); // one at a time
  });

  it('stays, ready to try again, when no help could be made', async () => {
    m = make({ onOpen: vi.fn(async () => false) });
    m.add('a', el(), {});
    const b = buttons()[0];
    b.click();
    await vi.waitFor(() => expect(b.hasAttribute('aria-busy')).toBe(false));
    expect(m.has('a')).toBe(true);
  });

  it('keeps to the limit by letting the oldest go', () => {
    m = make();
    for (let i = 0; i < MAX_MARKS + 3; i += 1) m.add(`p${i}`, el(), {});
    expect(m.size()).toBe(MAX_MARKS);
    expect(m.has('p0')).toBe(false);
    expect(m.has(`p${MAX_MARKS + 2}`)).toBe(true);
  });

  it('says what a mark is once, and a click closes that', async () => {
    let first = true;
    m = make({ explainOnce: async () => { const f = first; first = false; return f; } });
    m.add('a', el(), {});
    m.add('b', el(), {});
    await vi.waitFor(() => expect(made.at(-1).shadow.querySelectorAll('.sra-mark-note')).toHaveLength(1));
    made.at(-1).shadow.querySelector('.sra-mark-note').click();
    expect(made.at(-1).shadow.querySelector('.sra-mark-note')).toBeNull();
    expect(m.size()).toBe(2);
  });

  it('hides under a bar that stays on top of the page, and goes when its paragraph leaves the page', () => {
    const bar = document.createElement('div'); bar.style.position = 'sticky'; document.body.appendChild(bar);
    document.elementFromPoint = () => bar;
    m = make();
    const p = el();
    m.add('a', p, {});
    expect(buttons()[0].hidden).toBe(true);
    document.elementFromPoint = () => p;
    m.place();
    expect(buttons()[0].hidden).toBe(false);
    p.remove();
    m.place();
    expect(m.size()).toBe(0);
    delete document.elementFromPoint;
  });
});
