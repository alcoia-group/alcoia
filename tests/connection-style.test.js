import { describe, it, expect } from 'vitest';
import { chooseStyle, styleNamesFor, STYLE_NAMES } from '../alcoia/src/shared/explanation-style.js';

describe('everyday-example layout is offered only behind its switch', () => {
  const list = [{ style: 'connection', n: 9, trials: 9, rate: 0.9 }, { style: 'analogy', n: 3, trials: 3, rate: 0.5 }];
  it('is never chosen with the switch off, even when the profile ranks it first', () => {
    const names = styleNamesFor({ CONNECTION_EXAMPLES: false });
    for (let i = 0; i < 20; i += 1) expect(chooseStyle(list, () => i / 20, { names })).not.toBe('connection');
    expect(chooseStyle(list, () => 0.9)).toBe('analogy');
  });
  it('can be chosen with the switch on', () => {
    expect(chooseStyle(list, () => 0.9, { names: styleNamesFor({ CONNECTION_EXAMPLES: true }) })).toBe('connection');
    expect(styleNamesFor(undefined)).toBe(STYLE_NAMES);
  });
});
