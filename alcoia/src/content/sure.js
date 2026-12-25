/* sure.js: is this sign of struggle strong enough to interrupt for?
 *
 * Sure  -> a card, as always (the policy still decides whether now is the time).
 * Unsure -> a small mark beside the paragraph (margin-marks.js). Nothing pops up, and nothing is reported as difficulty
 *           unless the reader opens the mark: one slow paragraph has too many innocent causes to tell an instructor about.
 *
 * Unsure:
 *   - one scroll back to re-read, with nothing else behind it;
 *   - a slow paragraph followed only by a small scroll up (a wheel notch or two is often just finding your place);
 *   - a pace compared with a general reading speed, because this reader's own is not known yet.
 * A slow paragraph on its own never gets this far (signals/struggle-evidence-rule.js holds it) and is marked from there.
 * Everything else, a self-report above all, is sure. Provisional, like the thresholds behind it.
 */
import { STRUGGLE_EVIDENCE } from './signals/struggle-evidence-rule.js';

export const REPEAT_REREADS = 2;

export function isSure(state) {
  const sig = state?.signal;
  if (!sig || state.isSelfReported === true) return true;
  if (sig.type === 'regression' && sig.subtype !== 'slow_return') {
    return sig.sameIndexRereadCount >= REPEAT_REREADS || (Array.isArray(state.evidence) && state.evidence.length > 1);
  }
  if (sig.corroboratedBy === STRUGGLE_EVIDENCE.SLOW_THEN_SCROLLED_BACK) return false;
  if (sig.type === 'speed_mismatch' && sig.reliability?.basis === 'generic') return false;
  return true;
}
