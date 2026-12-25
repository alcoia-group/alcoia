/* state-engine.js — single reading-state estimate for alcoia
 *
 * Replaces the two independent pipelines that used to each fire their own
 * popups: comprehension-monitor (signals) and a webcam gaze classifier.
 * The gaze classifier is gone — see the project notes' migration note — so
 * signals are now the only input, and this module's job is narrower than
 * its name once implied: turn a batch of reading signals into one state
 * estimate, applying corroboration between signals of that one kind.
 *
 * `unknown` is the default and a correct, common answer. The engine never
 * substitutes a plausible-looking state for missing data.
 */

/* ABSENT existed here until the intelligence-architecture audit confirmed
 * nothing ever produced it, and it was removed rather than kept as an
 * unreachable placeholder. AWAY is its replacement, added together with the
 * real detector that backs it (signals/away-detector.js: the tab hidden or
 * the window unfocused with no input, or a long stretch with no input).
 *
 * AWAY says the reader is not at the page. It is not a reading state, never a
 * struggle signal, and never earns an interruption: people step away for
 * innocent reasons. Its only effects are that dwell and pace timers do not
 * count the time away and that nothing is shown while it lasts.
 *
 * DRIFTING stays. It is real and reachable today, but only through the
 * explicit self-report "not interested / lost focus" path below (see
 * SELF_REPORT.DISENGAGED) — there is no passive drifting detector. The
 * `isSelfReported` field on the object `update()` returns is what lets a
 * caller tell that apart from an inferred state; do not read the mere
 * presence of DRIFTING as evidence that a passive signal detects it. */
export const STATES = Object.freeze({
  ON_PACE:    'on_pace',
  SKIMMING:   'skimming',
  STRUGGLING: 'struggling',
  DRIFTING:   'drifting',
  AWAY:       'away',
  UNKNOWN:    'unknown',
});

/* Item 13a: struggling is not one thing. The "alcoia Evidence Base" research
 * artifact's confusion/overload/boredom section is explicit that these
 * demand OPPOSITE instructional responses — productive confusion should be
 * preserved and worked through, overload should be reduced (segment,
 * simplify, strip extraneous load), and disengagement needs re-engagement,
 * not more of the same question — and that "behavioral separation is hard":
 * both confusion and overload can produce identical slow reading,
 * regressions and long dwell, so "the most reliable disambiguator available
 * to a browser tool is a lightweight probe... a one-tap self-report."
 *
 * `substate` is purely additive — it exists ONLY alongside the unchanged
 * top-level `label`, never replacing or narrowing it. Every existing
 * consumer (intervention-policy.js's STATE_ACTIONS, reading-map, the
 * receipt, diagnostics, the CSS hue tokens) branches on `label` alone and
 * needs no change; `substate` is new surface for the intervention layer to
 * read if it chooses to, nothing more. */
export const SUBSTATES = Object.freeze({
  CONFUSION: 'confusion',
  OVERLOAD:  'overload',
  UNCLEAR:   'unclear',
});

/* The self-report vocabulary is deliberately WIDER than SUBSTATES above —
 * it also covers the disengagement case the same research section
 * describes ("boredom/disengagement" as the third state on this spectrum,
 * needing re-engagement rather than a load reduction or a Socratic prompt).
 * Disengagement is not a `struggling` substate at all — a reader who says
 * "not interested / lost focus" is telling the system it misjudged the
 * PRIMARY state, not just the substate, so that report resolves to
 * STATES.DRIFTING (unchanged, pre-existing top-level state) rather than to
 * a fourth substate value nothing above declares. */
export const SELF_REPORT = Object.freeze({
  CONFUSION:    'confusion',
  OVERLOAD:     'overload',
  DISENGAGED:   'disengaged',
});

function clamp01(n) { return n < 0 ? 0 : n > 1 ? 1 : n; }

/* Base confidence per reading signal. These are deliberately not 1.0:
 * a speed measurement is evidence, not proof, and the number is shown to
 * nobody as an accuracy claim. */
/* Reader responses sit above every other signal. Everything else infers
 * comprehension from behaviour; an answer observes it. These confidences are
 * deliberately higher than anything a signal can produce, so that when a
 * reader answers, their answer decides the state. */
const RESPONSE_CONFIDENCE = Object.freeze({
  incorrect: 0.95,
  correct:   0.90,
});

