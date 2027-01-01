import { describe, it, expect } from 'vitest';
import { signalName, createRecentSignals } from '../alcoia/src/content/signals/signal-names.js';
import { createInterventionPolicy } from '../alcoia/src/content/intervention-policy.js';

describe('what showed before a reader said they were stuck', () => {
  it('names real signs and nothing else', () => {
    expect(signalName({ type: 'speed_mismatch', subtype: 'too_slow' })).toBe('too_slow');
    expect(signalName({ type: 'regression' })).toBe('reread');
    expect(signalName({ type: 'scroll_jerk', subtype: 'smooth' })).toBeNull();
    expect(signalName({ type: 'response', correct: true })).toBeNull();
    expect(signalName({ type: 'self_report', subtype: 'confusion' })).toBeNull();
    expect(signalName(null)).toBeNull();
  });
  it('keeps the last minute, each sign once', () => {
    let t = 0;
    const r = createRecentSignals({ now: () => t });
    r.note([{ type: 'regression' }, { type: 'regression' }]);
    t = 50_000; r.note([{ type: 'backtrack' }]);
    expect(r.names()).toEqual(['reread', 'scrolled_back']);
    t = 70_000; expect(r.names()).toEqual(['scrolled_back']);
    t = 200_000; expect(r.names()).toEqual([]);
  });
  it('a sign that came before this reader\'s own reports is trusted a little more, never less', () => {
    const state = { label: 'struggling', confidence: 0.45, signal: { type: 'speed_mismatch', subtype: 'too_slow' } };
    const plain = createInterventionPolicy({ now: () => 1e6 });
    const taught = createInterventionPolicy({ now: () => 1e6 });
    taught.setAdaptation({ signals: { too_slow: 1.2 } });
    const low = state;
    expect(plain.evaluate(low).reason).toMatch(/below/);
    expect(taught.evaluate(low).reason).not.toMatch(/below/);
    taught.setAdaptation({ signals: { too_slow: 0.2 } });
    expect(taught.evaluate(low).reason).toBe(plain.evaluate(low).reason);
  });
});
