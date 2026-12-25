import { describe, it, expect } from 'vitest';
import { growthLine, plantOf, PLANTS } from '../alcoia/src/shared/plants.js';
import { t, UI_LANGS } from '../alcoia/src/shared/i18n.js';

const line = (g, lang = 'en') => growthLine(g, t, lang);

describe('the line under an answer', () => {
  it('names the plant before and after', () => {
    expect(line({ idea: 'Price elasticity', from: 1, stage: 2 })).toBe('Price elasticity grew: Seed to Sprout.');
    expect(line({ idea: 'Price elasticity', from: 0, stage: 2 })).toBe('Price elasticity grew: Sprout.');
    expect(line({ idea: 'Price elasticity', from: 0, stage: 1 })).toBe('Price elasticity: a seed. It grows when you answer on your own.');
  });
  it('says a smaller step without a number', () => {
    expect(line({ idea: 'Demand', from: 2, stage: 2 })).toBe('Demand grew a little (Sprout).');
    for (let s = 1; s <= 5; s += 1) for (const from of [0, s]) expect(line({ idea: 'Demand', from, stage: s })).not.toMatch(/[0-9%]/);
  });
  it('says nothing without a real stage', () => {
    for (const g of [null, undefined, {}, { stage: 0 }, { stage: 9 }]) expect(line(g)).toBeNull();
    expect(plantOf(6)).toBeNull();
    expect(PLANTS).toHaveLength(5);
  });
  it('has words in every language', () => {
    for (const l of UI_LANGS) expect(line({ idea: 'X', from: 1, stage: 2 }, l)).toMatch(/X/);
  });
});