/* A self-report is the reader directly telling the system what is
 * happening, not the system inferring it — the highest-confidence evidence
 * this engine can ever receive, deliberately set above every inferred
 * confidence including RESPONSE_CONFIDENCE.incorrect (0.95) so it always
 * wins strongestAssertion() against anything else batched in the same
 * update() call, and immediately overrides whatever substate would
 * otherwise have been inferred. */
const SELF_REPORT_CONFIDENCE = 1.0;

/* Away is measured directly from visibility, focus and input, not inferred
 * from behaviour. While it lasts it must win over any reading signal that
 * happens to be batched with it. */
const AWAY_CONFIDENCE = 0.97;

/* Item 43: grading authority degrades as the difficulty ladder climbs.
 * recognition is deterministic (unchanged, uses RESPONSE_CONFIDENCE above).
 * free_recall and scenario are graded by a model instead — an LLM's
 * judgement must never outrank the client's own deterministic measurement,
 * so a model verdict is capped well below RESPONSE_CONFIDENCE at every
 * level, enforced HERE rather than trusted from whatever produced the
 * signal (see fromSignal() below, which reads sig.gradingMethod/sig.level
 * and never a caller-supplied confidence number). scenario's answer is
 * legitimately outside the passage, so its judgement is the least
 * trustworthy of the two graded levels and sits below free_recall, which at
 * least has the span to compare against. Mirrors (and must stay in sync
 * with) tests/contract/grading.js's own GRADING_CONFIDENCE — that file
 * documents the contract, this one is what actually gets applied. */
const MODEL_RESPONSE_CONFIDENCE = Object.freeze({
  free_recall: 0.75,
  scenario:    0.55,
});

const SIGNAL_CONFIDENCE = Object.freeze({
  too_slow:     0.70,
  too_fast:     0.55,
  backtrack:    0.60,
  idle:         0.50,
  fast_return:  0.72,   // returned mid-thought — still in trouble
  return:       0.58,
  slow_return:  0.40,   // deliberate consolidation; not a problem to solve
  blur_return:  0.68,
});

/* Signals that may only raise confidence in a state something else asserted.
 * A reader selecting text is doing something deliberate, but people select to
 * quote and highlight as well as when stuck, and the extension already opens a
 * summary on selection — asserting on it too would interrupt twice for one
 * action. */
const CORROBORATING_TYPES = Object.freeze([
  'selection', 'copy', 'scroll_jerk', 'progression', 'cursor_kinematics',
]);

const CORROBORATION = Object.freeze({
  selection:   { states: [STATES.STRUGGLING], bonus: 0.10, evidence: 'You selected part of this passage' },
  copy:        { states: [STATES.STRUGGLING], bonus: 0.12, evidence: 'You copied a phrase from it' },
  scroll_jerk: { states: [STATES.SKIMMING, STATES.STRUGGLING], bonus: 0.08, evidence: 'Your scrolling became uneven here' },
  progression: { states: [STATES.SKIMMING], bonus: 0.08, evidence: 'You have been moving evenly and quickly through the page' },
  // "Wandering minds, wandering mice" (Computers in Human Behavior, 2020):
  // axis-flip frequency and slow response initiation are a mind-wandering
  // signature, not a confusion or overload one — see cursor-tracking.js's
  // own header. Struggling only; the CORROBORATION_GUARD below additionally
  // refuses to fire on a proposal already headed for confusion or overload,
  // so this signal only ever corroborates the 'unclear' substate.
  cursor_kinematics: { states: [STATES.STRUGGLING], bonus: 0.08, evidence: 'Your mouse paused and changed direction a lot around here' },
});

/* Extra conditions before a corroborating signal counts. Without these,
 * "your scrolling became uneven" would be attached to perfectly smooth
 * scrolling, which is worse than saying nothing. Guards receive the
 * proposal too, not just the signal — cursor_kinematics is the first one
 * that needs it, to stay out of confusion/overload's way. */
const CORROBORATION_GUARD = Object.freeze({
  scroll_jerk: (sig) => sig.subtype === 'hunting',
  progression: (sig) => sig.subtype === 'skimming',
  cursor_kinematics: (sig, proposal) => {
    if (sig.subtype !== 'mind_wandering') return false;
    // Self-report ground truth (confusion/overload) — never touch it.
    if (proposal.substate) return false;
    // A substateHint (item 13c's propositional density, today) already
    // clearing the bar for confusion/overload — mind-wandering kinematics
    // are a disengagement signature, not evidence for either, so this
    // signal must not attach itself to that proposal at all.
    const hint = proposal.substateHint;
    if (hint && (hint.label === SUBSTATES.CONFUSION || hint.label === SUBSTATES.OVERLOAD)
      && hint.confidence >= SUBSTATE_CONFIDENCE_THRESHOLD) return false;
    return true;
  },
});

