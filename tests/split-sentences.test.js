import { describe, expect, it } from 'vitest';
import { splitSentences } from '../alcoia/src/content/key-terms.js';

describe('splitSentences', () => {
  it('does not end a sentence at a decimal point', () => {
    expect(splitSentences('The correlation is 0.5 here. It was 2. Then it fell.')).toEqual(['The correlation is 0.5 here.', 'It was 2.', 'Then it fell.']);
  });
});
