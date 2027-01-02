/* orchestrator.js — the detection pipeline, wired together
 *
 * Owns everything between "a reader did something" and "the policy says this
 * earns an interruption". It creates the reading-signal detectors, the state
 * engine and the interruption budget, and subscribes the one handler that can
 * reach the reader.
 *
 * It does not render. When an interruption is allowed it calls
 * `host.onIntervention()` and takes a boolean back saying whether anything
 * actually reached the screen — the budget is spent only on a yes. That
 * split is deliberate: an offer that bails out downstream must not burn one
 * of the interruptions a reader gets per session.
 *
 * `content.js` keeps the shared mutable state (settings flags, the current
 * paragraph), so this reads them through the `settings` and `host` accessors
 * rather than capturing copies that would go stale the moment the storage
 * listener fires.
 */

const IDLE_TICK_MS = 5000;

export async function createOrchestrator(deps) {
  const {
    loadModule,
    comprehensionMonitor,
    settings,        // () => { comprehensionCheckEnabled, ... }
    host,            // see the destructure below
    // Item 30c: the PDF viewer is its own chrome-extension:// page, so
    // coverage-gate.js's default hostname+pathname key (window.location of
    // *this* page) would be identical for every distinct PDF ever opened —
    // all coalescing onto one shared, meaningless coverage record. An
    // optional override lets a non-DOM host supply the real underlying
    // document's identity instead. Omitted, behaviour is unchanged: the
    // default is still coverage-gate.js's own documentKey().
    documentKey: documentKeyOverride,
    // Item 30c: paragraph-tracker.js's own injectable block source (item
    // 30b), passed straight through. Omitted, behaviour is unchanged: the
    // DOM scan stays the default, exactly as before this option existed.
    paragraphTrackerOpts,
    // Passed to away-detector.js (thresholds and clock). Omitted, the
    // provisional defaults and the real clock apply.
    awayOpts,
    // Passed to struggle-evidence-rule.js ({ enabled, windowMs, now }). Omitted, the default rule applies.
    evidenceRuleOpts,
    // Optional. A function returning the element that scrolls instead of the window (the workspace's full-screen
    // reading area is a fixed, scrolling box, so the window itself never scrolls and never fires 'scroll').
    // Returns null when the window is what scrolls. Omitted, only window scrolls are heard, exactly as before.
    scrollRoot,
  } = deps;

  const s = () => settings() || {};

  const engineModule = await loadModule('src/content/state-engine.js');
  const policyModule = await loadModule('src/content/intervention-policy.js');
  const coverageModule = await loadModule('src/content/coverage-gate.js');
  const offerModule = await loadModule('src/content/quiz-offer.js');
  const pretestModule = await loadModule('src/content/pretest.js');
  // What the reading signals showed in the last minute, for the moment a reader says they are stuck.
  const recentSignals = (await loadModule('src/content/signals/signal-names.js')).createRecentSignals();
  const { SUBSTATES } = engineModule;
  const stateEngine  = engineModule.createReadingStateEngine();
  const interventionPolicy = policyModule.createInterventionPolicy();
  const coverageGate = coverageModule.createCoverageGate();
  // Predict-then-reveal occlusion (pretesting effect). Standalone: never
  // touches state-engine.js, only interventionPolicy's shared budget — see
  // pretest.js's own header.
  const pretest = pretestModule.createPretestOcclusion({ interventionPolicy });
  const resolveDocumentKey = documentKeyOverride || coverageModule.documentKey;
  // Reader-initiated — never touches interventionPolicy, spends no budget.
  const quizOffer = offerModule.createQuizOfferChecker({
    coverageGate, documentKey: resolveDocumentKey,
    onEligible: (result) => { try { host.onQuizOfferEligible?.(result); } catch (e) {} },
  });

  // Signal detectors. These need no permission and work on any device —
  // paragraph tracking in particular used to hang off a webcam gaze point,
  // so none of this fired unless a camera was running. It no longer does.
  const [paraTrackModule, regressionModule, interactionModule,
         dynamicsModule, cursorModule, entropyModule, kinematicsTrackerModule, awayModule, evidenceModule] = await Promise.all([
    loadModule('src/content/signals/paragraph-tracker.js'),
    loadModule('src/content/signals/scroll-regression.js'),
    loadModule('src/content/signals/interaction-signals.js'),
    loadModule('src/content/signals/scroll-dynamics.js'),
    loadModule('src/content/signals/cursor-tracking.js'),
    loadModule('src/content/signals/progression-entropy.js'),
    // Not a signals/ detector despite the neighbouring path — see its own
    // header for why (item DC-1a): it feeds nothing into state-engine.js.
    loadModule('src/content/scroll-kinematics-tracker.js'),
    loadModule('src/content/signals/away-detector.js'),
    loadModule('src/content/signals/struggle-evidence-rule.js'),
  ]);

  // Where this reader reads on the screen (signals/reading-line.js). The paragraph tracker asks for the line each time,
  // so what is learned takes effect at once; it starts where it always was (40% of the window height).
  const lineModule = await loadModule('src/content/signals/reading-line.js');
  const readingLineLearner = lineModule.createReadingLineLearner();
  const scrollBox = () => { try { return scrollRoot ? scrollRoot() : null; } catch (err) { return null; } };
  const paragraphTracker   = paraTrackModule.createParagraphTracker({
    minWords: 20,
    readingLine: () => readingLineLearner.value(),
    // undefined (no scrolling box) lets the tracker look at the window itself
    atEnd: () => { const box = scrollBox(); return box ? (box.scrollHeight > box.clientHeight + 8 && box.scrollTop + box.clientHeight >= box.scrollHeight - 4) : undefined; },
    ...(paragraphTrackerOpts || {}),
  });
  const scrollRegression   = regressionModule.createScrollRegressionDetector();
  const interactionSignals = interactionModule.createInteractionSignals();
  const scrollDynamics     = dynamicsModule.createScrollDynamics();
  const cursorTracker      = cursorModule.createCursorTracker();

  // The learned line is kept on the device (sra_reading_line_state, a 20-bin histogram) and the current number
  // (sra_reading_line) is what follows the account (shared/account-sync.js). A value that arrives from the account
  // is used only while this device has learned nothing of its own.
  const LINE_KEY = 'sra_reading_line';
  const LINE_STATE_KEY = 'sra_reading_line_state';
  const lineStore = () => (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) || null;
  let lineSaved = null;
  let lineSaveTimer = null;
  let lastLineSampleAt = 0;
  (async () => {
    try {
      const st = lineStore();
      if (!st) return;
      const got = await new Promise((resolve) => st.get({ [LINE_KEY]: null, [LINE_STATE_KEY]: null }, resolve));
      if (!readingLineLearner.load(got[LINE_STATE_KEY])) readingLineLearner.seed(got[LINE_KEY]);
      lineSaved = readingLineLearner.value();
    } catch (err) { /* the line just stays where it started */ }
  })();
  function saveReadingLine() {
    clearTimeout(lineSaveTimer);
    lineSaveTimer = setTimeout(() => {
      try {
        const st = lineStore();
        if (!st) return;
        const v = readingLineLearner.value();
        // the number is written (and so synced) only when it moved by a visible amount
        if (lineSaved !== null && Math.abs(v - lineSaved) < 0.01) { st.set({ [LINE_STATE_KEY]: readingLineLearner.state() }); return; }
        lineSaved = v;
        st.set({ [LINE_KEY]: v, [LINE_STATE_KEY]: readingLineLearner.state() });
      } catch (err) { /* never breaks reading */ }
    }, 8000);
  }
  function noteReadingPosition(y, weight) {
    const vh = window.innerHeight;
    if (vh > 0 && readingLineLearner.note(y / vh, weight)) saveReadingLine();
  }
  const progressionEntropy = entropyModule.createProgressionEntropy();
  const scrollKinematicsTracker = kinematicsTrackerModule.createScrollKinematicsTracker();
  const quietModule = await loadModule('src/content/quiet-moment.js');
  const quietMoment = quietModule.createQuietMoment();
  const awayDetector       = awayModule.createAwayDetector(awayOpts || {});
  // One slow paragraph is not enough to call struggle: a second piece of evidence is needed (see the module).
  const struggleEvidence   = evidenceModule.createStruggleEvidenceRule({
    ...(evidenceRuleOpts || {}),
    // One slow paragraph with nothing behind it: too little for a card, enough for a mark in the margin.
    onHeld: (sig) => markUnsure(sig.el),
  });
  const { isSure } = await loadModule('src/content/sure.js');
  const { holdClassOf } = await loadModule('src/shared/hold-class.js');

  /* Not sure enough to interrupt: a small "?" in the margin (margin-marks.js). Nothing is reported unless it is opened. */
  function markUnsure(el) {
    if (!el) return;
    try { host.onUnsure?.(el, paragraphTracker.getIndex(el) ?? null); } catch (e) { /* a mark is optional */ }
  }

  /* Away: the reader is not at the page (tab hidden or window unfocused with no
   * input, or a long stretch with no input). It is not a reading state and never
   * a struggle signal. While it lasts nothing is measured and nothing is shown;
   * when it ends the dwell and pace timers are moved forward by the time away. */
  let awayActive = false;
  function handleAway(tr) {
    if (!tr) return;
    if (tr.type === 'away_start') {
      if (awayActive) return;
      awayActive = true;
      // Detector output gathered before the reader left is stale now.
      try { scrollRegression.signal(); scrollDynamics.signal(); progressionEntropy.signal(); cursorTracker.signal(); interactionSignals.signal(); } catch (e) {}
      stateEngine.update({ reading: [{ type: 'away', assertable: true, since: tr.since }] });
    } else if (tr.type === 'away_end') {
      if (!awayActive) return;
      awayActive = false;
      try { paragraphTracker.shiftTime(tr.awayMs); } catch (e) {}
      try { comprehensionMonitor.shiftTime?.(tr.awayMs); } catch (e) {}
      stateEngine.update({ reading: [] });
    }
  }
  /* Time spent on something other than the paragraph: answering a card, reading an explanation, the check before the
   * reading. It used to count as time on the paragraph behind it, so a fast reader who stopped to answer a question was
   * marked as stuck there. since: when they turned to it. Capped, because someone may also read on with a card open. */
  const NOT_READING_CAP_MS = 40000;
  let elsewhereAt = 0;
  function notReading(since) {
    const t = Date.now();
    const active = paragraphTracker.getActive();
    const from = Math.max(Number(since) || t, elsewhereAt, active?.enteredAt ?? 0);
    elsewhereAt = t;
    const ms = Math.min(NOT_READING_CAP_MS, t - from);
    if (!active || !(ms > 0)) return;
    try { paragraphTracker.shiftTime(ms); } catch (e) {}
    try { comprehensionMonitor.shiftTime?.(ms); } catch (e) {}
  }

  const noteAway = (kind) => {
    if (!s().comprehensionCheckEnabled) return;
    try { handleAway(awayDetector.event(kind)); } catch (e) {}
  };

  let idleTimer = null;
  let interventionInFlight = false;
  let lastLoggedLabel = null;

  // A struggle belongs to one paragraph and ends when the reader gets through another one without trouble. Nothing used
  // to end it: reading on quietly sends the engine no signal, so one hard paragraph left the whole rest of the reading
  // marked "struggling", which stopped the smooth-reading rows and the quick checks the class view depends on.
  const SETTLE_MIN_WORDS = 20;
  const SETTLE_MAX_WPM = 900; // faster than this the paragraph was scrolled past, not read
  let stateEl = null; // the paragraph the current state is about
  function settleAfter(left, speedSignal) {
    if (speedSignal || !left || left.media || left.el === stateEl) return;
    const label = stateEngine.getState().label;
    if (label !== 'struggling' && label !== 'drifting') return;
    if (!(left.words >= SETTLE_MIN_WORDS) || !(left.dwellMs > 0) || left.words / (left.dwellMs / 60000) > SETTLE_MAX_WPM) return;
    stateEngine.update({ reading: [] });
  }

  /* Drains every detector and hands the batch over in one go, so the engine
   * sees a whole moment rather than a sequence of unrelated nudges. */
  function pumpSignals(extra) {
    // The master switch. Nothing accrues while the assistant is off.
    if (s().assistantEnabled === false) return;
    // Nothing measured while the reader is away reaches the state engine.
    if (awayActive) {
      try { scrollRegression.signal(); scrollDynamics.signal(); progressionEntropy.signal(); cursorTracker.signal(); interactionSignals.signal(); } catch (e) {}
      return;
    }
    const batch = [];
    for (const sig of [scrollRegression.signal(), scrollDynamics.signal(), progressionEntropy.signal(), cursorTracker.signal()]) {
      if (sig) batch.push(sig);
    }
    const interactions = interactionSignals.signal();
    if (interactions) {
      for (const sig of interactions) {
        // A return after a long absence is its own retrieval check, not evidence of difficulty.
        if (sig.type === 'blur_return') { try { host.onReturnCheck?.(sig.blurMs); } catch (e) {} continue; }
        batch.push(sig);
      }
    }
    if (extra) batch.push(extra);
    if (!batch.length) return;
    recentSignals.note(batch); // before the evidence rule: a sign too weak to act on is exactly what is worth knowing
    const gated = struggleEvidence.filter(batch);
    if (!gated.length) return;
    stateEngine.update({ reading: gated });
  }

  /* Viewport-driven paragraph tracking. Feeds the comprehension monitor's
   * reading-rate maths and the regression detector's paragraph indices. */
  /* Did the reader just finish a section? A heading stands between the paragraph they left and the one they entered. A PDF
   * has no real headings on the page, so there it is never true and the word count decides. */
  function sectionEnded(leftEl, enteredEl) {
    try {
      if (!leftEl?.isConnected || !enteredEl?.isConnected) return false;
      const FOLLOWS = 4; // Node.DOCUMENT_POSITION_FOLLOWING
      if (!(leftEl.compareDocumentPosition(enteredEl) & FOLLOWS)) return false;
      return [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')]
        .some((h) => (leftEl.compareDocumentPosition(h) & FOLLOWS) && (h.compareDocumentPosition(enteredEl) & FOLLOWS));
    } catch (e) { return false; }
  }

  // overrideY: a measured vertical position to treat as the reading position instead of the pointer or the reading line
  // (the reader selected text there and asked for help on it).
  function syncParagraph(overrideY, overrideX) {
    if (!s().comprehensionCheckEnabled) return;
    // Dwell is not measured while the reader is away.
    if (awayActive) return;
    // Every call, not just on a transition — a reader stopped at the end
    // produces no further transition, and the idle tick catches that case.
    quizOffer.check();
    let transition = null;
    try {
      // A reader tracking text with the mouse gives a measured reading
      // position; fall back to the viewport heuristic when they aren't.
      transition = Number.isFinite(overrideY) ? paragraphTracker.update(overrideY, overrideX) : paragraphTracker.update(cursorTracker.getPointerY(), cursorTracker.getPointerX());
    } catch (e) { return; }
    if (!transition) return;

    let speedSignal = null;
    let paragraphRead = null;
    if (transition.left) {
      // Feeds intervention-policy's session cap — content read earns budget.
      try {
        interventionPolicy.recordCoverage({
          words: transition.left.words, dwellMs: transition.left.dwellMs, media: transition.left.media,
        });
      } catch (e) {}
      try { if (transition.left.untimed) comprehensionMonitor.dropParagraph(); else speedSignal = comprehensionMonitor.leaveParagraph(); } catch (e) {}
      // Before the paragraph is handed over as read, so this one already counts as read without trouble.
      try { settleAfter(transition.left, speedSignal); } catch (e) {}
      const leftText = transition.left.el
        ? (transition.left.el.innerText || transition.left.el.textContent || '').trim()
        : '';
      if (transition.left.el) {
        host.setPrevParagraphText(leftText.slice(0, 800));
        // Session recall needs to know what was read, for how long, and
        // now (item 13i) its real ordinal — session-recall.js was
        // text-keyed on purpose (nothing it produced was ever submitted
        // anywhere before this), and the index is only needed so a quiz
        // question generated from a candidate it selects can carry a real
        // paragraph_index when reporting a quiz outcome under assignment
        // context.
        paragraphRead = () => { try { host.onParagraphRead?.(leftText, transition.left.dwellMs, transition.left.index, ...(sectionEnded(transition.left.el, transition.entered?.el) ? [{ sectionEnd: true }] : [])); } catch (e) {} };
      }
      // Feeds coverage-gate.js — "read enough to offer the quiz on".
      try {
        const key = resolveDocumentKey();
        if (key) {
          coverageGate.recordProgress(key, {
            text: leftText, words: transition.left.words, dwellMs: transition.left.dwellMs,
            media: transition.left.media,
            totalParagraphs: paragraphTracker.count({ excludeMedia: true }),
          });
        }
      } catch (e) {}
    }
    if (transition.entered?.el) {
      // Figures, tables and code blocks are tracked so the reading line can
      // find them, but they were never prose — running WPM-vs-difficulty
      // maths against one is how a reader studying a chart used to register
      // as "slow on easy text" (see paragraph-tracker.js). Skip pace
      // attribution for them; still follow them with the reading band.
      if (!transition.entered.media) {
        try { comprehensionMonitor.enterParagraph(transition.entered.el); } catch (e) {}
      }
      host.setCurrentParagraph({ type: 'dom', data: transition.entered.el });
    }

    try { scrollRegression.update(transition); } catch (e) {}
    try { progressionEntropy.update(transition); } catch (e) {}
    pumpSignals(speedSignal);
    // Last, once it is known whether this paragraph was hard. A routine check offered from here used to go up first and
    // take the help card's place, and a hard paragraph was first sent as read without trouble.
    paragraphRead?.();
  }

  // The reader selected text and asked for help on it: make the paragraph that holds the selection the one being read,
  // through the same paragraph-change path as scrolling (so dwell, coverage and the policy see an ordinary move), and
  // return true when one was found. The selection can sit inside a span, so walk up to a tracked block.
  function activateParagraphOf(node) {
    let el = node && node.nodeType === 1 ? node : (node && (node.parentElement || node.parentNode)) || null;
    const start = el;
    while (el && paragraphTracker.getIndex(el) == null) el = el.parentElement || null;
    // A PDF's paragraphs are not elements that hold the selected words: whoever supplies them says which one it is.
    if (!el) { try { el = paragraphTrackerOpts?.ownerOf?.(start) || null; } catch (e) { el = null; } }
    if (!el || paragraphTracker.getIndex(el) == null) return false;
    let y = null;
    let x = null;
    try { const r = el.getBoundingClientRect(); x = r.left + r.width / 2; y = r.top + Math.min(Math.max(r.height / 2, 1), 40); } catch (e) { return false; }
    if (!Number.isFinite(y)) return false;
    // A tracked paragraph that is already the active one needs no move.
    if (paragraphTracker.getActive()?.el === el) return true;
    syncParagraph(y, x);
    return paragraphTracker.getActive()?.el === el;
  }

  // ── The one path to the reader ───────────────────────────────────────────
  stateEngine.subscribe(async (state) => {
    // A wrong answer is about the question's own paragraph, which can be many screens back. The card explains it and
    // sends it as an answer. It says nothing about the paragraph in view, so it is not filed as a struggle there, does
    // not open a second card about it, and does not stop the rest of a run of quick checks.
    if (state.label === 'struggling' && state.signal?.type === 'response') {
      try { host.sessionTracker.recordState(state.label); } catch (e) {}
      return;
    }
    if (state.label === 'struggling' && !isSure(state)) {
      stateEl = state.signal?.el || null;
      try { host.logDecision?.({ kind: 'decision', state: state.label, confidence: state.confidence, basis: state.detectionBasis ?? null, action: 'mark', policyAction: null, reason: 'not sure enough for a card' }); } catch (e) {}
      markUnsure(state.signal?.el || host.getCurrentParagraph()?.data);
      return;
    }
    host.setCogState(state.label);
    try { chrome.storage.local.set({ sra_current_state: state.label }); } catch (e) {}
    try { host.sessionTracker.recordState(state.label); } catch (e) {}

    const currentParagraph = host.getCurrentParagraph();
    const activeEl = currentParagraph?.type === 'dom' ? currentParagraph.data : null;
    // The paragraph this is about. A slow paragraph is only known once the reader has left it, and a re-read once they
    // have moved on again, so by now the ACTIVE paragraph is usually the next one. The signal carries the right one.
    const signalEl = state.signal?.el || null;
    const signalIndex = signalEl ? paragraphTracker.getIndex(signalEl) : null;
    const currentEl = signalIndex != null ? signalEl : activeEl;
    const aboutIndex = signalIndex != null ? signalIndex : activeParagraphIndex();
    stateEl = currentEl;

    if (state.label === 'struggling' && host.onStruggle) {
      const t = state.signal?.text || (currentEl && (currentEl.innerText || currentEl.textContent)) || '';
      // Item S6/E4 follow-up: the active paragraph's real ordinal, read at
      // the exact moment struggle is decided — struggle text itself is
      // only ever a truncated key (session-recall's own, separately
      // computed), never a numeric index, so this is the one place that
      // index needs capturing fresh rather than reconstructed later.
      // Passed through regardless of assignment context; host.onStruggle
      // is a no-op for it outside one (see host.js's own header).
      //
      // substate/selfReported, captured here too (13g's server contract,
      // confirmed by reading alcoiaServer/src/http/routes/outcomes.js
      // directly). 'unclear' is 13a's own fallback when nothing cleared a
      // confidence bar (classifySubstate() in state-engine.js) — not a
      // real classification, so it is reported the same as no substate at
      // all: null, never a guess dressed up as a measurement. 'confusion'/
      // 'overload' ARE real, whether from a genuine self-report
      // (state.signal.type === 'self_report', ground truth) or an
      // inferred hint that cleared its threshold — selfReported reads
      // directly off which one actually produced it, not assumed either
      // way.
      const substate = state.substate && state.substate !== SUBSTATES.UNCLEAR ? state.substate : null;
      const selfReported = substate ? state.signal?.type === 'self_report' : null;
      if (t) {
        try { host.onStruggle(t.trim(), aboutIndex, substate, selfReported); } catch (e) {}
      }
    }
    // Step 9A: host.isQuestionCardVisible() is the one callback that
    // carries ui-controller.js's own openPopups fact across the
    // orchestrator/host boundary (orchestrator.js never touches `ui`
    // directly — see host.js's own comment on this callback). Optional-
    // chained + coerced to a real boolean so a `host` built without it
    // (existing tests' own stubHost()) behaves exactly as before this item:
    // `questionCardVisible: false`, never gating anything.
    const decision  = interventionPolicy.evaluate(state, {
      currentEl,
      questionCardVisible: !!host.isQuestionCardVisible?.(),
      // Stage B: what the learner's own recorded evidence says about THIS paragraph (null when unknown). The
      // policy may use it to withhold or re-type a question; it can never create an interruption.
      learnerEstimate: host.learnerEstimateFor?.(currentEl) ?? null,
    });

    // Local, content-free record of why the tool did or did not interrupt (see shared/decision-log.js).
    try {
      if (state.isSelfReported) host.logDecision?.({ kind: 'self_report', state: state.label, previousState: lastLoggedLabel, before: recentSignals.names() });
      if (state.label !== 'unknown') {
        host.logDecision?.({
          kind: 'decision', state: state.label, confidence: state.confidence, basis: state.detectionBasis ?? null,
          action: decision.allow ? decision.action : 'hold', policyAction: decision.policyAction ?? null, reason: decision.reason,
        });
      }
      lastLoggedLabel = state.label;
    } catch (e) { /* logging never affects reading */ }

    if (s().debugEnabled) {
      host.log(`State: ${state.label} (conf ${state.confidence.toFixed(2)}) — ${decision.allow ? 'ACT: ' + decision.action : 'hold: ' + decision.reason}`);
    }
    // Sure, but a card would come too soon after the last one, or on top of one: leave a mark, so the help is still there.
    const leaveMark = () => { if (state.label === 'struggling' && currentEl) { try { host.onUnsure?.(currentEl, aboutIndex, { reported: true }); } catch (e) {} } };
    if (!decision.allow) {
      if (['cooldown', 'card_open', 'budget'].includes(holdClassOf(decision.reason))) leaveMark();
      return;
    }
    // The handler awaits, so guard against a second state arriving mid-render.
    if (interventionInFlight) return;
    interventionInFlight = true;

    try {
      let target = currentEl;
      if (!target) {
        try {
          const para = await host.findParagraphAt(window.innerWidth / 2, window.innerHeight / 2);
          if (para?.type === 'dom') { host.setCurrentParagraph(para); target = para.data; }
        } catch (e) {}
      }

      // Item S6/E4 follow-up: the index of the paragraph this is about,
      // threaded through to whatever question ends up asked — see this file's own
      // comment on the onStruggle call site above for why it has to be
      // captured here rather than derived later from the question's text.
      const shown = await host.onIntervention(decision, state, target, aboutIndex);

      // Budget is spent once, and only for something the reader actually saw.
      if (shown) {
        try { host.logDecision?.({ kind: 'shown', state: state.label, confidence: state.confidence, basis: state.detectionBasis ?? null, action: decision.action, policyAction: decision.policyAction ?? null }); } catch (e) {}
        interventionPolicy.record(decision);
        try {
          host.sessionTracker.recordSignal(state.label, decision.action, decision.evidence[0] || '');
        } catch (e) {}
      } else {
        leaveMark(); // no pause came, or the server was slow: the card is gone, the help is not
        if (s().debugEnabled) host.log(`Interruption dropped before render (${state.label}) — budget not spent`);
      }
    } finally {
      interventionInFlight = false;
    }
  });

  // ── Event wiring ─────────────────────────────────────────────────────────
  const activeParagraphIndex = () => paragraphTracker.getActive()?.index ?? null;

  // Master-switch hard off (see content.js's boot()/teardown()): an optional
  // AbortSignal that detaches every listener below in one shot when the
  // switch goes off, rather than requiring each anonymous callback to be
  // converted into a named, individually-removable reference. setInterval
  // is not covered by AbortSignal — its own teardown stays in stop() below.
  function installListeners(signal) {
    // Away detection: visibility, focus and any input. Input is noted only as
    // "something happened", never what.
    document.addEventListener('visibilitychange', () => {
      noteAway(document.visibilityState === 'hidden' ? 'hidden' : 'visible');
    }, { signal });
    for (const type of ['mousemove', 'keydown', 'pointerdown', 'wheel', 'touchstart', 'scroll']) {
      window.addEventListener(type, () => noteAway('input'), { passive: true, signal });
    }
    // What the reader is in the middle of, so an automatic card can wait for a pause (quiet-moment.js).
    const quiet = (type, kind) => document.addEventListener(type, (e) => quietMoment.note(kind, e.composedPath?.()[0] ?? e.target), { passive: true, capture: true, signal });
    quiet('keydown', 'key'); quiet('pointerdown', 'press'); quiet('pointerup', 'release'); quiet('pointercancel', 'release');
    window.addEventListener('blur', () => quietMoment.note('release'), { signal });

    // A value pulled from the account after startup (a new device) seeds the line while nothing is learned here yet.
    try {
      const onLine = (changes, area) => { if (area === 'local' && changes[LINE_KEY] && readingLineLearner.samples() === 0) readingLineLearner.seed(changes[LINE_KEY].newValue); };
      chrome.storage.onChanged.addListener(onLine);
      signal.addEventListener('abort', () => { try { chrome.storage.onChanged.removeListener(onLine); } catch (err) { /* gone */ } });
    } catch (err) { /* no storage events here */ }
    if (document.visibilityState === 'hidden') noteAway('hidden');

    // Cursor as a reading pointer. Most mouse movement is not reading, so the
    // tracker decides for itself whether the behaviour qualifies.
    window.addEventListener('mousemove', (e) => {
      if (!s().comprehensionCheckEnabled) return;
      try { cursorTracker.update(e.clientX, e.clientY); } catch (err) {}
    }, { passive: true, signal });

    // Scroll does not bubble, so an inner scrolling box is only heard in the capture phase on the document.
    // Only the window (target: the document) or the one box scrollRoot names is accepted; every other scrolling
    // element on a page (a code block, a carousel) is ignored, as it always was.
    document.addEventListener('scroll', (ev) => {
      if (!s().comprehensionCheckEnabled) return;
      let box = null;
      try { box = scrollRoot ? scrollRoot() : null; } catch (err) { box = null; }
      const fromWindow = ev.target === document;
      if (!fromWindow && !(box && ev.target === box)) return;
      const y = fromWindow ? window.scrollY : box.scrollTop;
      quietMoment.note('scroll');
      try {
        scrollDynamics.update(y);
        // Same gate as scrollDynamics above — a reader who turned off
        // "Notice when I'm struggling" gets no scroll-derived collection of
        // any kind, not just no detection (item DC-1a).
        scrollKinematicsTracker.update(y);
        syncParagraph();
        // The pointer resting on text during a scroll is the one position that is the reader's own choice.
        const stamp = Date.now();
        if (stamp - lastLineSampleAt > 2500) {
          const py = cursorTracker.getPointerY();
          if (Number.isFinite(py)) { lastLineSampleAt = stamp; noteReadingPosition(py, 1); }
        }
        // The position of whatever is scrolling (the box in full screen), and the paragraphs being tracked: a PDF has none
        // in the page itself.
        const signal = comprehensionMonitor.onScroll(y, () => paragraphTracker.list());
        if (signal && !(signal.type === 'backtrack' && paragraphTracker.movedToNextColumn())) pumpSignals(signal);
      } catch (e) {}
    }, { passive: true, capture: true, signal });

    // Selection and copy are corroboration, never triggers — the selection
    // summary feature already responds to the reader's own action, and firing
    // an interruption on top of it would interrupt twice for one gesture.
    let selectionDebounce = null;
    document.addEventListener('selectionchange', () => {
      if (!s().comprehensionCheckEnabled) return;
      quietMoment.note('selection');
      clearTimeout(selectionDebounce);
      selectionDebounce = setTimeout(() => {
        try {
          const text = String(window.getSelection?.() || '');
          if (text.trim()) {
            interactionSignals.update({ kind: 'selection', text });
            // where the reader selects is where they are reading
            const sel = window.getSelection();
            const box = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
            if (box && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight) { noteReadingPosition((box.top + box.bottom) / 2, 2); paragraphTracker.noteSeenAt((box.top + box.bottom) / 2, box.left + Math.min(box.width / 2, 20)); }
          }
        } catch (e) {}
      }, 400);
    }, { signal });

    document.addEventListener('copy', () => {
      if (!s().comprehensionCheckEnabled) return;
      try {
        const text = String(window.getSelection?.() || '');
        if (text.trim()) interactionSignals.update({ kind: 'copy', text });
      } catch (e) {}
    }, { signal });

    // Blur/return: coming back to the same paragraph after a long absence is a
    // confirmed loss of the thread. Carrying on forwards is not.
    window.addEventListener('blur', () => {
      noteAway('blur');
      try { interactionSignals.update({ kind: 'blur', paragraphIndex: activeParagraphIndex() }); } catch (e) {}
    }, { signal });
    window.addEventListener('focus', () => {
      if (!s().comprehensionCheckEnabled) return;
      // End away (and move the timers) before anything else reads them.
      noteAway('focus');
      try {
        syncParagraph();
        interactionSignals.update({ kind: 'focus', paragraphIndex: activeParagraphIndex() });
        pumpSignals();
      } catch (e) {}
    }, { signal });

    // Slow tick so a reader who has stopped scrolling is still observed —
    // dwelling on one paragraph produces no events at all.
    idleTimer = setInterval(() => {
      if (!s().comprehensionCheckEnabled) return;
      try { handleAway(awayDetector.poll()); } catch (e) {}
      try { syncParagraph(); pumpSignals(); } catch (e) {}
    }, IDLE_TICK_MS);
  }

  /* Enter the first paragraph now, or nothing is timed until the reader
   * scrolls — which loses the opening of every article. */
  function primeParagraph() {
    try { paragraphTracker.rescan(); syncParagraph(); } catch (e) {}
    // Once per page: scans for a discourse-marker trigger not yet scrolled
    // into view. Not wired to the idle tick or a mutation observer — content
    // added later (infinite scroll) is out of scope for this pass, see
    // pretest.js's own header.
    if (s().comprehensionCheckEnabled) { try { pretest.scan(); } catch (e) {} }
  }

  /* Item 27: a genuine SPA route change (new pathname, per
   * coverage-gate.js's documentKey()) swaps the DOM out from under every
   * paragraph-index-keyed piece of state below. Without this, the next
   * transition would report the OLD document's paragraph as "left" — full
   * stale dwell time and all — and syncParagraph() would attribute that
   * dwell to the NEW document's coverage-gate key, since documentKey() is
   * read live at the point of recording, not captured. scrollRegression,
   * progressionEntropy, interactionSignals, cursorTracker and scrollDynamics
   * all already exported a reset() for exactly this purpose — none of them
   * had ever been called from anywhere in the shipped tree, because nothing
   * before this item ever detected a route change to call them from. Found
   * incidentally while wiring this: the same "dead code that reads as
   * wired" shape the project notes already tracks for cursor_reading, five more
   * instances of it, all closed by this one call site rather than by
   * inventing new reset logic.
   *
   * interventionPolicy is deliberately NOT touched here — its session cap
   * is a session-scoped budget by design (the project notes: "cap scales with
   * content read, not with 'session'... absolute per-session ceiling"), and
   * resetting it per SPA route would let a reader bypass the ceiling simply
   * by clicking through many short pages. */
  function handleRouteChange() {
    try { paragraphTracker.reset(); } catch (e) {}
    try { comprehensionMonitor.resetParagraph(); } catch (e) {}
    try { scrollRegression.reset(); } catch (e) {}
    try { progressionEntropy.reset(); } catch (e) {}
    try { interactionSignals.reset(); } catch (e) {}
    try { awayDetector.reset(); awayActive = false; } catch (e) {}
    try { cursorTracker.reset(); } catch (e) {}
    try { scrollDynamics.reset(); } catch (e) {}
    try { pretest.reset(); } catch (e) {}
    try { host.setCurrentParagraph(null); } catch (e) {}
    try { host.onRouteChange?.(); } catch (e) {}
    if (s().debugEnabled) { try { host.log('SPA route change — paragraph tracking reset'); } catch (e) {} }
    primeParagraph();
  }

  /* Tear everything down. Not called in the extension today — the content
   * script lives as long as the page — but the timer is owned here, so the
   * ability to stop it belongs here too rather than being unreachable. */
  function stop() {
    if (idleTimer) clearInterval(idleTimer);
    idleTimer = null;
  }

  return {
    installListeners,
    primeParagraph,
    handleRouteChange,
    awayDetector,
    notReading,
    handleAway,
    isAway: () => awayActive,
    waitForQuiet: () => quietMoment.wait(),
    syncParagraph,
    activateParagraphOf,
    pumpSignals,
    stop,
    getState: () => stateEngine.getState(),
    // Aggregates for the receipt. Aggregates only — there is deliberately no
    // accessor here that reaches a raw sample buffer.
    progressionStats: () => progressionEntropy.stats(),
    regressionStats: () => scrollRegression.stats(),
    interactionStats: () => interactionSignals.stats(),
    // Item DC-1a — null when there isn't enough scroll history to summarise
    // yet (scroll-kinematics-tracker.js's own threshold, independent of this
    // session's 30s minimum, which the caller checks separately).
    kinematicsSummary: () => scrollKinematicsTracker.summary(),
    getActiveParagraphEl: () => paragraphTracker.getActive()?.el || null,
    // Exposed for the popup's manual paths and for tests.
    stateEngine,
    interventionPolicy,
    pretest,
    paragraphTracker,
    // "Read enough to test" — the popup's quiz button reads this directly.
    coverageGate,
    documentKey: resolveDocumentKey,
  };
}