function describeTooSlow(sig) {
  if (sig.baselineWpm && sig.actualWpm) {
    const factor = (sig.baselineWpm / sig.actualWpm).toFixed(1);
    return `You read this ${factor}x slower than your usual pace`;
  }
  return 'You slowed down a lot here';
}

function describeTooFast(sig) {
  const grade = sig.readability && sig.readability.grade;
  if (grade === 'very_difficult' || grade === 'difficult') {
    return 'You moved through a dense paragraph quickly';
  }
  return 'You moved through this quickly';
}

/* Turn a comprehension-monitor signal into a state proposal. */
function fromSignal(sig) {
  if (!sig || !sig.type) return null;

  /* Ground truth. A wrong answer is a reader failing to retrieve something
   * they have just read — not an inference about it. A correct answer says
   * the reading that triggered the question was fine, and is exactly as
   * informative; it resolves to on_pace, which earns no interruption and
   * stops the system pressing.
   *
   * Item 43: sig.gradingMethod distinguishes a deterministic verdict
   * (recognition — client-side index comparison, RESPONSE_CONFIDENCE) from
   * a model-graded one (free_recall/scenario — MODEL_RESPONSE_CONFIDENCE,
   * always lower). A signal that never says gradingMethod is treated as
   * deterministic — every response-signal record made before this item
   * looked like that, and still does. */
  /* Passive absence (signals/away-detector.js). Not a reading state and not
   * evidence about comprehension: the reader is simply not at the page. */
  if (sig.type === 'away') {
    return {
      label: STATES.AWAY,
      confidence: AWAY_CONFIDENCE,
      evidence: ['You were away from the page'],
      signal: sig,
    };
  }

  if (sig.type === 'response') {
    const isModelGraded = sig.gradingMethod === 'model';

    // Belt-and-suspenders: scenario must never assert "wrong" on model
    // judgement alone (a false correction there is worse than a missed one,
    // and it is unrecoverable — the reader stops trusting the system).
    // tests/contract/grading.js's validateGradingResponse() already refuses
    // to produce this combination, but the cost of a false "wrong" here is
    // high enough that this file does not rely solely on the caller having
    // upheld that upstream — a scenario-level 'incorrect' signal, however it
    // arrived, asserts nothing rather than STRUGGLING.
    if (sig.subtype === 'incorrect' && sig.level === 'scenario') return null;

    if (sig.subtype === 'incorrect') {
      return {
        label: STATES.STRUGGLING,
        confidence: isModelGraded
          ? (MODEL_RESPONSE_CONFIDENCE[sig.level] ?? MODEL_RESPONSE_CONFIDENCE.free_recall)
          : RESPONSE_CONFIDENCE.incorrect,
        evidence: [isModelGraded
          ? 'The grader thinks that answer misses something in the passage'
          : 'You picked a different answer to the one in the passage'],
        signal: sig,
      };
    }
    if (sig.subtype === 'correct') {
      return {
        label: STATES.ON_PACE,
        confidence: isModelGraded
          ? (MODEL_RESPONSE_CONFIDENCE[sig.level] ?? MODEL_RESPONSE_CONFIDENCE.free_recall)
          : RESPONSE_CONFIDENCE.correct,
        evidence: [isModelGraded ? 'The grader thinks that answer is right' : 'You answered that correctly'],
        signal: sig,
      };
    }
    // Dismissed without answering (asserts nothing — the reader's right);
    // 'unknown' (the grader could not decide — unknown never interrupts,
    // invariants 5/9); or 'ungraded' (adversarial — the system responds, it
    // does not mark). None of these assert anything about comprehension.
    return null;
  }

  /* Item 13a: the self-report signal — see SELF_REPORT_CONFIDENCE's own
   * comment for why this always outranks everything else. confusion/
   * overload confirm STRUGGLING (unchanged top-level label) and set the
   * substate directly, bypassing classifySubstate()'s inference entirely —
   * a `substate` set here on the returned proposal is honoured as-is by
   * update() below. disengaged resolves to STATES.DRIFTING instead: the
   * reader is saying the system misjudged the PRIMARY state, not merely
   * the substate of a correctly-identified struggle. */
  if (sig.type === 'self_report') {
    if (sig.subtype === SELF_REPORT.CONFUSION) {
      return {
        label: STATES.STRUGGLING,
        substate: SUBSTATES.CONFUSION,
        confidence: SELF_REPORT_CONFIDENCE,
        evidence: ["You said you're stuck or don't get it"],
        signal: sig,
      };
    }
    if (sig.subtype === SELF_REPORT.OVERLOAD) {
      return {
        label: STATES.STRUGGLING,
        substate: SUBSTATES.OVERLOAD,
        confidence: SELF_REPORT_CONFIDENCE,
        evidence: ["You said it's too much at once"],
        signal: sig,
      };
    }
    if (sig.subtype === SELF_REPORT.DISENGAGED) {
      return {
        label: STATES.DRIFTING,
        substate: null,
        confidence: SELF_REPORT_CONFIDENCE,
        evidence: ["You said you're not interested or lost focus"],
        signal: sig,
      };
    }
    return null;
  }

  if (sig.type === 'speed_mismatch' && sig.subtype === 'too_slow') {
    const proposal = {
      label: STATES.STRUGGLING,
      confidence: SIGNAL_CONFIDENCE.too_slow,
      evidence: [describeTooSlow(sig)],
      signal: sig,
    };
    // Item 13c: propositional density is real, independent evidence for
    // OVERLOAD specifically — CLT's own distinction (Sweller): intrinsic
    // load comes from element interactivity, not from syntax, so this is
    // deliberately read regardless of how syntactically simple or complex
    // the SAME passage also is (syntacticLoad() is a separate input this
    // does not consult). comprehension-monitor.js already attaches the
    // full analyzeDifficulty() result as sig.readability — nothing new to
    // wire upstream of this file for that data to arrive here. Only
    // too_slow carries readability at all; backtrack/regression/
    // blur_return do not, so this is the one branch that can offer a hint.
    const prop = sig.readability && sig.readability.propositional;
    if (prop && typeof prop.score === 'number' && prop.score < PROPOSITIONAL_DENSITY_OVERLOAD_THRESHOLD) {
      proposal.substateHint = { label: SUBSTATES.OVERLOAD, confidence: PROPOSITIONAL_DENSITY_HINT_CONFIDENCE };
    }
    return proposal;
  }

  if (sig.type === 'speed_mismatch' && sig.subtype === 'too_fast') {
    return {
      label: STATES.SKIMMING,
      confidence: SIGNAL_CONFIDENCE.too_fast,
      evidence: [describeTooFast(sig)],
      signal: sig,
    };
  }

  if (sig.type === 'backtrack') {
    const px = Math.round(sig.backtrackPx || 0);
    return {
      label: STATES.STRUGGLING,
      confidence: SIGNAL_CONFIDENCE.backtrack,
      evidence: [px ? `You scrolled back ${px}px to re-read` : 'You scrolled back to re-read'],
      signal: sig,
    };
  }

  if (sig.type === 'regression') {
    const paras = sig.distance === 1 ? 'a paragraph' : `${sig.distance} paragraphs`;

    // A slow return is a reader who finished a thought and went back to check
    // something. That is competent reading, and reporting it as struggling
    // would be both wrong and rude. Observed, not actionable.
    if (sig.subtype === 'slow_return') {
      return {
        label: STATES.ON_PACE,
        confidence: SIGNAL_CONFIDENCE.slow_return,
        evidence: [`You went back ${paras} to review`],
        signal: sig,
      };
    }

    const evidence = sig.subtype === 'fast_return'
      ? [`You jumped straight back ${paras}`]
      : [`You went back ${paras} to re-read`];

    const proposal = {
      label: STATES.STRUGGLING,
      confidence: SIGNAL_CONFIDENCE[sig.subtype] ?? SIGNAL_CONFIDENCE.return,
      evidence,
      signal: sig,
    };

    // scroll-regression.js only ever emits a non-slow-return 'regression'
    // signal once it has confirmed a genuine re-read loop (see that file's
    // own header) — a quick, oculomotor-style correction never reaches
    // here. Repetition on the SAME passage is the further distinction: a
    // reader who keeps returning to resolve it is the confusion signature
    // specifically (D'Mello et al.'s "keeps trying to resolve something"),
    // not overload or disengagement. A single genuine re-read is real but
    // weaker evidence — per the brief, worth distinguishing rather than
    // forcing it into confusion on one occurrence — so it sets no hint at
    // all and falls through to 'unclear', same as before this existed.
    if (typeof sig.sameIndexRereadCount === 'number' && sig.sameIndexRereadCount >= CONFUSION_REREAD_COUNT) {
      proposal.substateHint = { label: SUBSTATES.CONFUSION, confidence: CONFUSION_REREAD_HINT_CONFIDENCE };
    }

    return proposal;
  }

  // blur_return is NOT a reading state. Leaving the tab and coming back says
  // nothing about difficulty (phone call, kettle, another tab), so it never
  // proposes STRUGGLING. The orchestrator routes it to its own return check.
  if (sig.type === 'blur_return') return null;

  return null;
}

