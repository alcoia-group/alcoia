/* signal-names.js: one plain name per reading signal, and which of them showed in the last minute.
 *
 * A reader who says "I'm stuck" is the best evidence there is of what real trouble looked like just before. The names go
 * with that report as counts (shared/policy-profile.js for this reader, shared/pool-counters.js for everyone, anonymously),
 * so the rules can be corrected with what readers said and not with guesses. Names only: no passage, no time, no order.
 * The list is the server's (alcoiaServer src/pool/counters.js, REPORT_SIGNALS): change both. */
export const WINDOW_MS = 60_000;

export function signalName(sig) {
  switch (sig?.type) {
    case 'speed_mismatch': return sig.subtype === 'too_slow' ? 'too_slow' : sig.subtype === 'too_fast' ? 'too_fast' : null;
    case 'regression': return 'reread';
    case 'backtrack': return 'scrolled_back';
    case 'scroll_jerk': return sig.subtype === 'hunting' ? 'scrolled_back' : null;
    case 'cursor_kinematics': return sig.initiationDelayMs != null ? 'paused' : 'pointer';
    case 'selection':
    case 'copy': return 'selected';
    case 'response': return sig.correct === false ? 'wrong_answer' : null;
    default: return null; // a self-report, being away, and plain measurements are not signs of anything
  }
}

export function createRecentSignals({ now = () => Date.now(), windowMs = WINDOW_MS } = {}) {
  const last = new Map(); // name -> when it last showed
  return {
    note(signals) { for (const s of signals || []) { const n = signalName(s); if (n) last.set(n, now()); } },
    names() { const t = now(); return [...last].filter(([, at]) => t - at <= windowMs).map(([n]) => n); },
    clear() { last.clear(); },
  };
}
