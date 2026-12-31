import { describe, it, expect } from 'vitest';
import { overlap, sameIdea, orderCandidates, compare } from '../alcoia/src/content/carousel-pick.js';

const energy1 = 'Mitochondria convert nutrients into adenosine triphosphate through oxidative phosphorylation across the inner membrane.';
const energy2 = 'Oxidative phosphorylation across the inner membrane produces most adenosine triphosphate in mitochondria.';
const press = 'Gutenberg introduced movable metal type, which made printing books practical across European cities.';
const policy = 'Personal data may be processed only where the data subject has given consent to the processing.';
const para = (i, text, hasEvidence = false) => ({ i, text, hasEvidence });

describe('carousel paragraph choice', () => {
  it('sees paragraphs about the same idea as alike and others as different', () => {
    expect(sameIdea(energy1, energy2)).toBe(true);
    expect(sameIdea(energy1, press)).toBe(false);
    expect(overlap('', energy1)).toBe(0);
  });

  it('spreads the picks across the stretch instead of taking the first ones', () => {
    const c = ['Telescopes reveal distant galaxies and nebulae.', 'Photosynthesis happens inside chloroplasts of leaves.', 'Covalent bonds share electron pairs between atoms.', 'Tectonic plates drift slowly over the mantle.', 'Aquifers store groundwater beneath porous rock.', 'Predators regulate herbivore populations in grasslands.', 'Vertebrates evolved backbones several hundred million years ago.', 'Lenses refract light toward a focal point.', 'Resonance amplifies vibrations inside hollow instruments.'].map((text, i) => para(i, text));
    const order = orderCandidates(c, 3).slice(0, 3).map((x) => x.i);
    expect(order).toEqual([1, 4, 7]);
  });

  it('skips a paragraph that repeats an idea already picked, taking the nearest different one', () => {
    const c = [para(0, press), para(1, energy1), para(2, energy2), para(3, policy), para(4, 'Standardised spellings emerged as publishers adopted common conventions.')];
    const picks = orderCandidates(c, 3).slice(0, 3).map((x) => x.i);
    expect(picks.includes(1) && picks.includes(2)).toBe(false);
  });

  it('prefers a paragraph nothing is known about over one the learner already has evidence on', () => {
    const c = [para(0, press, true), para(1, policy, false), para(2, 'Rainfall measurement requires calibrated gauges placed carefully.', true)];
    expect(orderCandidates(c, 1)[0].i).toBe(1);
  });

  it('returns every candidate, so one with no stored question just falls through', () => {
    const c = [para(0, press), para(1, policy), para(2, energy1), para(3, energy2)];
    expect(orderCandidates(c, 2)).toHaveLength(4);
    expect(orderCandidates([], 3)).toEqual([]);
    expect(orderCandidates([para(0, press)], 3)).toHaveLength(1);
  });

  it('the ideas the server names beat shared words; without them the words decide', () => {
    const item = (text, ideas) => ({ text, question: { ideas } });
    expect(compare(item(energy1, ['n1']), item(energy2, ['n2']))).toBe('different'); // alike in words, not in idea
    expect(compare(item(energy1, ['n1']), item(press, ['n1', 'n3']))).toBe('related');
    expect(compare(item(energy1, ['n1']), item(energy2, ['n1']))).toBe('repeat');
    expect(compare(item(energy1), item(energy2, ['n2']))).toBe('repeat');
  });
});