/* Item 13a: the substate classifier. Called once per update(), only when
 * the winning proposal's label is STRUGGLING.
 *
 * A self-report proposal (see fromSignal() above) already carries its own
 * `substate` explicitly — that value is honoured as-is here, never
 * re-derived, since it is ground truth and outranks any inference.
 *
 * For every OTHER struggling proposal (the ordinary signal-driven path):
 * `proposal.substateHint` — `{ label: 'confusion' | 'overload', confidence:
 * 0..1 }` — is the shape a dedicated signal attaches when it has real
 * evidence. Item 13c (below, the too_slow branch of fromSignal()) is the
 * first one to actually populate it — propositional density from
 * text-difficulty.js's own analyzeDifficulty(), real evidence for
 * OVERLOAD specifically per CLT (Sweller): intrinsic load comes from
 * element interactivity, not syntax. scroll-regression.js's genuine-reread
 * repetition (the 'regression' branch of fromSignal(), below) is the first
 * to populate CONFUSION's own side — a reader who keeps genuinely
 * re-reading the same passage is the "keeps trying to resolve something"
 * signature, not overload or disengagement. cursor-tracking.js's
 * mind-wandering kinematics remains corroboration-only and never sets
 * either hint — see its CORROBORATION_GUARD entry above. This function
 * stays a real threshold check, not a stub, and honestly falls through to
 * 'unclear' whenever nothing cleared the bar, exactly as the "alcoia
 * Evidence Base" research artifact predicts ("behavioral separation is
 * hard"). */
