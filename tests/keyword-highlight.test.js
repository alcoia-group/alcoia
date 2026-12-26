import { describe, it, expect } from 'vitest';
import { wrapTerms, renderHighlightedExplanation, rememberCues, cuesOf } from '../alcoia/src/content/keyword-highlight.js';

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const count = (html) => (html.match(/<span class="sra-term">/g) || []).length;

describe('wrapTerms', () => {
  it('marks a whole phrase once, in the text\'s own case', () => {
    expect(wrapTerms('Depends on where you start. It depends on where you start.', ['depends on where you start']))
      .toBe('<span class="sra-term">Depends on where you start</span>. It depends on where you start.');
  });
  it('respects word edges, in any alphabet', () => {
    expect(wrapTerms('the measurements were off', ['the measurement'])).toBe('the measurements were off');
    expect(count(wrapTerms('la même élasticité partout', ['même élasticité']))).toBe(1);
    expect(count(wrapTerms('结果取决于起点。', ['取决于起点']))).toBe(1);
  });
  it('never marks inside its own markup', () => {
    expect(count(wrapTerms('a span class of goods and other goods', ['span class', 'other goods']))).toBe(2);
  });
});

describe('renderHighlightedExplanation', () => {
  const TEXT = 'Percentage change depends on where you start, because each direction divides by a different price.';
  it('marks the phrases that came with the explanation', () => {
    expect(renderHighlightedExplanation(TEXT, esc, ['depends on where you start'])).toContain('<span class="sra-term">depends on where you start</span>');
  });
  it('marks nothing, rather than guess, when none came', () => {
    expect(renderHighlightedExplanation(TEXT, esc)).toBe(TEXT);
    expect(renderHighlightedExplanation(TEXT, esc, [])).toBe(TEXT);
  });
  it('uses the phrases kept for a text, at most three', () => {
    rememberCues(TEXT, { cues: ['Percentage change', 'where you start', 'each direction', 'a different price', 7], passageCues: null });
    expect(count(renderHighlightedExplanation(TEXT, esc))).toBe(3);
    expect(cuesOf('never seen')).toEqual({ cues: [], passageCues: [] });
  });
  it('never lets text or a phrase introduce markup', () => {
    const html = renderHighlightedExplanation('<b>x</b> the buyer\'s first price', esc, ['<b>x</b> the', "buyer's first price"]);
    expect(html).not.toContain('<b>');
    expect(html).toContain('<span class="sra-term">buyer&#39;s first price</span>');
  });
});
