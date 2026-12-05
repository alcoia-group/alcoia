import { describe, it, expect } from 'vitest';
import { createInterventionPolicy } from '../alcoia/src/content/intervention-policy.js';

const probe = (p, k = 'k') => p.evaluateRetentionCandidate({ paragraphKey: k, questionCardVisible: false, kind: 'probe' });

describe('scheduled checks keep their own back-off', () => {
  it('detector cards turned away do not stop or space the checks', () => {
    const p = createInterventionPolicy({});
    for (let i = 0; i < 4; i++) p.recordDismissal();
    expect(p.stats().quietStage).toBe(2);
    expect(probe(p).allow).toBe(true);
  });
  it('closed checks do not reduce detector cards', () => {
    const p = createInterventionPolicy({});
    p.recordCheckDismissal(); p.recordCheckDismissal();
    expect(p.stats().quietStage).toBe(0);
    expect(p.stats().consecutiveDismissals).toBe(0);
  });
  it('checks reduce, then stop, after the reader turns them away', () => {
    const p = createInterventionPolicy({});
    const r = [1, 2, 3, 4].map(() => p.recordCheckDismissal());
    expect(r).toEqual([null, 'reduced', 'stopped', null]);
    expect(p.stats().checkStage).toBe(2);
    expect(probe(p).allow).toBe(false);
  });
  it('answering a check resets only the checks run', () => {
    const p = createInterventionPolicy({});
    p.recordDismissal(); p.recordCheckDismissal();
    p.recordAnswered(true, { check: true });
    expect(p.stats().consecutiveDismissals).toBe(1);
  });
  it('an explicit snooze that ended in no more cards stops checks too', () => {
    const p = createInterventionPolicy({});
    p.recordSnooze(); p.recordSnooze();
    expect(p.stats().snoozeStopped).toBe(true);
    expect(probe(p).allow).toBe(false);
  });
  it('the detector is still stopped by its own closes', () => {
    const p = createInterventionPolicy({});
    for (let i = 0; i < 4; i++) p.recordDismissal();
    const d = p.evaluate({ label: 'struggling', confidence: 0.95, signal: {} });
    expect(d.allow).toBe(false);
  });
});