const SUBSTATE_CONFIDENCE_THRESHOLD = 0.6;

// Item 13c. propositionalDensity()'s own score is on the same "higher =
// easier" 0-100 scale as every score in text-difficulty.js — a passage
// below this threshold is in (or bordering) that file's own 'difficult'/
// 'very_difficult' band (gradeFor()'s 40/60 cutoffs). The hint confidence
// is fixed, not derived from HOW far below the threshold the score is —
// one signal, offered once it clears a bar, not scaled continuously; a
// second independent signal corroborating it is what should raise
// confidence further, not this one signal alone trying harder.
const PROPOSITIONAL_DENSITY_OVERLOAD_THRESHOLD = 50;
const PROPOSITIONAL_DENSITY_HINT_CONFIDENCE = 0.65;

// A single genuine re-read is real evidence but weaker — per the brief,
// worth distinguishing from repetition rather than forcing it into
// confusion on one occurrence, so it sets no hint at all (falls through to
// 'unclear'). It takes a SECOND genuine re-read of the SAME passage to
// clear the bar. Confidence is fixed, matching PROPOSITIONAL_DENSITY_HINT_
// CONFIDENCE's own reasoning above — offered once repetition clears a bar,
// not scaled by the exact count.
const CONFUSION_REREAD_COUNT = 2;
const CONFUSION_REREAD_HINT_CONFIDENCE = 0.65;

function classifySubstate(proposal) {
  if (proposal.substate) return proposal.substate; // self-report — ground truth, not re-derived
  const hint = proposal.substateHint;
  if (hint && (hint.label === SUBSTATES.CONFUSION || hint.label === SUBSTATES.OVERLOAD)
    && hint.confidence >= SUBSTATE_CONFIDENCE_THRESHOLD) {
    return hint.label;
  }
  return SUBSTATES.UNCLEAR;
}

/* Cold start: a speed signal judged against generic words-per-minute, with no
 * personal baseline yet, is weaker evidence than one judged against the
 * reader's own history. Only signals carrying `reliability` are touched. */
const GENERIC_BASIS_FACTOR = 0.8;
function applyReliability(proposal, sig) {
  const r = sig && sig.reliability;
  if (!r) return;
  proposal.detectionBasis = r.basis;
  if (r.basis === 'generic') proposal.confidence = clamp01(proposal.confidence * GENERIC_BASIS_FACTOR);
}

/* Pick the strongest thing a signal is willing to assert. */
function strongestAssertion(signals) {
  // Being away overrides everything else in the batch: nothing measured about
  // reading counts while the reader is not there.
  const away = signals.find((sig) => sig && sig.type === 'away');
  if (away) return fromSignal(away);
  let best = null;
  for (const sig of signals) {
    const proposal = fromSignal(sig);
    if (!proposal) continue;
    applyReliability(proposal, sig);
    if (!best || proposal.confidence > best.confidence) best = proposal;
  }
  return best;
}

export function createReadingStateEngine(config = {}) {
  const now = config.now || (() => Date.now());

  const subscribers = new Set();
  let current = {
    label: STATES.UNKNOWN,
    substate: null,
    confidence: 0,
    evidence: [],
    at: now(),
    signal: null,
    isSelfReported: false,
  };

  function emit(next) {
    const changed = next.label !== current.label ||
                    next.substate !== current.substate ||
                    Math.abs(next.confidence - current.confidence) > 0.001 ||
                    // A self-report is something the reader just did on purpose. Pressing the same answer again while the
                    // state has not moved (still "overload" from the last press) is a new request for help, not a repeat.
                    (next.isSelfReported && next.signal !== current.signal) ||
                    // The same thing on another paragraph is news: three slow paragraphs in a row are three, not one.
                    (!!next.signal?.el && next.signal.el !== current.signal?.el);
    current = next;
    if (!changed) return current;
    for (const fn of subscribers) {
      try { fn(current); } catch (e) { /* a bad subscriber must not stall the engine */ }
    }
    return current;
  }

  /* input: { reading } — may be a single signal or an array of them. */
  function update(input = {}) {
    const at = now();

    const all = input.reading
      ? (Array.isArray(input.reading) ? input.reading.filter(Boolean) : [input.reading])
      : [];
    const asserting     = all.filter((s) => s && !CORROBORATING_TYPES.includes(s.type));
    const corroborating = all.filter((s) => s && CORROBORATING_TYPES.includes(s.type));

    const proposal = strongestAssertion(asserting);

    if (proposal) {
      // Other signals that agree raise confidence and add their own
      // observation. A corroborating signal alone never gets this far.
      for (const sig of corroborating) {
        const rule = CORROBORATION[sig.type];
        if (!rule || !rule.states.includes(proposal.label)) continue;
        const guard = CORROBORATION_GUARD[sig.type];
        if (guard && !guard(sig, proposal)) continue;
        proposal.confidence = clamp01(proposal.confidence + rule.bonus);
        proposal.evidence   = [...proposal.evidence, rule.evidence];
      }
    }

    const next = proposal
      ? {
          label: proposal.label,
          // Item 13a: additive only — null for every label except
          // STRUGGLING, matching every existing consumer's expectations
          // exactly (they never read this field at all today).
          substate: proposal.label === STATES.STRUGGLING ? classifySubstate(proposal) : null,
          confidence: clamp01(proposal.confidence),
          evidence: proposal.evidence || [],
          at,
          signal: proposal.signal || null,
          // Additive, same shape as substate above. True only when the
          // reader directly told the system what's happening (fromSignal()'s
          // self_report branch) rather than the engine inferring it from
          // behaviour — the honest way to tell DRIFTING (self-report only,
          // see STATES' own comment) apart from an inferred state, without
          // every caller re-deriving it from `signal?.type` by hand.
          isSelfReported: proposal.signal?.type === 'self_report',
          ...(proposal.detectionBasis ? { detectionBasis: proposal.detectionBasis } : {}),
        }
      : {
          label: STATES.UNKNOWN,
          substate: null,
          confidence: 0,
          evidence: [],
          at,
          signal: null,
          isSelfReported: false,
        };

    return emit(next);
  }

  return {
    update,
    getState: () => ({ ...current }),
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
  };
}
