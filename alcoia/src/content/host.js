/* host.js — the orchestrator's host, extracted from content.js (item 30a)
 *
 * orchestrator.js depends on a `host` object with callbacks
 * (onIntervention, onParagraphRead, onQuizOfferEligible, onStruggle,
 * setCogState, setCurrentParagraph, setPrevParagraphText, getCurrentParagraph,
 * findParagraphAt, sessionTracker, log) plus a separate
 * `comprehensionMonitor` constructor argument. Those used to live inline in
 * content.js — a content script, which Chrome never injects into a
 * chrome-extension:// page, so the PDF/PPTX viewers (item 30c) could not
 * construct one. This module is importable from either context.
 *
 * See the project notes' "Extracting the host from content.js (item 30a)" section
 * for the full inventory of what moved here, what stayed in content.js, and
 * why — this header only summarises the two non-obvious design points:
 *
 * - Settings are read live through the injected `settings()` accessor,
 *   never captured once, for the same reason content.js itself holds every
 *   setting as a loose `let`: a captured copy goes stale the moment the
 *   storage listener fires. This accessor's surface is deliberately small —
 *   only what code in *this* module actually reads (`assistantEnabled`,
 *   `backendUrl`). orchestrator.js has its own, separate `settings()`
 *   accessor with a different surface, built and passed by the caller.
 * - `orchestrator` does not exist yet when this module's `questionCard` (and
 *   the `runQuiz`/`onAnswered`/`onDismissed` closures around it) are built —
 *   `orchestrator` needs `host` first. `setOrchestrator()` resolves this the
 *   same way content.js always has: a reference that starts `null` and is
 *   set once, right after `createOrchestrator()` resolves. A reader cannot
 *   answer a question before boot completes, so the closures below never
 *   observe the `null` state in practice.
 */

import { t, uiLang, isRtl } from '../shared/i18n.js';
import { growthLine, plantOf } from '../shared/plants.js';
import { contextLineFor } from '../shared/context-line.js';
import { whyFor } from '../shared/why-this.js';
import { holdClassOf } from '../shared/hold-class.js';

const AI_CALL_BURST_LIMIT       = 6;        // calls
const AI_CALL_BURST_WINDOW_MS   = 10_000;   // per 10s
const AI_CALL_CEILING_LIMIT     = 30;       // calls
const AI_CALL_CEILING_WINDOW_MS = 600_000;  // per 10 minutes

const QUIZ_TARGET_COUNT  = 8;
const QUIZ_MIN_QUESTIONS = 5;

// Evidence-silo fix (intelligence-architecture audit, step 2). quiz.js runs
// as a separate extension page/tab, not this content script, so it cannot
// reach this file's in-memory `responseSignals` instance directly — there is
// no shared JS realm between them. chrome.storage.local is the bridge,
// mirroring the SAME handoff pattern sra_quiz_pending already uses in the
// other direction (this file writes it, quiz.js reads it). The cap that
// keeps sra_quiz_evidence bounded (count-based, never time-pruned — the same
// shape session-tracker.js's own MAX_SESSIONS already uses for local reading
// history in this codebase) lives in quiz.js, the writer — this file only
// ever reads, never trims, so there is nothing to bound here.

// "2026-11-03" -> "3 November" in the reader's interface language (falls back to the raw date).
function friendlyDate(iso, lang) {
  try {
    const d = new Date(`${iso}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat(lang || 'en', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(d);
  } catch (e) { return iso; }
}

export async function createHost(deps) {
  const {
    loadModule,
    ui,      // already-constructed ui-controller.js instance — shared, not built here
    esc,     // from ui-controller.js's own exports
    log,     // content.js's _log
    warn,    // content.js's _warn
    settings, // () => { assistantEnabled, backendUrl, showInterventions }
    // Item S6/E4 follow-up. Both undefined/null for EVERY caller except
    // reading-bridge.js opening a document from the Assignments entry
    // point — content.js (every ordinary web page) never passes either,
    // so submitOutcome below stays a no-op there, unchanged from before
    // this item existed. assignmentId is the whole reading session's
    // context, established once at construction — not per-signal.
    assignmentId = null,
    // Ids of questions this reader was already asked outside the cards (the workspace's questions before and between
    // parts), so a card does not ask them again. A function, read each time.
    askedElsewhere = () => [],
    readerBusy = () => false, // the page has something of its own in front of the reader (a check, the end of the reading): no card on top
    onGrowth = null, // told when an answer moved an idea's plant, so a page can draw it again
    onAsked = null, // and the other way: told the id of each question a card shows
    // Picks the paragraph a scheduled quick check asks about (0 <= x < 1). Injectable for tests.
    random = Math.random,
    getSession = null,
    // BETA-FEEDBACK: which product is asking ('extension' or 'workspace').
    surface = 'extension',
    // Item DC-2's passive prerequisite-gap flag. Defaults to reporting
    // "unknown" (undefined), not false — a caller that never passed this
    // dependency at all (every caller before this item existed) has not
    // established that no explanation ever happened, only that it never
    // asked. outcomes.js already treats undefined as "field fully absent",
    // the same three-way shape `correct`/`substate` already use, so an
    // existing outcome body is byte-for-byte unchanged until a real
    // tracker (content.js's selection-explain.js) is actually wired in.
    // Optional extra tracker (content.js's selection-explain). host.js now tracks assistance itself at its
    // own fetchSummary chokepoint (see assistedKeys below), so the absence of this dependency no longer means
    // "unknown": every explanation surface in this host goes through that chokepoint.
    wasParagraphExplained = () => false,
    // Ordinary pages only: called with the list of the reader's own workspace documents that the ideas on this page
    // connect to (possibly empty). The caller shows it quietly (reading map entry and badge), never as a card.
    onConnections = null,
  } = deps;

  const s = () => settings() || {};
  const BACKEND_DEFAULT = self.ALCOIA_CONFIG.SUMMARIZE_URL;

  // ── Outcome reporting (item S6/E4 follow-up) ────────────────────────────
  // The SAME detection pipeline as ordinary reading, now also reporting
  // outward — no new gate here. Whatever already decided a struggle signal
  // or a question should fire (state-engine.js's transitions, intervention-
  // policy.js's per-paragraph budget, the coverage gate governing the
  // quiz/session-recall paths) is unchanged by this item; submitOutcome()
  // is purely a tap on signals that already passed through them, not a
  // second gate of its own. Fire-and-forget, one POST per discrete signal,
  // no batching — see outcomes.js's own header for the full reasoning on
  // that choice, made explicitly rather than guessed through.
  // ── Learner estimates (Stage B) ───────────────────────────────────────────
  // knowledgeUnitId -> { level, confidence, action, kind, reason } as last stated by the server. Read by
  // learnerEstimateFor() below, which orchestrator.js passes to the intervention policy. Never persisted.
  const learnerEstimates = new Map();
  // The question ladder belongs to the idea: where to start on a paragraph not answered yet, because of what the reader did on
  // another paragraph about the same idea (server: learnerModel/ideaLevel.js). Can go down as well as up.
  const ideaStart = new Map();
  const noteIdeaLevels = (list) => {
    for (const l of Array.isArray(list) ? list : []) {
      if (typeof l?.knowledgeUnitId === 'string' && ['recognition', 'free_recall', 'scenario'].includes(l.startLevel)) ideaStart.set(l.knowledgeUnitId, l.startLevel);
    }
  };
  const ideaName = (n) => (typeof n === 'string' ? n.trim().slice(0, 80) : '');
  function noteLearnerEstimate(e) {
    if (!e || typeof e.knowledgeUnitId !== 'string' || !e.knowledgeUnitId) return;
    if (e.action !== 'abstain' && e.action !== 'gather' && e.action !== 'intervene') return;
    learnerEstimates.set(e.knowledgeUnitId, {
      level: e.level, confidence: e.confidence, action: e.action, kind: e.kind, reason: e.reason,
      // What the learner has shown on the CONCEPT this paragraph belongs to, across every reading (labels only).
      ...(e.light === true ? { light: true } : {}),
      // A claim of the reading the learner has shown they hold, or an earlier one this paragraph rests on that they
      // have not: the document's own text, used only to aim an explanation (start from it / explain it first).
      ...(typeof e.heldIdea === 'string' && e.heldIdea.trim() ? { heldIdea: e.heldIdea.trim().slice(0, 400), heldIdeaName: ideaName(e.heldIdeaName) } : {}),
      ...(typeof e.prerequisiteIdea === 'string' && e.prerequisiteIdea.trim() ? { prerequisiteIdea: e.prerequisiteIdea.trim().slice(0, 400), prerequisiteIdeaName: ideaName(e.prerequisiteIdeaName) } : {}),
      ...(e.concept && typeof e.concept === 'object' ? { concept: e.concept } : {}),
      // Where the question ladder starts on this paragraph when nothing was answered on it this session.
      ...(['free_recall', 'scenario'].includes(e.startLevel) ? { startLevel: e.startLevel } : {}),
    });
  }
  /* What the answer did, under the card: the plant for the idea it was about, and, when it applies, the dated line about
   * having found it hard before. One quiet line, no score. A wrong answer adds nothing here: a plant never shrinks. */
  function noteAfterAnswer(r) {
    if (!r) return;
    const lang = uiLang();
    const icon = plantOf(r.growth?.stage)?.path ?? null;
    if (r.thenAndNow?.missedAt) {
      ui.addNoteToQuestionCard(t('then.line', lang, { date: friendlyDate(r.thenAndNow.missedAt, lang) }), { icon });
      if (!r.growth || r.growth.stage === r.growth.from) return; // the dated line already says it went well
    }
    const line = growthLine(r.growth, t, lang);
    if (line) ui.addNoteToQuestionCard(line, { icon });
    if (r.growth) { try { onGrowth?.(r.growth); } catch (e) { /* an extra */ } }
  }
  // The parts this reader leaves without settling them, shown once at the end of the reading (shared/left-open.js).
  const leftOpenModule = await loadModule('src/shared/left-open.js');
  const leftOpen = leftOpenModule.createLeftOpen({ readingId: assignmentId, storage: (() => { try { return chrome.storage.local; } catch (e) { return null; } })() });
  const askedAtEnd = new Set(); // questions the reader asked for from the list at the end of the reading
  /* One question about a part the reader left open, because they pressed "Ask me". A stored one when there is one left. */
  async function askAbout(el, index = null, ready = null) {
    const text = String(el?.innerText || el?.textContent || '').trim();
    const identity = computeIdentity(text);
    if (!text || !identity.knowledgeUnitId || !automaticInterventionGuard.tryAcquire()) return false;
    automaticInterventionGuard.release();
    lastNormalCardAt = Date.now(); // nothing else on top of the one they asked for
    let questions = ready || await fetchQuestions(text, { bankOnly: true });
    if (!questions.length) questions = await fetchQuestions(text, {});
    if (!questions.length) return false;
    const interventionId = interventionIdModule.generateInterventionId();
    const shown = questionCard.show(pickVariant(questions), {
      evidence: [], paragraphKey: identity.paragraphKey, knowledgeUnitId: identity.knowledgeUnitId, paragraphIndex: Number.isInteger(index) ? index : null,
      interventionId, passage: text, contextLine: contextLineFor(text),
    });
    if (!shown) return false;
    askedAtEnd.add(interventionId);
    reportIntervention(interventionId, identity.knowledgeUnitId, Number.isInteger(index) ? index : null, 'ask', text, 'retrieve');
    return true;
  }
  let submitOutcome = () => {};
  let submitReason = () => {};
  if (assignmentId && getSession) {
    // Routes through background.js instead of fetching directly — a
    // content-script fetch to server.alcoia.app carries the host page's
    // origin, which the server's CORS response rejects (see
    // src/shared/proxy-fetch.js's own header). outcomes.js's own code is
    // unchanged; only what it's given as fetchImpl differs.
    const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
    const outcomesModule = await loadModule('src/shared/outcomes.js');
    const outcomesManager = outcomesModule.createOutcomesManager({
      getSession,
      outcomesUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/outcomes`,
      fetchImpl: proxyFetchModule.backgroundFetchImpl,
    });
    submitReason = (fields) => { outcomesManager.submitReason(fields).catch(() => {}); };
    submitOutcome = (fields) => {
      // A session-recall review question (host.js's runSessionRecall, not
      // handleAsk) has no reliable numeric index — session-recall.js
      // keys everything by truncated text, never an ordinal — so this
      // guard is what keeps those answers from attempting (and always
      // failing) a submission, rather than special-casing that call site.
      if (!Number.isInteger(fields.paragraphIndex) || fields.paragraphIndex < 0) return;
      // Stage B: new evidence for this unit is on its way, so the copy of its estimate (which was decided
      // without it) is dropped now; the server's answer, when it carries one, replaces it. A failed or
      // memory-off submission simply leaves the unit without an estimate, i.e. the normal behaviour.
      if (fields.knowledgeUnitId && fields.questionId) learnerEstimates.delete(fields.knowledgeUnitId);
      return outcomesManager.submit(fields)
        .then((r) => {
          if (r && r.learnerEstimate) noteLearnerEstimate(r.learnerEstimate);
          noteIdeaLevels(r?.ideaLevels);
          try { noteAfterAnswer(r); } catch (e) { /* the note is optional */ }
          return r;
        })
        .catch(() => null);
    };
  }

  // Scroll-motion summaries and "this reader opened an explanation of an equation" events used to be sent from here. Nothing
  // ever read them, so they are no longer collected (24 December 2026, data minimisation).

  // ── Intervention reporting (intelligence-architecture audit, step 5) ────
  // Identical gate to submitOutcome/reportExplanationEvent above, for the
  // identical reason: the real endpoint (src/http/routes/interventions.js,
  // alcoiaServer) requires a real assignmentId and an active class seat, so
  // this stays a no-op for every ordinary content.js page — no intervention
  // is ever recorded server-side for ordinary, non-assignment reading,
  // exactly the same boundary submitOutcome already draws. Fires the moment
  // a question-bearing intervention actually reaches the screen (handleAsk/
  // runSessionRecall below), BEFORE any answer — see interventions.js's own
  // header for why this has to be its own call, not folded into
  // submitOutcome.
  let reportIntervention = () => {};
  if (assignmentId && getSession) {
    // Same routing reason as submitOutcome above.
    const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
    const interventionsModule = await loadModule('src/shared/interventions.js');
    const interventionsManager = interventionsModule.createInterventionsManager({
      getSession,
      interventionsUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/interventions`,
      fetchImpl: proxyFetchModule.backgroundFetchImpl,
    });
    // `text` (step 19): the exact bounded passage this intervention's own
    // identity/knowledgeUnitId was already computed from, at each call
    // site below — never re-fetched, never more than the one paragraph
    // already in hand. Optional, the same as every parameter above it —
    // see interventions.js's own header for the full reasoning.
    reportIntervention = (interventionId, knowledgeUnitId, paragraphIndex, type, text, policyAction) => {
      if (!interventionId) return;
      interventionsManager.submit({ interventionId, knowledgeUnitId, paragraphIndex, type, text, policyAction }).catch(() => {});
    };
  }

  let lastNormalCardAt = 0; // when a help / retention / focus card last appeared; read by the quick-check logic
  // Smooth reading (assigned readings only). A paragraph the reader leaves with no struggle signal and no card on it
  // is recorded once per session as a "read without difficulty" outcome (struggled: false, no question). Without it a
  // student who reads well leaves no trace, and the instructor cannot tell them from someone who never opened the
  // reading. It carries no text, only the paragraph number and its content hash, like every other outcome.
  const struggledUnits = new Set();
  const helpedUnits = new Set();
  const markedUnits = new Set(); // paragraphs with a mark in the margin: not known to be hard, so not called smooth either
  const smoothSent = new Set();
  const SMOOTH_MIN_WORDS = 20;
  const SMOOTH_MAX_WPM = 900; // faster than this is skimming, not reading, so it is not recorded as smooth
  // Variety on shared questions (assigned readings). The server keeps the questions for a passage for the whole class
  // (the class cache), so every student would otherwise see the same first question with the options in the same
  // order. Here each student gets one of those they have not been asked, chosen at random, with the
  // options shuffled. The answer is still reported by the option's ORIGINAL position (optionOrders), so the class
  // view's "same wrong answer" clustering means the same option for everyone. Outside an assigned reading nothing
  // changes: the first question, options as sent.
  const askedModule = await loadModule('src/shared/asked-questions.js');
  const askedQuestions = askedModule.createAskedQuestions();
  const askedListFor = (text) => (assignmentId ? `a:${assignmentId}` : computeIdentity(text).knowledgeUnitId);
  const askedLists = new WeakMap(); // question -> its list
  const optionOrders = new Map();
  // The id the card reports the answer under (question-card.js), so the answer can be mapped back.
  const cardQuestionId = (q) => cardModule.questionIdOf(q);
  function pickVariant(questions) {
    if (!Array.isArray(questions) || !questions.length) return undefined;
    if (!assignmentId) return questions[0];
    const q = questions[Math.min(questions.length - 1, Math.floor(random() * questions.length))]; // all new: fetchQuestions
    if (!q || !Array.isArray(q.options) || q.options.length < 2 || !Number.isInteger(q.answerIndex)) return q;
    const order = q.options.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = i - Math.min(i, Math.floor(random() * (i + 1))); // random() = 0 keeps the order (tests)
      [order[i], order[j]] = [order[j], order[i]];
    }
    optionOrders.set(cardQuestionId(q), order);
    // The question's misunderstanding labels (one per option) move with their options, so the label read for the
    // chosen option is the one for the option the student actually saw.
    const mistakes = Array.isArray(q.mistakes) && q.mistakes.length === q.options.length ? { mistakes: order.map((i) => q.mistakes[i]) } : {};
    const card = { ...q, options: order.map((i) => q.options[i]), answerIndex: order.indexOf(q.answerIndex), ...mistakes };
    askedLists.set(card, askedLists.get(q));
    return card;
  }
  const originalOption = (questionId, chosen) => {
    const order = questionId ? optionOrders.get(questionId) : null;
    return order && Number.isInteger(order[chosen]) ? order[chosen] : chosen;
  };
  // Any intervention reported (a question, an explanation, a review) means the reader has just had help or been
  // checked, so the scheduled quick-check window restarts (probeCovered is defined with the probe below).
  {
    const baseReport = reportIntervention;
    reportIntervention = (...args) => {
      // args[3] is the intervention type. Anything but a scheduled quick check is a "normal" card: note when it
      // appeared so a quick check keeps clear of it (see PROBE_QUIET_MS).
      try { if (args[3] !== 'probe' && args[3] !== 'return_check') lastNormalCardAt = Date.now(); probeCovered(); } catch (e) { /* defined later; never blocks reporting */ }
      // The card's kind, for this learner's own profile and the local log. args[6] names a kind the wire type cannot
      // (a 'focus' card is an ordinary 'ask' on the wire).
      try { noteCardShown(args[0], args[6] || (args[3] === 'ask' ? (args[5] === 'repair' ? 'repair' : args[5] === 'explain' ? 'explain' : 'ask') : args[3])); } catch (e) { /* never blocks reporting */ }
      try { if (args[1]) helpedUnits.add(args[1]); } catch (e) { /* never blocks reporting */ }
      try { betaFeedback?.noteCard(args[0], { type: args[6] || (args[3] === 'ask' ? (args[5] === 'repair' || args[5] === 'explain' ? 'explain' : 'ask') : args[3]), policyAction: args[5], unitId: args[1], text: args[4] }); } catch (e) { /* BETA-FEEDBACK */ }
      return baseReport(...args);
    };
  }

  // ── Retention due-list (intelligence-architecture audit, step 7 built,
  // step 10 context-scoped, step 27 refreshed) ───────────────────────────
  // Same account-only gate as every reporting manager above -- there is no
  // "account session without an assignment" path in this extension today,
  // so this reuses that exact boundary rather than inventing a new one.
  // Keyed by knowledgeUnitId so checkRetentionCandidate (below, near
  // handleAsk) can do a cheap Map lookup per paragraph read, rather than a
  // linear scan.
  //
  // STEP 10: dueUrl is built per-assignment, the same way
  // interventionsUrl/explanationEventsUrl already are above, not a flat
  // config constant -- Knowledge State (and its due-list route) is scoped
  // by (account, assignment, knowledge unit), so a due candidate fetched
  // here is only ever due WITHIN this one assignmentId, never blended with
  // any other assignment the same account may have used the same content
  // in.
  //
  // STEP 27: a genuine mid-session staleness gap, found by investigation,
  // not assumed. retention.js's own header (pre-step-27) disclosed this due
  // list was "fetched ONCE... never re-fetched mid-session... a knowledge
  // unit that becomes due after this call simply isn't picked up until the
  // next session." That is real staleness, not a hypothetical: retention
  // intervals are measured in whole DAYS (RETENTION_INTERVAL_DAYS,
  // alcoiaServer), but a single reading session on one long document (a
  // multi-page PDF through reading-bridge.js, or a long SPA-style article)
  // can itself run long enough for a knowledge unit to cross from "not yet
  // due" to "due" purely from wall-clock time passing, with no outcome of
  // this session's own causing it. Fixed with the smallest additive
  // change: refreshRetentionDue() below is the exact same fetch this block
  // already made once, now also run on a periodic timer. No second
  // retention store, no second scheduler, no change to the server contract
  // or to evaluateRetentionCandidate() itself -- a refresh only ever
  // updates this Map's data; the only place that ever turns a due entry
  // into an actual interruption is still checkRetentionCandidate(), via
  // the same policy gate as before.
  //
  // presentedRetentionUnits guards the one real race a periodic refresh
  // introduces: advanceRetentionSchedule() only runs once the LEARNER'S
  // OUTCOME for a presented retention item is submitted and graded
  // server-side, which can be well after checkRetentionCandidate() already
  // presented it (the reader is still looking at the card, or hasn't
  // answered yet) -- until that outcome lands, the server's own
  // next_retrieval_at for that knowledge unit is still in the past, so a
  // refresh in that window would see it as "still due" and would otherwise
  // resurrect it into dueKnowledgeUnits, undoing checkRetentionCandidate's
  // own belt-and-suspenders delete (below) and risking a second retention
  // ask for the same knowledge unit at a different paragraph position
  // while the first is still pending. This Set, not the Map, is what
  // actually has to survive a refresh for that guarantee to hold.
  const RETENTION_DUE_REFRESH_MS = 600_000; // 10 minutes -- see comment above: ample resolution against a day-scale schedule, not "continuous polling".
  const dueKnowledgeUnits = new Map();
  const presentedRetentionUnits = new Set();
  let retentionManager = null;
  // Deliberately NO assistantEnabled check in here -- this function is also
  // the original one-time construction-time fetch (unchanged from before
  // this item), which has never gated on assistantEnabled: a reader who
  // starts a session with the assistant off but switches it on mid-session
  // (settings are read live, s() above) should find dueKnowledgeUnits
  // already populated the moment checkRetentionCandidate starts being
  // reachable, not empty until some later refresh tick happens to run. The
  // periodic timer below applies its own assistantEnabled check instead,
  // purely to skip a pointless network call per tick while disabled.
  async function refreshRetentionDue() {
    if (!retentionManager) return;
    try {
      const result = await retentionManager.getDue();
      if (!result.ok) return;
      for (const c of result.candidates) {
        if (!c || typeof c.knowledgeUnitId !== 'string' || !c.knowledgeUnitId) continue;
        if (presentedRetentionUnits.has(c.knowledgeUnitId)) continue; // see presentedRetentionUnits comment above
        dueKnowledgeUnits.set(c.knowledgeUnitId, { retentionStage: c.retentionStage, nextRetrievalAt: c.nextRetrievalAt });
      }
    } catch (e) {}
  }
  let learnerEstimatesManager = null;
  // Prediction prompts (see shared/predictions.js) and what this page has read and shown. Never persisted or sent.
  let predictions = [];
  let predictionToOffer = () => null;
  const predictionReadUnits = new Set();
  const predictionsShown = new Set();
  const predictionsWritten = new Map(); // unitId of the paragraph that settles it -> what the reader expected; this tab only
  // Transfer checks the server says are still needed: knowledgeUnitId -> { level, tier, focus }. The server decides
  // WHETHER (a unit explained or repaired whose idea has not yet been shown to carry over) and the tier from its own
  // clock; the page adds the spacing it alone can see (transfer-check.js). transferPreferred: the instructor's focus
  // (application depth) asks that a transfer check go ahead of a plain retrieval when both are possible.
  const transferHints = new Map();
  let transferPreferred = false;
  let lastEstimatesAt = 0;
  async function refreshLearnerEstimates() {
    if (!learnerEstimatesManager) return;
    try {
      lastEstimatesAt = Date.now();
      const result = await learnerEstimatesManager.getEstimates();
      if (!result.ok) return; // keep whatever we had; never invent an estimate
      learnerEstimates.clear();
      ideaStart.clear();
      noteIdeaLevels(result.ideaLevels);
      transferHints.clear();
      transferPreferred = result.transferPreferred === true;
      for (const e of result.estimates) {
        noteLearnerEstimate(e);
        if (e && e.transferCheck === true && typeof e.knowledgeUnitId === 'string' && (e.transferTier === 'same_session' || e.transferTier === 'delayed')) {
          transferHints.set(e.knowledgeUnitId, { level: e.transferLevel === 'recall' ? 'recall' : 'application', tier: e.transferTier, focus: e.transferFocus === true });
        }
      }
    } catch (e) {}
  }
  let retentionRefreshTimer = null;
  if (assignmentId && getSession) {
    // Same routing reason as submitOutcome above.
    const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
    const retentionModule = await loadModule('src/shared/retention.js');
    retentionManager = retentionModule.createRetentionManager({
      getSession,
      dueUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/knowledge-state/due`,
      fetchImpl: proxyFetchModule.backgroundFetchImpl,
    });
    await refreshRetentionDue(); // the original, one-time fetch this block always made, unconditional as before
    // Stage B: the learner's estimates for this assignment, fetched with the same gate and on the same cadence.
    const estimatesModule = await loadModule('src/shared/learner-estimates.js');
    learnerEstimatesManager = estimatesModule.createLearnerEstimatesManager({
      getSession,
      estimatesUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/knowledge-state/estimates`,
      fetchImpl: proxyFetchModule.backgroundFetchImpl,
    });
    await refreshLearnerEstimates();
    // "Before you read on" prompts from the reading's document graph (document content only, nothing reported).
    try {
      const predictionsModule = await loadModule('src/shared/predictions.js');
      predictionToOffer = predictionsModule.predictionToOffer;
      predictions = await predictionsModule.createPredictionsManager({
        getSession,
        predictionsUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/predictions`,
        fetchImpl: proxyFetchModule.backgroundFetchImpl,
      }).getPredictions();
    } catch (e) { predictions = []; }
    // Step 27: the periodic half. Not covered by installListeners()'s own
    // AbortSignal (orchestrator.js's own idleTimer isn't either, for the
    // identical reason stated there: "the content script lives as long as
    // the page") -- stopRetentionRefresh is exposed below regardless, same
    // "owned here, so the ability to stop it belongs here too, even though
    // nothing calls it today" precedent orchestrator.js's own stop() sets.
    retentionRefreshTimer = setInterval(() => {
      if (!s().assistantEnabled) return; // mirrors checkRetentionCandidate's own first real check -- skip this tick's call, not the construction-time one above.
      refreshRetentionDue();
      refreshLearnerEstimates();
    }, RETENTION_DUE_REFRESH_MS);
  }
  function stopRetentionRefresh() {
    if (retentionRefreshTimer) clearInterval(retentionRefreshTimer);
    retentionRefreshTimer = null;
  }

  // Cards the reader pinned at the last read of this document come back, the way the document comes back to the page
  // they were on. Kept on this device only (pinned-cards.js). A pinned question nobody had answered is shown again so it
  // can be answered; any other card comes back as a plain copy. Closing a card removes it for good. Not run when the
  // assistant is off or interventions are hidden.
  function restorePinnedCards() {
    if (!s().assistantEnabled || s().showInterventions === false) return;
    if (typeof ui.restorePinned !== 'function') return;
    ui.restorePinned({
      restoreQuestion: (restore) => questionCard.show(restore.question, { ...restore.context, restored: true }),
    }).catch(() => {});
  }
  setTimeout(restorePinnedCards, 1500);

  // ── Teaching focus (instructor Teaching Intent, ASSIGNED readings only) ──
  // Hashes of paragraphs the instructor marked important. Fetched once, and only when there is an
  // assignment, so ordinary web pages never ask. It never creates a new kind of interruption:
  // checkRetentionCandidate below applies it through the same policy, guard, cooldown and
  // dismissal backoff as a due item, and skips it while the reader is struggling or drifting.
  // unitId -> mode: 'normal' (a check), 'light' (one short check on an idea the learner knows but has not yet shown they
  // retain), 'support' (an explanation first) or 'repair' (a direct correction). The server decides the mode from what
  // THIS learner has shown on the concept across every reading; nothing here ever sees the instructor's wording.
  const focusKnowledgeUnits = new Map();
  let focusLevelBias = null; // 'recall' | 'application' | null, from the instructor's depth
  if (assignmentId && getSession) {
    const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
    const focusModule = await loadModule('src/shared/teaching-focus.js');
    const focusManager = focusModule.createTeachingFocusManager({
      getSession,
      focusUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/teaching-focus`,
      fetchImpl: proxyFetchModule.backgroundFetchImpl,
    });
    try {
      const result = await focusManager.getFocus();
      if (result.ok) {
        for (const u of result.units) focusKnowledgeUnits.set(u.unitId, u.mode);
        focusLevelBias = result.levelBias || null;
      }
    } catch (e) {}
  }

  // ── Explanations written by people (ASSIGNED readings only) ───────────────────────────────────────────────
  // What the instructor added for readers who are still stuck after alcoia's own help (shared/sources.js). Never the first
  // help, never on an ordinary web page, and nothing at all when the instructor added nothing.
  let sourcesManager = null;
  const shownSources = new Set();
  if (assignmentId && getSession) {
    try {
      const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
      const sourcesModule = await loadModule('src/shared/sources.js');
      sourcesManager = sourcesModule.createSourcesManager({
        getSession,
        sourcesUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/sources/for`,
        fetchImpl: proxyFetchModule.backgroundFetchImpl,
      });
    } catch (e) { /* sources are an extra */ }
  }
  async function nextSource(knowledgeUnitId, kind) {
    if (!sourcesManager) return null;
    return (await sourcesManager.forUnit(knowledgeUnitId, kind)).find((x) => !shownSources.has(x.id)) || null;
  }
  function showSourceCard(source, context = {}) {
    if (!source || shownSources.has(source.id)) return false;
    const shown = questionCard.showSource(source, {
      ...context,
      onOpen: () => poolAdd('source_opened', source.type),
      onFeedback: (helped) => { poolAdd(helped ? 'source_helped' : 'source_not_helped', source.type); },
    });
    if (shown) { shownSources.add(source.id); poolAdd('source_shown', source.type); }
    return shown;
  }

  // ── Exposure (ASSIGNED readings only) ────────────────────────────────────────────────────────────────────
  // Which ideas the reader has MET is learned from ordinary reading, not only from questions: each paragraph the reader
  // actually read is reported once per page load, as its content-hash id, in small batches. The server turns that into
  // one encounter per idea and keeps no per-paragraph or per-time record. Needs an account with learner memory on.
  let exposureReporter = null;
  if (assignmentId && getSession) {
    try {
      const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
      const exposureModule = await loadModule('src/shared/exposure.js');
      exposureReporter = exposureModule.createExposureReporter({
        getSession,
        exposureUrl: `${self.ALCOIA_CONFIG.ASSIGNMENTS_URL}/${encodeURIComponent(assignmentId)}/exposure`,
        fetchImpl: proxyFetchModule.backgroundFetchImpl,
      });
    } catch (e) { /* exposure is an enhancement */ }
  }

  const {
    reservePopup, showPopup, closePopup, highlightElement,
    showNudge, showSimulateToast, showStatusToast,
  } = ui;

  // ── AI-call infrastructure ────────────────────────────────────────────
  const diagLogModule = await loadModule('src/shared/diag-log.js');
  const diagLog = diagLogModule.createDiagLog();
  const decisionLogModule = await loadModule('src/shared/decision-log.js');
  const decisionLog = decisionLogModule.createDecisionLog();
  // Ordinary web pages (no assignment): which ideas this reader grasps, kept on this device only. The module has no
  // network code; see shared/device-concepts.js. Assigned readings use the account's server-side concept memory instead.
  let deviceConcepts = null;
  if (!assignmentId) {
    try { deviceConcepts = (await loadModule('src/shared/device-concepts.js')).createDeviceConcepts(); deviceConcepts.load(); } catch (e) { deviceConcepts = null; }
  }
  // Connections to the reader's own workspace documents (ordinary pages only). Matching is done here, on this device,
  // from the ideas device-concepts.js detected on this page; the only request is the account's own document idea list
  // (see shared/document-connections.js). It never interrupts: it hands a list to onConnections and nothing else.
  let documentConnections = null;
  if (!assignmentId && onConnections) {
    try {
      const sessionModule = await loadModule('src/shared/session.js');
      const entitlementsModule = await loadModule('src/shared/entitlements.js');
      const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
      const connectionsModule = await loadModule('src/shared/document-connections.js');
      const sessionManager = sessionModule.createSessionManager({ fetchImpl: proxyFetchModule.backgroundFetchImpl });
      const entitlements = entitlementsModule.createEntitlementsManager({
        getSession: sessionManager.getSession,
        entitlementsUrl: self.ALCOIA_CONFIG.ENTITLEMENTS_URL,
        fetchImpl: proxyFetchModule.backgroundFetchImpl,
      });
      documentConnections = connectionsModule.createDocumentConnections({
        getSession: sessionManager.getSession,
        hasFeature: entitlements.hasFeature,
        fetchImpl: proxyFetchModule.backgroundFetchImpl,
        url: self.ALCOIA_CONFIG.DOCUMENT_CONCEPTS_URL,
        workspaceOrigin: self.ALCOIA_CONFIG.READER_ORIGIN,
      });
    } catch (e) { documentConnections = null; }
  }
  let lastConnectionsKey = '';
  let lastConnectionsAt = 0;
  let connectionsBusy = false;
  const CONNECTIONS_MIN_GAP_MS = 15000;
  async function checkConnections() {
    if (!documentConnections || !deviceConcepts || !onConnections) return;
    if (s().showConnections === false || !s().assistantEnabled) return;
    if (connectionsBusy || Date.now() - lastConnectionsAt < CONNECTIONS_MIN_GAP_MS) return;
    const ideas = deviceConcepts.pageIdeas();
    if (!ideas.length) return;
    const key = ideas.map((i) => i.key).sort().join('|');
    if (key === lastConnectionsKey) return;
    connectionsBusy = true;
    lastConnectionsAt = Date.now();
    try {
      const list = await documentConnections.find(ideas);
      lastConnectionsKey = key;
      // A snooze keeps even this quiet entry away until it ends; the next new idea asks again.
      if (list.length && await snoozeControl.isActive()) { lastConnectionsKey = ''; return; }
      onConnections(list);
    } finally { connectionsBusy = false; }
  }

  // The basis of the detection behind the most recently shown card, so a later dismissal or answer can be
  // attributed to it. Short internal tags only, never content.
  let lastShownBasis = null;

  // ── Automatic-intervention concurrency guard (Step 12A) ─────────────────
  // Shared between handleAsk() and checkRetentionCandidate() below — see
  // automatic-intervention-guard.js's own header for why those two
  // specifically need one shared lock. Session recall, quiz, and every
  // manual fetchSummary call are reader-initiated and never acquire this.
  const automaticInterventionGuardModule = await loadModule('src/content/automatic-intervention-guard.js');
  const automaticInterventionGuard = automaticInterventionGuardModule.createAutomaticInterventionGuard();
  const tokenUrl = () => {
    try { return new URL('/api/token', s().backendUrl || BACKEND_DEFAULT).href; }
    catch (e) { return self.ALCOIA_CONFIG.TOKEN_URL; }
  };
  // Item 43: callBackend()/installToken extracted to src/shared/backend-client.js
  // so quiz.js (a normal extension page, not this content-script host) can
  // reach the grading endpoint the same way, without duplicating the
  // token/retry logic — see that file's own header.
  const backendClientModule = await loadModule('src/shared/backend-client.js');
  const { callBackend, installToken } = backendClientModule.createBackendClient({ getTokenUrl: tokenUrl, diagLog });

  // ── The learner's own adaptive profile, the local log by card type, and the anonymous pool ─────────────────────
  // What each kind of card (ask, explain, repair, retention, probe, return_check, focus, session_recall) did for THIS
  // learner is counted and sent to their ACCOUNT (src/shared/policy-profile.js), so what the system learns about how
  // they like to be helped follows them to any device and shapes the intervention policy (intervention-policy.js
  // setAdaptation). Counts only: no page, text or time. The same events go into the local decision log with the card
  // type, and, when the SERVER says the evidence pool is on, into anonymous daily counters (pool-counters.js).
  const QUICK_DISMISS_MS = 4000;
  const cardsShown = new Map(); // interventionId -> { type, at, state, basis }
  let betaFeedback = null; // BETA-FEEDBACK
  let betaLabels = null; // BETA-FEEDBACK
  let lastCardId = null;
  let policyProfileManager = null;
  let styleModule = null;
  // Which paragraphs were explained this page session and in which style (memory only), for the transfer check.
  let transferTracker = null;
  const pendingTransfer = new Map(); // interventionId -> { unitId, tier } for a transfer question on screen
  const transferDeclined = new Set(); // units whose transfer question the reader dismissed this session: not asked again
  let poolReporter = null;
  let adaptationTimer = null;
  let visibilityHandler = null;
  const profileRecord = (e) => { try { policyProfileManager?.record(e); } catch (err) {} };
  const holdCounted = new Map();
  const poolAdd = (metric, dimension) => { try { poolReporter?.add(metric, dimension, 1); } catch (err) {} };
  function noteCardShown(interventionId, type) {
    if (!interventionId || !type) return;
    const card = { type, at: Date.now(), state: null, basis: null, logged: false };
    cardsShown.set(interventionId, card);
    if (cardsShown.size > 60) cardsShown.delete(cardsShown.keys().next().value);
    lastCardId = interventionId;
    profileRecord({ scope: 'card', key: type, shown: 1 });
    poolAdd('card_shown', type);
    // A detector-triggered card is logged once, by orchestrator.js's own 'shown' entry (which carries the detector's side),
    // and gets its card type from here. Any other card (a review, a quick check, a focus card) has no such entry, so it is
    // logged here once that has had its chance to arrive.
    setTimeout(() => { if (!card.logged) { card.logged = true; try { decisionLog.record({ kind: 'shown', cardType: type }); } catch (err) {} } }, 0);
  }
  function noteCardAnswered(record) {
    const c = cardsShown.get(record?.interventionId);
    if (!c) return;
    const correct = record.correct === true ? 1 : 0;
    profileRecord({ scope: 'card', key: c.type, answered: 1, correct });
    if (c.state) profileRecord({ scope: 'detector', key: `${c.state}:${c.basis ?? 'unknown'}`, answered: 1, correct });
    poolAdd('card_answered', c.type);
    // Detector measurement: a detector-triggered card, or a probe on an on-pace paragraph, answered wrong (or "I don't
    // know", or right but guessed) versus right and sure. Counts by state and detection basis; a proxy, not accuracy.
    try {
      const basis = ['personal_z', 'personal_ratio', 'generic'].includes(c.basis) ? c.basis : 'unknown';
      const where = c.type === 'probe' ? `on_pace:${basis}` : c.state && ['struggling', 'drifting'].includes(c.state) ? `${c.state}:${basis}` : null;
      const wrong = record.correct === false || record.dontKnow === true || (record.correct === true && record.confidence === 'guess');
      const rightSure = record.correct === true && record.confidence === 'high';
      if (where && (wrong || rightSure)) {
        const kind = c.type === 'probe' ? 'probe' : 'flag';
        poolAdd(`${kind}_${wrong ? 'wrong' : 'right_sure'}`, where);
        try { decisionLog.record({ kind: 'answered', basis: c.basis ?? null, cardType: `${kind}_${wrong ? 'wrong' : 'right_sure'}` }); } catch (e) {}
      }
    } catch (e) {}
    cardsShown.delete(record.interventionId);
    return c.type;
  }
  function noteCardDismissed(record) {
    const c = cardsShown.get(record?.interventionId);
    if (!c) return;
    const quick = Date.now() - c.at < QUICK_DISMISS_MS ? 1 : 0;
    profileRecord({ scope: 'card', key: c.type, dismissed: 1, quickDismissed: quick });
    if (c.state) profileRecord({ scope: 'detector', key: `${c.state}:${c.basis ?? 'unknown'}`, dismissed: 1, quickDismissed: quick });
    poolAdd('card_dismissed', c.type);
    if (quick) poolAdd('card_quick_dismissed', c.type);
    cardsShown.delete(record.interventionId);
    return c.type;
  }
  // Called when a detector-triggered card has just been shown: ties it to the reading state that justified it.
  function noteDetectorShown(state, basis) {
    const c = cardsShown.get(lastCardId);
    if (!c || !state) return;
    c.state = state;
    c.basis = basis ?? null;
    try { betaFeedback?.noteDetector(lastCardId, state, basis); } catch (e) { /* BETA-FEEDBACK */ }
    profileRecord({ scope: 'detector', key: `${state}:${basis ?? 'unknown'}`, shown: 1 });
  }
  // The reader said they were struggling while the detector saw nothing: a missed detection (a proxy, not a measure).
  function noteSelfReport(previousState) {
    if (!previousState || ['on_pace', 'skimming', 'unknown'].includes(previousState)) profileRecord({ scope: 'detector', key: 'quiet', selfReports: 1 });
  }
  // What the signals had shown in the minute before the reader said it themselves (signals/signal-names.js). Counts only, and only once
  // the server says it may be counted (`beforeReport` in the profile): until then nothing is kept or sent.
  function noteBeforeReport(before) {
    const said = askedAbout?.doubted && Date.now() - askedAbout.at < 2000 ? 'doubt' : lastReported;
    if (!said) return;
    if (!policyProfileManager?.getProfile?.().beforeReport) return;
    const names = Array.isArray(before) && before.length ? before : ['nothing'];
    profileRecord({ scope: 'detector', key: 'before:report', selfReports: 1 });
    for (const n of names) { profileRecord({ scope: 'detector', key: `before:${n}`, selfReports: 1 }); poolAdd('before_report', `${said}:${n}`); }
  }
  // WAYS OF EXPLAINING. Which style worked for this learner is learned from their own results: what they say ("Did this
  // help?") and what happens next (a later question on the same passage, answered correctly or not). Counts go to their
  // account profile and, anonymously, to the pool. Nothing is stored about the passage.
  const styleFollow = new Map(); // paragraphKey -> 'mode:style' awaiting the next answered question on that passage
  // What help each paragraph has already had this session, so a reader who still needs help there gets a DIFFERENT kind
  // (a style they have not seen, or a connection note instead of a plain explanation). Bounded; never sent anywhere.
  const paragraphHelp = new Map(); // paragraphKey -> Set of 'relate' | '_default' | a style name
  function helpUsedOn(paragraphKey) { return paragraphKey ? (paragraphHelp.get(paragraphKey) || new Set()) : new Set(); }
  function noteHelpUsed(paragraphKey, token) {
    if (!paragraphKey || !token) return;
    const set = paragraphHelp.get(paragraphKey) || new Set();
    set.add(token);
    if (token !== 'relate') set.add(`#${[...set].filter((t) => t.startsWith('#')).length + 1}`); // counts cards even when two share a layout
    paragraphHelp.set(paragraphKey, set);
    if (paragraphHelp.size > 60) paragraphHelp.delete(paragraphHelp.keys().next().value);
  }
  function pickExplanationStyle(mode, unitId, paragraphKey, prefer = null) {
    try {
      const list = policyProfileManager?.getProfile?.().styles?.[mode];
      // After a failed transfer check with no tap of the reader's own, the next explanation of this paragraph tries a
      // different style (the next best; under-tested ones still come up sometimes). So does any later card on a
      // paragraph that has already had help: never the same layout again while another is left.
      const failed = unitId ? transferTracker?.avoidStyleFor(unitId) : null;
      const avoid = [failed, ...helpUsedOn(paragraphKey)].filter(Boolean);
      return styleModule ? styleModule.chooseStyle(list, Math.random, { names: styleModule.styleNamesFor?.(self.ALCOIA_CONFIG), ...(avoid.length ? { avoid } : {}), ...(prefer ? { prefer } : {}) }) : null;
    } catch (e) { return null; }
  }
  function noteStyleShown(mode, style, paragraphKey) {
    const key = `${mode}:${style}`;
    profileRecord({ scope: 'style', key, shown: 1 });
    poolAdd('style_shown', key);
    if (paragraphKey) {
      styleFollow.set(paragraphKey, key);
      if (styleFollow.size > 40) styleFollow.delete(styleFollow.keys().next().value);
    }
  }
  function noteStyleFeedback(mode, style, helped) {
    const key = `${mode}:${style}`;
    profileRecord({ scope: 'style', key, [helped ? 'helped' : 'notHelped']: 1 });
    poolAdd(helped ? 'style_helped' : 'style_not_helped', key);
  }
  function noteStyleFollowed(record) {
    const key = record?.paragraphKey ? styleFollow.get(record.paragraphKey) : null;
    if (!key) return;
    styleFollow.delete(record.paragraphKey);
    profileRecord({ scope: 'style', key, answered: 1, ...(record.correct === true ? { correct: 1 } : {}) });
  }
  // Generation that failed (a question, an explanation, a grading call), counted anonymously by kind.
  function noteGenerationFailure(kind) { poolAdd('generation_failure', kind); }
  try {
    const sessionModule = await loadModule('src/shared/session.js');
    const proxyFetchModule = await loadModule('src/shared/proxy-fetch.js');
    const profileModule = await loadModule('src/shared/policy-profile.js');
    const poolModule = await loadModule('src/shared/pool-counters.js');
    styleModule = await loadModule('src/shared/explanation-style.js');
    if (assignmentId) transferTracker = (await loadModule('src/shared/transfer-check.js')).createTransferTracker();
    const profileGetSession = getSession || sessionModule.createSessionManager().getSession;
    policyProfileManager = profileModule.createPolicyProfileManager({
      getSession: profileGetSession,
      profileUrl: self.ALCOIA_CONFIG.LEARNER_POLICY_PROFILE_URL,
      eventsUrl: self.ALCOIA_CONFIG.LEARNER_POLICY_EVENTS_URL,
      fetchImpl: proxyFetchModule.backgroundFetchImpl,
      onChange: (p) => { try { orchestratorRef?.interventionPolicy.setAdaptation(p); } catch (err) {} },
    });
    poolReporter = poolModule.createPoolReporter({
      callBackend,
      fetchImpl: proxyFetchModule.backgroundFetchImpl,
      statusUrl: self.ALCOIA_CONFIG.POOL_STATUS_URL,
      countersUrl: self.ALCOIA_CONFIG.POOL_COUNTERS_URL,
    });
    // Counts left over from an earlier page are sent first, then the profile is read; neither blocks reading.
    policyProfileManager.flush().then(() => policyProfileManager.load()).catch(() => {});
    const flushAdaptation = () => { try { policyProfileManager.flush(); poolReporter.flush(); exposureReporter?.flush(); } catch (err) {} };
    adaptationTimer = setInterval(flushAdaptation, 60_000);
    visibilityHandler = () => { if (document.visibilityState === 'hidden') flushAdaptation(); };
    try { document.addEventListener('visibilitychange', visibilityHandler); } catch (err) {}
  } catch (e) { /* adaptation is an enhancement: without it the policy keeps its starting values */ }
  function stopAdaptationSync() {
    if (adaptationTimer) clearInterval(adaptationTimer);
    adaptationTimer = null;
    try { if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler); } catch (err) {}
    visibilityHandler = null;
  }

  // BETA-FEEDBACK (start): the beta question asked once at the end of a reading. Remove this block, the
  // betaFeedback calls marked BETA-FEEDBACK above and below, and src/shared/beta-feedback.js when the beta ends.
  try {
    const betaModule = await loadModule('src/shared/beta-feedback.js');
    const betaSessionModule = await loadModule('src/shared/session.js');
    const betaProxy = await loadModule('src/shared/proxy-fetch.js');
    betaFeedback = betaModule.createBetaFeedback({
      getSession: getSession || betaSessionModule.createSessionManager().getSession,
      fetchImpl: betaProxy.backgroundFetchImpl,
      statusUrl: self.ALCOIA_CONFIG.BETA_FEEDBACK_STATUS_URL,
      postUrl: self.ALCOIA_CONFIG.BETA_FEEDBACK_URL,
      surface,
      assignmentId,
    });
    betaLabels = { cards: betaModule.CARD_LABEL, situations: betaModule.SITUATIONS, frequency: betaModule.FREQUENCY };
  } catch (e) { betaFeedback = null; }

  async function maybeAskBeta() {
    try {
      if (!betaFeedback || !s().assistantEnabled || !(await betaFeedback.shouldAsk())) return;
      showBetaQuestion();
    } catch (e) { /* a beta question never gets in the way */ }
  }

  function showBetaQuestion() {
    const fingerprint = 'beta-question';
    const root = reservePopup(fingerprint);
    if (!root) return;
    betaFeedback.markAsked();
    const close = () => closePopup(root, fingerprint);
    const ago = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? 'just now' : m === 1 ? '1 min ago' : `${m} min ago`; };
    const frame = (inner, actions) => `
      <div class="sra-controls"><button class="sra-ctrl-btn sra-close-btn" title="Close">✕</button></div>
      <div class="sra-popup-body"><div class="sra-beta-tag">Beta question</div>${inner}</div>
      <div class="sra-popup-divider"></div>
      <div class="sra-actions">${actions}</div>
      <button type="button" class="sra-beta-off">Don't ask me these again</button>`;
    const wire = () => {
      root.querySelector('.sra-close-btn').onclick = close;
      root.querySelector('.sra-beta-off').onclick = () => { betaFeedback.turnOff(); close(); };
    };
    const thanks = () => {
      root.innerHTML = frame('<div class="sra-q-text">Thank you. This helps us decide when Alcoia should stay quiet.</div>',
        '<button class="sra-btn sra-btn-secondary sra-beta-done">Close</button>');
      wire();
      root.querySelector('.sra-beta-done').onclick = close;
    };
    const finish = (answer, card, situation, note) => {
      betaFeedback.send('wrong_moment', answer, { card, situation, note });
      // A card the reader says came at a bad time also counts against that detector in their own profile.
      if (answer === 'yes' && card?.state) profileRecord({ scope: 'detector', key: `${card.state}:${card.basis ?? 'unknown'}`, dismissed: 1 });
      thanks();
    };
    const askSituation = (card) => {
      root.innerHTML = frame(
        `<div class="sra-q-text">What was going on?</div>
         <div class="sra-beta-list">${betaLabels.situations.map(([k, label]) => `<button type="button" class="sra-beta-choice" data-k="${esc(k)}">${esc(label)}</button>`).join('')}</div>
         <label class="sra-beta-note-label">Anything else? (optional)<textarea class="sra-beta-note" maxlength="500" rows="2"></textarea></label>`,
        '<button class="sra-btn sra-btn-primary sra-beta-send">Send</button>');
      wire();
      let situation = null;
      root.querySelectorAll('.sra-beta-choice').forEach((b) => {
        b.onclick = () => {
          situation = b.dataset.k;
          root.querySelectorAll('.sra-beta-choice').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        };
      });
      root.querySelector('.sra-beta-send').onclick = () => finish('yes', card, situation, root.querySelector('.sra-beta-note').value);
    };
    const askWhich = () => {
      const cards = betaFeedback.list().slice(-8).reverse();
      root.innerHTML = frame(
        `<div class="sra-q-text">Which one?</div>
         <div class="sra-beta-list">${cards.map((c, i) => `<button type="button" class="sra-beta-choice" data-i="${i}"><strong>${esc(betaLabels.cards[c.type] || 'Card')}</strong>${c.words ? ` <span>“${esc(c.words)}”</span>` : ''} <em>${esc(ago(c.at))}</em></button>`).join('')}
         <button type="button" class="sra-beta-choice" data-i="-1">I'm not sure which</button></div>`,
        '');
      wire();
      root.querySelectorAll('.sra-beta-choice').forEach((b) => {
        b.onclick = () => askSituation(Number(b.dataset.i) >= 0 ? cards[Number(b.dataset.i)] : null);
      });
    };
    const askMoment = () => {
      root.innerHTML = frame('<div class="sra-q-text">Did Alcoia interrupt you at a bad time on this page?</div>',
        `<button class="sra-btn sra-btn-secondary" data-a="yes">Yes</button>
         <button class="sra-btn sra-btn-secondary" data-a="no">No</button>
         <button class="sra-btn sra-btn-secondary" data-a="not_sure">Not sure</button>`);
      wire();
      root.querySelectorAll('[data-a]').forEach((b) => {
        b.onclick = () => (b.dataset.a === 'yes' ? askWhich() : finish(b.dataset.a, null, null, null));
      });
    };
    // First: how often. Then: was any card at a bad time.
    root.innerHTML = frame('<div class="sra-q-text">How often did Alcoia interrupt you on this page?</div>',
      (betaLabels.frequency || []).map(([k, label]) => `<button class="sra-btn sra-btn-secondary" data-f="${esc(k)}">${esc(label)}</button>`).join(''));
    wire();
    root.querySelectorAll('[data-f]').forEach((b) => {
      b.onclick = () => { betaFeedback.send('interruptions', b.dataset.f); askMoment(); };
    });
    showPopup(root, null);
  }
  // BETA-FEEDBACK (end)

  // Item 38: bug backstop, not entitlement enforcement — see the project notes'
  // "Client-side AI-call rate limiting" section for the full reasoning.
  const _summaryCache = new Map();
  // In an assigned reading the explaining modes ask for three versions of the same explanation in one call (the class
  // shares the stored answer). Each student's device shows one it has not shown yet, at random, so two students who need
  // the same passage in the same style do not read the same words, and a second explanation of a passage reads differently.
  const VERSIONED_MODES = new Set(['explain_more', 'simplify', 'repair', 'relate']);
  const _versionsShown = new Map(); // cacheKey -> Set of version indexes already shown
  function pickSummaryVersion(cacheKey, entry) {
    if (!entry || typeof entry === 'string' || !Array.isArray(entry.versions)) return entry || null;
    const { versions } = entry;
    let shown = _versionsShown.get(cacheKey);
    if (!shown || shown.size >= versions.length) { shown = new Set(); _versionsShown.set(cacheKey, shown); }
    const unseen = versions.map((_, i) => i).filter((i) => !shown.has(i));
    const i = unseen[Math.min(unseen.length - 1, Math.floor(random() * unseen.length))];
    shown.add(i);
    return versions[i];
  }
  const aiCallTimestampsByPath = { summarize: [], questions: [] };
  function checkAiCallBudget(path, mode) {
    const now = Date.now();
    const list = (aiCallTimestampsByPath[path] || (aiCallTimestampsByPath[path] = []))
      .filter((t) => now - t < AI_CALL_CEILING_WINDOW_MS);
    aiCallTimestampsByPath[path] = list;
    const burstCount = list.filter((t) => now - t < AI_CALL_BURST_WINDOW_MS).length;
    if (burstCount >= AI_CALL_BURST_LIMIT) {
      diagLog.log(path, `rate_limited_burst mode=${mode} count=${burstCount}`);
      return false;
    }
    if (list.length >= AI_CALL_CEILING_LIMIT) {
      diagLog.log(path, `rate_limited_ceiling mode=${mode} count=${list.length}`);
      return false;
    }
    list.push(now);
    return true;
  }

  // Answer provenance (what the server reads as explanation_preceded_attempt). `false` is a positive claim:
  // "this client established that no explanation was shown for this paragraph before this attempt". Every
  // explanation or summary the reader is shown is generated through fetchSummary below (the selection
  // tooltip, the explain/repair card, the card's "explain more", simplify, define, ...), cached results
  // included, so noting assistance there covers them all.
  //
  // Attribution, in order, for assistance that did not arrive with a paragraph key:
  //   1. MAPPED: the text is inside the paragraph being read, or inside any paragraph-level element of the
  //      page (found by looking the text up in the document). Those paragraphs are `assistedKeys` (true).
  //   2. UNMAPPED but locatable: the text is in no page element, but a paragraph is being read. The
  //      explanation most plausibly belongs to that paragraph and we cannot rule it out, so only THAT
  //      paragraph becomes `uncertainKeys` (outcomes there report UNKNOWN: undefined, never false). Answers
  //      about other paragraphs are unaffected, because nothing ties the explanation to them.
  //   3. UNMAPPED and unlocatable: no paragraph is being read, so nothing narrows where the explanation
  //      belongs. Only this case still sets the session-wide `unmappedAssistance`, which makes every later
  //      outcome UNKNOWN (conservative, as before).
  // A retry or later write cannot clear any of the three records.
  const assistedKeys = new Set();
  const uncertainKeys = new Set();
  let unmappedAssistance = false;
  const MAX_SCANNED_BLOCKS = 2000;
  const keyOf = (t) => (t || '').slice(0, 80).trim();
  const squash = (t) => (t || '').replace(/\s+/g, ' ').trim();
  function currentParagraphText() {
    try {
      return currentParagraph?.type === 'dom' && currentParagraph.data
        ? (currentParagraph.data.innerText || currentParagraph.data.textContent || '') : '';
    } catch (e) { return ''; }
  }
  // Paragraph-level elements of the page whose text contains `text`, as paragraph keys (same 80-char convention).
  function paragraphKeysContaining(text) {
    const needle = squash(text);
    const keys = [];
    if (!needle || typeof document === 'undefined') return keys;
    try {
      const blocks = document.querySelectorAll('p, li, blockquote, dd, td, h1, h2, h3, h4, h5, h6');
      const limit = Math.min(blocks.length, MAX_SCANNED_BLOCKS);
      for (let i = 0; i < limit; i += 1) {
        const body = squash(blocks[i].innerText || blocks[i].textContent || '');
        if (body && body.includes(needle)) keys.push(keyOf(blocks[i].innerText || blocks[i].textContent || ''));
      }
    } catch (e) { return keys; }
    return keys;
  }
  function noteAssistance(text, paragraphKey) {
    if (paragraphKey) { assistedKeys.add(paragraphKey); return; }
    const own = keyOf(text);
    if (own) assistedKeys.add(own);
    const current = currentParagraphText();
    if (current && text && squash(current).includes(squash(text))) { assistedKeys.add(keyOf(current)); return; }
    const found = paragraphKeysContaining(text);
    if (found.length) { for (const k of found) assistedKeys.add(k); return; }
    if (current && keyOf(current) !== own) { uncertainKeys.add(keyOf(current)); return; }
    if (!current || !text) unmappedAssistance = true;
  }
  function explanationPreceded(paragraphKey) {
    if (!paragraphKey) return undefined;
    if (assistedKeys.has(paragraphKey) || wasParagraphExplained(paragraphKey) === true) return true;
    if (unmappedAssistance || uncertainKeys.has(paragraphKey)) return undefined;
    return false;
  }

  async function fetchSummary(text, mode = 'tldr', context = '', opts = {}) {
    const style = typeof opts.style === 'string' && opts.style ? opts.style : null;
    const focus = typeof opts.focus === 'string' && opts.focus.trim() ? opts.focus.trim().slice(0, 400) : null;
    // Optional, explanation modes only (the server ignores them elsewhere): the misunderstanding a wrong option stands
    // for, and an idea from the same document the reader already holds (or an earlier one they have not shown).
    const misconception = typeof opts.misconception === 'string' && opts.misconception.trim() ? opts.misconception.trim().slice(0, 200) : null;
    const held = typeof opts.held === 'string' && opts.held.trim() ? opts.held.trim().slice(0, 400) : null;
    const prerequisite = typeof opts.prerequisite === 'string' && opts.prerequisite.trim() ? opts.prerequisite.trim().slice(0, 400) : null;
    const plainness = opts.plainness === 'plain' || opts.plainness === 'basic' ? opts.plainness : null;
    const doubted = opts.doubted === true && !!focus;
    const cacheKey = `${mode}${doubted ? ':doubted' : ''}${style ? ':' + style : ''}${plainness ? ':pl=' + plainness : ''}${focus ? ':f:' + focus.slice(0, 60) : ''}${misconception ? ':m=' + misconception : ''}${held ? ':h=' + held.slice(0, 40) : ''}${prerequisite ? ':p=' + prerequisite.slice(0, 40) : ''}:${text.slice(0, 80).trim()}`;
    if (_summaryCache.has(cacheKey)) {
      log(`Cache hit: ${mode}`);
      const cached = pickSummaryVersion(cacheKey, _summaryCache.get(cacheKey));
      if (cached) noteAssistance(text, opts.paragraphKey);
      return cached;
    }
    if (!checkAiCallBudget('summarize', mode)) return null;
    try {
      const url = s().backendUrl || BACKEND_DEFAULT;
      log(`Fetching ${url} mode=${mode} len=${text.length}`);
      const body = { text: text.slice(0, 3500), mode };
      if (context) body.context = context.slice(0, 800);
      if (style) body.style = style;
      if (focus) body.focus = focus;
      if (doubted) body.doubted = true;
      if (plainness) body.plainness = plainness;
      if (misconception) body.misconception = misconception;
      if (held) body.held = held;
      if (prerequisite) body.prerequisite = prerequisite;
      // In an assigned reading the server keeps the answer for the whole class until the assignment closes (it checks
      // that the passage is part of that reading). Never sent for any other page.
      if (assignmentId) body.assignment_id = assignmentId;
      if (assignmentId && VERSIONED_MODES.has(mode)) body.variants = 3;
      const resp = await callBackend('summarize', url, body);
      if (!resp.ok) { warn(`Server ${resp.status || ''} ${resp.error || ''}`); if (resp.status !== 429) noteGenerationFailure(mode === 'repair' ? 'repair' : mode === 'relate' ? 'relate' : mode === 'explain_more' ? 'explain' : 'summarize'); return null; }
      const j = resp.data;
      if (!j) return null;
      // The phrases to mark in each version, and in the paragraph (keyword-highlight.js).
      if (typeof j.summary === 'string') cueModule.rememberCues(j.summary, j);
      (Array.isArray(j.variants) ? j.variants : []).forEach((v, i) => cueModule.rememberCues(v, { cues: j.variantCues?.[i], passageCues: j.passageCues }));
      const versions = Array.isArray(j.variants) ? j.variants.filter((v) => typeof v === 'string' && v.trim()) : [];
      const entry = versions.length > 1 ? { versions } : (j.summary || j.result || null);
      const result = pickSummaryVersion(cacheKey, entry);
      if (!result) noteGenerationFailure(mode === 'repair' ? 'repair' : mode === 'relate' ? 'relate' : mode === 'explain_more' ? 'explain' : 'summarize');
      if (result) {
        noteAssistance(text, opts.paragraphKey);
        _summaryCache.set(cacheKey, entry);
        if (_summaryCache.size > 100) _summaryCache.delete(_summaryCache.keys().next().value);
      }
      return result;
    } catch (e) {
      warn('fetchSummary failed:', e.message);
      return null;
    }
  }

  // Levels the connected server can deliver. ALCOIA_CONFIG.QUESTION_LEVELS_SUPPORTED is the single switch. It now lists
  // all four rungs (recognition, free_recall, scenario, adversarial): the server builds each level and checks free-text
  // answers at /api/check-answer. A level missing from the list is asked for as recognition instead.
  const supportedQuestionLevels = () => {
    const configured = self.ALCOIA_CONFIG && self.ALCOIA_CONFIG.QUESTION_LEVELS_SUPPORTED;
    return Array.isArray(configured) && configured.length ? configured : ['recognition'];
  };

  const questionsUrl = () => (s().backendUrl || BACKEND_DEFAULT).replace(/\/api\/summarize\/?$/, '/api/questions');

  async function fetchQuestions(text, opts = {}) {
    if (!text || text.trim().length < 120) return [];
    // bankOnly (the carousel): a stored, instructor-reviewed question or nothing. No model call, so no AI budget spent.
    if (!opts.bankOnly && !checkAiCallBudget('questions', opts.kind || 'recall')) return [];
    const body = {
      text: text.slice(0, 3500),
      language: (document.documentElement.lang || '').slice(0, 5),
      // An assigned reading asks for three, kept for the whole class, so students can each get a different one.
      count: opts.count || (assignmentId ? 3 : 1),
      kind: opts.kind || 'recall',
    };
    // Item 42/44: one level per call, decided by the caller — omitted
    // entirely rather than defaulted here, so a server that has never heard
    // of levels sees exactly the request shape it always has.
    if (opts.level && supportedQuestionLevels().includes(opts.level)) body.level = opts.level;
    if (assignmentId) body.assignment_id = assignmentId; // class cache, see fetchSummary
    if (opts.bankOnly) body.bank_only = true;
    // Never the same question twice (shared/asked-questions.js).
    const list = askedListFor(text);
    let elsewhere = [];
    try { elsewhere = askedElsewhere() || []; } catch (e) { /* an extra */ }
    const seen = new Set([...elsewhere, ...(await askedQuestions.idsFor(list))]);
    if (seen.size) body.seen = [...seen].slice(-300);
    const resp = await callBackend('apiPost', questionsUrl(), body);
    if (!resp.ok) {
      if (opts.bankOnly) return []; // no stored question for this paragraph: not a failure, the carousel just skips it
      log(`Questions unavailable (${resp.status || resp.error || 'error'})`);
      // 422 after questions were asked here: there is nothing new to ask about the passage. Not a failure.
      if (resp.status !== 429 && !(resp.status === 422 && seen.size)) noteGenerationFailure('questions');
      return [];
    }
    const j = resp.data;
    if (!j) return [];
    if (body.level && j.levelHonoured === false) {
      // The server answered with a different level than requested. Questions keep the level the
      // server labelled them with (question-card.js and response-signals.js read question.level),
      // so nothing downstream records a level that was not delivered.
      diagLog.log('questions', `level_not_honoured requested=${body.level} delivered=${j.deliveredLevel || 'unknown'}`);
    }
    const fresh = (Array.isArray(j.questions) ? j.questions : []).filter((q) => q && !seen.has(q.id));
    for (const q of fresh) askedLists.set(q, list);
    return fresh;
  }

  // ── Free-text answer grading (item 43) ──────────────────────────────────
  // Grading authority degrades by level — see tests/contract/grading.js's
  // header for the full reasoning. recognition is deterministic and never
  // reaches this function at all; adversarial is never graded, refused
  // before any network call. Own rate-limit bucket ('grade'), separate from
  // 'summarize' and 'questions' — a burst of grading calls must not starve
  // or be starved by either of those. The grading logic itself lives in
  // src/shared/grading-client.js, shared with quiz.js — see that file's own
  // header for why it was pulled out rather than duplicated.
  const gradingClientModule = await loadModule('src/shared/grading-client.js');
  const { fetchGrading } = gradingClientModule.createGradingClient({
    callBackend,
    getGradeUrl: () => (s().backendUrl || BACKEND_DEFAULT).replace(/\/api\/summarize\/?$/, '/api/check-answer'),
    checkBudget: checkAiCallBudget,
    log, warn,
  });

  // ── comprehensionMonitor, sessionTracker ──────────────────────────────
  const compModule = await loadModule('src/content/comprehension-monitor.js');
  const comprehensionMonitor = compModule.createComprehensionMonitor({
    speedRatio:      0.30,
    minWords:        70,
    minDifficulty:   58,
    backtrackWindow: 4000,
    cooldown:        30000,
  });

  const sessionModule = await loadModule('src/content/session-tracker.js');
  const sessionTracker = sessionModule.createSessionTracker();

  // ── Snooze (item 18) ───────────────────────────────────────────────────
  const snoozeModule = await loadModule('src/content/snooze.js');
  const snoozeControl = snoozeModule.createSnoozeControl();

  /* The card's own snooze control (onSnooze, below). The popup's old
   * "Pause" button used to reach this too via a snoozeReminders message
   * handler in content.js — removed along with the button (the master
   * on/off switch is the popup's own equivalent now), so this is reached
   * only from in-page UI today. */
  async function startSnooze(durationMs, label) {
    const until = await snoozeControl.snooze(durationMs);
    try { betaFeedback?.noteSnooze(); } catch (e) {} // BETA-FEEDBACK
    let quiet = null;
    try { quiet = orchestratorRef?.interventionPolicy.recordSnooze(); } catch (e) {}
    if (quiet) tellQuietStage(quiet, true, label);
    else showStatusToast(`Snoozed${label ? ' for ' + label : ''}. Reminders paused.`);
    return until;
  }

  /* The reader turned cards away (closed or snoozed). The policy answers 'reduced' (fewer cards on this page from now
   * on) or 'stopped' (no more automatic cards on this page). Say so once, plainly. Reading signals for the class view
   * are not affected: they are sent whether or not a card is shown. */
  function tellQuietStage(stage, snoozed, label, checks = false) {
    try { betaFeedback?.noteQuietStage(stage, checks); } catch (e) {} // BETA-FEEDBACK
    try { decisionLog.record({ kind: checks ? (stage === 'stopped' ? 'checks_stopped' : 'checks_reduced') : (stage === 'stopped' ? 'cards_stopped' : 'cards_reduced') }); } catch (e) {}
    const lead = snoozed ? `Snoozed${label ? ' for ' + label : ''}. ` : '';
    showStatusToast(lead + t(checks ? (stage === 'stopped' ? 'checks.stopped' : 'checks.reduced') : (stage === 'stopped' ? 'cards.stopped' : 'cards.reduced'), uiLang()));
  }

  // ── orchestrator reference — see this file's own header ───────────────
  let orchestratorRef = null;
  function setOrchestrator(o) {
    orchestratorRef = o;
    try { ui.setOnCardUse?.((since) => { o.notReading?.(since); }); } catch (e) { /* timing only */ }
    try { o.interventionPolicy.setAdaptation(policyProfileManager?.getProfile()); } catch (e) {}
  }

  // ── Self-report (item 13a) ──────────────────────────────────────────────
  // The "alcoia Evidence Base" research artifact's confusion/overload/
  // boredom section: confusion and overload demand OPPOSITE responses
  // (preserve and work through vs. reduce load) but "behavioral separation
  // is hard... the most reliable disambiguator available to a browser tool
  // is a lightweight probe... a one-tap self-report" — the loop it calls
  // "not optional". This is that probe.
  //
  // Always reader-initiated, from all three affordances (content.js's
  // Alt+C, the persistent trigger below, and active surfacing inside the
  // question card itself) — never called from anywhere the interruption
  // budget governs, so it spends none, the same "reader-initiated actions
  // spend no budget" principle intervention-policy.js's header already
  // states for the quiz/manual paths, extended here to a genuinely new
  // trigger rather than reusing one of those existing ones.
  const stateEngineModule = await loadModule('src/content/state-engine.js');
  const { SELF_REPORT } = stateEngineModule;

  const REPORT_KIND = { [SELF_REPORT.CONFUSION]: 'confusion', [SELF_REPORT.OVERLOAD]: 'overload', [SELF_REPORT.DISENGAGED]: 'attention' };
  let lastReported = null; // what the reader said last, in the pool's words
  function reportSelfState(subtype) {
    lastReported = REPORT_KIND[subtype] ?? null;
    // Fed through the SAME pumpSignals() chokepoint every other reading
    // signal already uses (host.js's own onAnswered callback above does
    // the same for response-signals.js's records) — not a second pathway
    // into the engine. state-engine.js's own SELF_REPORT_CONFIDENCE (1.0,
    // above even a wrong-answer response) is what makes this win
    // strongestAssertion() against anything else batched in the same call,
    // so the resulting state/substate change is reflected on the very next
    // emission — immediate in exactly the sense this codebase's engine
    // already gives every other signal, not a new "sticky override"
    // mechanism layered on top of it.
    try { orchestratorRef?.pumpSignals({ type: 'self_report', subtype }); } catch (e) {}
  }

  // Self-report made from a text selection (the workspace's selection toolbar): the same three answers as the card, but the
  // reader pointed at the exact words, so the paragraph is known instead of guessed from the pointer or the reading line.
  // Moves the active paragraph there first, then reports; returns false when no tracked paragraph holds the selection.
  // words: what they had selected, so the help is about that sentence. 'unconvinced': they follow it and do not believe it.
  // To everything that listens for a struggle that is a stuck reader; the explanation is the part that differs.
  let askedAbout = null;
  const sentenceWith = (text, words) => {
    const flat = (v) => String(v || '').replace(/\s+/g, ' ').trim();
    const w = flat(words);
    if (w.length < 8) return null;
    const all = flat(text).match(/[^.!?…]+[.!?…]+["”»')]*|[^.!?…]+$/g) || [];
    const hit = all.find((x) => x.includes(w)) || all.find((x) => w.includes(x.trim()));
    return hit && hit.trim().length >= 20 && hit.trim().length <= 400 ? hit.trim() : null;
  };
  function reportSelfStateAt(node, subtype, words = '') {
    const doubted = subtype === 'unconvinced';
    if (doubted) subtype = SELF_REPORT.CONFUSION;
    const valid = [SELF_REPORT.OVERLOAD, SELF_REPORT.CONFUSION, SELF_REPORT.DISENGAGED];
    if (!valid.includes(subtype)) return false;
    askedAbout = { words: String(words || '').trim(), doubted, at: Date.now() };
    let found = false;
    try { found = orchestratorRef?.activateParagraphOf?.(node) === true; } catch (e) { found = false; }
    reportSelfState(subtype);
    return found;
  }

  // A way back in after "lost focus": the sentence that mattered in the part before, then one thing to look for in this
  // paragraph. The question is the stored one for it (no model call); asking it is the reader's choice, and only then may a
  // question be made. Nothing is said about their attention.
  async function showWayBack(el, index = null) {
    if (ui.hasVisibleQuestionCard()) return false;
    const text = String(el?.innerText || el?.textContent || '').trim();
    if (wordCount(text) < 20) return false;
    const lang = uiLang();
    const stored = assignmentId ? await fetchQuestions(text, { bankOnly: true }) : [];
    const question = stored.find((q) => q.open === true) || null; // it makes sense without its choices
    const root = !ui.hasVisibleQuestionCard() && reservePopup('sra-way-back', 'explain');
    if (!root) return false;
    const flat = (v) => String(v || '').replace(/\s+/g, ' ').trim();
    const before = flat(prevParagraphText);
    let last = '';
    if (wordCount(before) >= 12 && !flat(text).startsWith(before.slice(0, 80))) {
      const usable = (x) => x && x.length <= 240 && wordCount(x) >= 5;
      last = [keyTermsModule.centralSentence(before), ...keyTermsModule.splitSentences(before).reverse()].find(usable) || '';
    }
    if (isRtl(lang)) root.setAttribute('dir', 'rtl');
    root.innerHTML = `
      <div class="sra-controls"><button class="sra-ctrl-btn sra-close-btn" title="${esc(t('card.dismiss', lang))}">✕</button></div>
      <div class="sra-popup-body">
        ${last ? `<div class="sra-q-about">${esc(t('back.before', lang))}</div><div class="sra-q-cite">${esc(last.trim())}</div>` : ''}
        <div class="sra-q-tell">${esc(t(question ? 'back.find' : 'back.one', lang))}</div>
        ${question ? `<div class="sra-q-text">${esc(question.q)}</div>` : ''}
      </div>
      <div class="sra-popup-divider"></div>
      <div class="sra-actions"><button class="sra-btn sra-btn-primary sra-back-ask">${esc(t('back.ready', lang))}</button></div>`;
    const close = () => closePopup(root, 'sra-way-back');
    root.querySelector('.sra-close-btn').onclick = close;
    const ready = root.querySelector('.sra-back-ask');
    ready.onclick = async () => {
      ready.disabled = true;
      ready.textContent = t('card.thinking', lang);
      const asked = await askAbout(el, index, question ? [question] : (stored.length ? stored : null)).catch(() => false);
      if (asked) { close(); return; }
      ready.remove();
      root.querySelector('.sra-q-tell').textContent = t('back.none', lang);
      root.querySelector('.sra-q-text')?.remove();
    };
    bringIntoView(el);
    showPopup(root);
    return true;
  }

  // Only when the paragraph is not already comfortably on screen. A PDF paragraph is not an element of the page itself.
  function bringIntoView(el) {
    try {
      const r = el.getBoundingClientRect();
      if (r.top >= 60 && r.bottom <= window.innerHeight * 0.75) return;
      const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
      if (el.isConnected) el.scrollIntoView({ block: r.height > window.innerHeight * 0.6 ? 'start' : 'center', behavior });
      else window.scrollBy({ top: r.top - window.innerHeight * 0.25, behavior });
    } catch (e) { /* the card still says what to do */ }
  }

  const SELF_REPORT_FINGERPRINT = 'sra-self-report';
  /* Affordances 1 (Alt+C, content.js) and 2 (the persistent trigger,
   * ui-controller.js) both open this same standalone card — it exists
   * independent of any active intervention, since a reader can decide to
   * self-report at any moment, not only while a question is on screen.
   * Affordance 3 (active surfacing) is different: it augments the
   * QUESTION card itself, wired below via questionCard's own onSelfReport
   * option, rather than replacing it with this card — see handleAsk's own
   * comment for why replacing the primary intervention outright would be a
   * much bigger behavioural change than this item's own scope. */
  // Words the reader has selected right now (not inside our own cards): where they ARE stuck, so the report is about that
  // paragraph and not about a guess from the pointer or the reading line. Taken when the card opens, because a click on the
  // card may clear the selection.
  function selectedTextNode() {
    try {
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || String(sel).trim().length < 3) return null;
      const node = sel.getRangeAt(0).startContainer;
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      if (el?.closest?.('.sra-popup') || el?.closest?.('[data-alcoia-ui]')) return null;
      return node;
    } catch (e) { return null; }
  }

  function showSelfReportCard() {
    const root = reservePopup(SELF_REPORT_FINGERPRINT);
    if (!root) return false;
    const selectedNode = selectedTextNode();
    const lang = uiLang();
    if (isRtl(lang)) root.setAttribute('dir', 'rtl');

    root.innerHTML = `
      <div class="sra-controls">
        <button class="sra-ctrl-btn sra-close-btn" title="${esc(t('card.dismiss', lang))}">✕</button>
      </div>
      <div class="sra-popup-body">
        <div class="sra-state-badge sra-self-report-badge">${esc(t('sr.title', lang))}</div>
        ${selectedNode ? `<div class="sra-q-context">${esc(t('sr.aboutSelection', lang))}</div>` : ''}
        <div class="sra-self-report-options">
          <button type="button" class="sra-btn sra-btn-secondary" data-self-report="${SELF_REPORT.OVERLOAD}">${esc(t('sr.overload', lang))}</button>
          <button type="button" class="sra-btn sra-btn-secondary" data-self-report="${SELF_REPORT.CONFUSION}">${esc(t('sr.confusion', lang))}</button>
          <button type="button" class="sra-btn sra-btn-secondary" data-self-report="${SELF_REPORT.DISENGAGED}">${esc(t('sr.disengaged', lang))}</button>
        </div>
      </div>`;

    root.querySelector('.sra-close-btn').onclick = () => closePopup(root, SELF_REPORT_FINGERPRINT);
    for (const btn of root.querySelectorAll('[data-self-report]')) {
      btn.onclick = () => {
        // With words selected the report is about their paragraph; if no tracked paragraph holds them, it falls back to the guess.
        if (!(selectedNode && reportSelfStateAt(selectedNode, btn.dataset.selfReport))) reportSelfState(btn.dataset.selfReport);
        for (const b of root.querySelectorAll('[data-self-report]')) b.disabled = true;
        btn.textContent = t('sr.thanks', lang);
        // Bug found verifying this in real Chromium (tests/browser/smoke.mjs):
        // stored on root._hideT, the SAME property closePopup() already
        // clearTimeout()s on every close path — Escape, the ✕ button, or
        // this auto-close itself. Without that, an early close (Escape,
        // right after this click) left this bare setTimeout alive; every
        // instance of this card shares SELF_REPORT_FINGERPRINT, so when it
        // later fired it closed whatever card currently held that
        // fingerprint — including a genuinely different, still-open one a
        // reader had opened since — deleting its openPopups entry without
        // actually removing it from the DOM, orphaning it: visible,
        // unpinned, and no longer reachable by hidePopup()/Escape at all.
        root._hideT = setTimeout(() => closePopup(root, SELF_REPORT_FINGERPRINT), 900);
      };
    }

    showPopup(root);
    return true;
  }

  // Affordance 2: a persistent trigger, always reachable regardless of
  // whether any intervention is currently on screen — in contrast to
  // affordance 3, which only ever appears alongside an actual question.
  // ui-controller.js owns all rendered chrome (the project notes: "orchestrator.js
  // decides, ui-controller.js renders"); this just asks it to ensure the
  // trigger exists and wires what a click does. Optional-chained since a
  // ui built with a stub (e.g. some existing tests' fakeUI()) may not
  // implement it — the mechanism this task builds must not throw in a
  // context that predates it.
  try { ui.ensureSelfReportTrigger?.(showSelfReportCard); } catch (e) {}

  /* Settings: Interventions -> "Show the self-report button" (default on),
   * its own switch, independent of "Show intervention popups" above — this
   * button is reader-initiated (affordance 2, see showSelfReportCard's own
   * header), not an automatic interruption, so it stays reachable even with
   * every automatic popup turned off. content.js calls this once settings
   * finish loading, and again on every live change from the settings page.
   * Idempotent either direction, same guard ensureSelfReportTrigger/
   * removeSelfReportTrigger already use for the master-switch teardown. */
  function setShowSelfReportButton(show) {
    try {
      if (show) ui.ensureSelfReportTrigger?.(showSelfReportCard);
      else ui.removeSelfReportTrigger?.();
    } catch (e) {}
  }

  // ── Question layer ─────────────────────────────────────────────────────
  const responseModule = await loadModule('src/content/signals/response-signals.js');
  const cardModule     = await loadModule('src/content/question-card.js');
  const responseSignals = responseModule.createResponseSignals();
  const recallModule = await loadModule('src/content/signals/session-recall.js');
  const sessionRecall = recallModule.createSessionRecall();

  // ── Epistemic engine (item 44) ─────────────────────────────────────────
  // Selects the next question TYPE from demonstrated failure rather than
  // rotating formats — see that module's own header for the ladder and its
  // rules. Pure: it only ever reads a history array — nothing new is stored
  // or transmitted to make this work. Used identically by every place a
  // question gets generated below (handleAsk, runSessionRecall, runQuiz) —
  // "same engine, same rules" is structural, not a convention to remember,
  // since all three call this one function.
  const engineModule = await loadModule('src/content/epistemic-engine.js');

  // Knowledge-unit identity (intelligence-architecture audit, step 3).
  // Computed from the SAME text every call site already slices paragraphKey
  // from — additive, alongside it, never replacing it (see knowledge-
  // unit.js's own header for the normalization rules and why this is
  // FNV-1a rather than crypto.subtle). `null` whenever there's no real text
  // to hash (matches computeKnowledgeUnitId's own contract), which
  // pickLevelForConcept's compatibility layer already treats as "fall back
  // to paragraphKey," never a crash.
  const knowledgeUnitModule = await loadModule('src/content/signals/knowledge-unit.js');
  const { hasRelationCues } = await loadModule('src/content/relation-cues.js');
  const { hasArgumentCues } = await loadModule('src/content/argument-cues.js');
  const keyTermsModule = await loadModule('src/content/key-terms.js');
  const cueModule = await loadModule('src/content/keyword-highlight.js');
  const carouselPick = await loadModule('src/content/carousel-pick.js');
  // Intelligence-architecture audit, step 5 — same shared id generator
  // intervention-policy.js itself uses for a policy-triggered 'ask', reused
  // here for the reader-initiated paths (runSessionRecall) that have no
  // policy decision to mint one for them.
  const interventionIdModule = await loadModule('src/content/signals/intervention-id.js');
  function computeIdentity(text) {
    return {
      paragraphKey: text.slice(0, 80).trim(),
      knowledgeUnitId: knowledgeUnitModule.computeKnowledgeUnitId(text),
      // The paragraph takes a side: a correct answer about it may lead to one challenge question (epistemic-engine.js).
      argues: hasArgumentCues(text),
    };
  }

  // Evidence-silo fix (step 2): reads whatever quiz.js has recorded for THIS
  // document (never another one — same partitioning quiz-store.js's own
  // documentKey index already uses) since it can't write into
  // responseSignals directly. Read-only here, non-destructive: entries stay
  // in storage for the next read too, bounded by QUIZ_EVIDENCE_STORAGE_CAP
  // at write time (quiz.js) rather than pruned at read time. A malformed or
  // missing key degrades to "no quiz evidence yet", never a thrown error.
  async function readQuizEvidence(documentKey) {
    if (!documentKey) return [];
    try {
      const { sra_quiz_evidence: all } = await new Promise((resolve) =>
        chrome.storage.local.get({ sra_quiz_evidence: [] }, resolve));
      return (Array.isArray(all) ? all : []).filter((r) => r && r.documentKey === documentKey);
    } catch (e) { return []; }
  }

  // pickLevel is now async only to fold in that storage read — the ladder
  // decision itself (pickLevelForConcept) is unchanged and still pure/sync.
  // Ordering caveat, deliberately not solved here: quiz evidence is appended
  // AFTER responseSignals.history() rather than interleaved by time, since
  // neither array carries an absolute timestamp today. This is correct for
  // the overwhelmingly common case (the quiz happens, then the reader
  // returns to this tab) and wrong only in the rare case where an inline
  // answer on the same paragraph happens between two quiz answers — a real,
  // disclosed limitation, not something worth a timestamp/sort mechanism
  // for this step.
  // `identity` is the { paragraphKey, knowledgeUnitId } shape computeIdentity()
  // above produces — pickLevelForConcept's own compatibility layer (step 3)
  // is what actually prefers knowledgeUnitId when both sides have one and
  // falls back to paragraphKey otherwise; this function doesn't duplicate
  // that decision, only supplies the merged history to decide it against.
  async function pickLevel(identity) {
    const quizEvidence = await readQuizEvidence(orchestratorRef?.documentKey?.() || null);
    // What the learner has already shown on this paragraph or its concept (server estimate) sets where a paragraph with
    // no answer this session starts, instead of always restarting at recognition.
    const startLevel = identity?.knowledgeUnitId ? ideaStart.get(identity.knowledgeUnitId) ?? learnerEstimates.get(identity.knowledgeUnitId)?.startLevel ?? null : null;
    let wanted = engineModule.pickLevelForConcept(identity, [...responseSignals.history(), ...quizEvidence], { startLevel });
    // Teaching Intent depth (assigned readings): the instructor can cap the ladder at recall or prefer scenario questions,
    // but never lifts a learner past what their own answers earned (free_recall only becomes scenario).
    if (focusLevelBias === 'recall' && (wanted === 'scenario' || wanted === 'adversarial')) wanted = 'free_recall';
    else if (focusLevelBias === 'application' && wanted === 'free_recall') wanted = 'scenario';
    // Stage A: never ask the server for a level it has not said it can deliver. The ladder's own
    // decision is unchanged; only the request is clamped (see supportedQuestionLevels()).
    return supportedQuestionLevels().includes(wanted) ? wanted : 'recognition';
  }

  const questionCard = cardModule.createQuestionCard({
    ui,
    esc,
    responseSignals,
    // Item 13a, affordance 3 (active surfacing) — see handleAsk's own
    // comment for when context.showSelfReport is set. Reuses the exact
    // same reportSelfState() affordances 1/2 already call — one signal
    // pathway, three ways to reach it.
    onSelfReport: reportSelfState,
    fetchExplanation: (spanText, extra = {}) => fetchSummary(spanText, 'explain_more', '', { misconception: extra.misconception, style: extra.style }),
    // Sent after the answer itself, which is already recorded: one of three words, assigned readings only.
    onReason: (record, reason) => submitReason({ questionId: record.questionId, interventionId: record.interventionId, reason }),
    // BETA-FEEDBACK: the question's id only, no account, and only while the reader has beta questions on.
    onUnclear: (question, record) => {
      if (record?.interventionId) pendingTransfer.delete(record.interventionId); // a transfer check that was never really asked
      betaFeedback?.sendUnclear?.(question?.id ?? null);
    },
    fetchGrading, // item 43 — free_recall/scenario only; question-card.js itself never calls this for recognition or adversarial
    onAnswered: (record) => {
      let answeredCard = null;
      try { answeredCard = noteCardAnswered(record); } catch (e) {}
      try { if (record?.type !== 'dismissed') carouselAnswered?.(record); } catch (e) {}
      // A transfer check answered: it settles the explanation's inferred feedback below, so it must not ALSO count as the
      // ordinary "next answered question" for that style (that would count the same answer twice).
      const transferPending = record?.interventionId ? pendingTransfer.get(record.interventionId) : null;
      if (transferPending) pendingTransfer.delete(record.interventionId);
      if (transferPending && record.paragraphKey) styleFollow.delete(record.paragraphKey);
      else { try { noteStyleFollowed(record); } catch (e) {} }
      // The grader could not produce a verdict (offline, refused, malformed): nothing happened. No outcome is sent (so no
      // unsettled mark, no inferred style feedback, no class figure), the check can be offered again after the usual
      // spacing, and the reader has already seen the normal feedback.
      const gradeUnavailable = record?.gradeReason === 'unavailable';
      let settleAfterSubmit = null;
      if (transferPending) {
        if (record.correct === true) {
          // Success is a confirmed correct answer.
          try { const ev = transferTracker?.settle(transferPending.unitId, true); if (ev) profileRecord(ev); } catch (e) {}
        } else if (gradeUnavailable) {
          try { transferTracker?.noteDeferred(transferPending.unitId); } catch (e) {}
        } else {
          // Could not be confirmed (an application answer is never marked wrong). Bounded: a second try with a different
          // question, then it is recorded as "did not carry over", the style is marked not helpful (inferred, only when the
          // reader gave no tap) and no further check is asked for this explanation.
          let attempts = 0;
          try { attempts = transferTracker?.noteAttempt(transferPending.unitId) ?? 0; } catch (e) {}
          settleAfterSubmit = { unitId: transferPending.unitId, attempts };
        }
        transferHints.delete(transferPending.unitId);
      }
      try {
        // Only an independent correct answer counts for an idea (one given right after an explanation does not).
        if (deviceConcepts && record.paragraphKey && !(record.correct === true && explanationPreceded(record.paragraphKey) !== false)) {
          deviceConcepts.noteAnswer(record.paragraphKey, typeof record.correct === 'boolean' ? record.correct : null);
        }
      } catch (e) {}
      try { decisionLog.record({ kind: 'answered', basis: lastShownBasis, cardType: answeredCard }); } catch (e) {}
      try { orchestratorRef?.pumpSignals(record); } catch (e) {}
      try { sessionTracker.recordSignal('response', record.subtype, record.span || ''); } catch (e) {}
      if (record.paragraphKey) sessionRecall.recordAnswered(record.paragraphKey, record.correct);
      try {
        const about = { text: record.paragraphKey, index: record.paragraphIndex };
        if (record.dontKnow === true) leftOpen.note(record.knowledgeUnitId, 'dont_know', about);
        else if (record.correct === false) leftOpen.note(record.knowledgeUnitId, 'missed', about);
        // A right answer straight after the help shows the help was read, not that the idea holds: only one given alone settles it.
        else if (record.correct === true && (explanationPreceded(record.paragraphKey) === false || askedAtEnd.has(record.interventionId))) leftOpen.settle(record.knowledgeUnitId);
      } catch (e) { /* never blocks an answer */ }
      // Step 8: the same record's own `correct` (boolean, or null for an
      // ungraded/adversarial verdict) — see intervention-policy.js's own
      // recordAnswered() header for what this now feeds (consecutive-
      // wrong-answer backoff, and "was the last answer right" for the
      // scroll-back candidate check). Not a second read of anything: this
      // is the exact same field submitOutcome() below already sends.
      try {
        orchestratorRef?.interventionPolicy.recordAnswered(
          typeof record.correct === 'boolean' ? record.correct : null,
          { check: answeredCard === 'probe' || answeredCard === 'return_check' },
        );
      } catch (e) {}
      // Item S6/E4 follow-up. Deliberately excludes quiz.js's separate
      // standalone-quiz answers — those never reach this callback at all
      // (quiz.js writes straight to quiz-store.js's IndexedDB, which its
      // own header documents as "never transmitted", a design boundary
      // this item does not cross) and dismiss()'s record has no
      // questionId/correct worth reporting either. `correct` is only ever
      // included when it's a real boolean — response-signals.js's own
      // `null` means "not graded" (model verdict 'unknown', or
      // adversarial's deliberate non-grading), not "wrong", and the
      // server rejects `correct` without a `questionId` regardless — both
      // are naturally satisfied here since they come from the same record.
      if (gradeUnavailable) return;
      const submitted = submitOutcome({
        paragraphIndex: record.paragraphIndex,
        questionId: record.questionId,
        correct: typeof record.correct === 'boolean' ? record.correct : undefined,
        confidence: record.confidence,
        ...(record.dontKnow === true ? { dontKnow: true } : {}),
        // The misunderstanding the chosen wrong option stands for (the question's own label), so the class view can
        // say which wrong idea a misconception question shares. Wrong option answers only.
        ...(record.correct === false && typeof record.misconception === 'string' ? { misconception: record.misconception } : {}),
        // Item 13j-1: response-signals.js's answer() (recognition, real
        // discrete options) is the only record shape that ever carries
        // chosenIndex — answerGraded()/respond() (free_recall/scenario/
        // adversarial) never set it, so this correctly sends an explicit
        // null for those rather than fabricating an option id.
        selectedAnswer: typeof record.chosenIndex === 'number' ? originalOption(record.questionId, record.chosenIndex) : null,
        // Item DC-2 — same paragraph-key lookup as onStruggle above.
        explanationPrecededAttempt: explanationPreceded(record.paragraphKey),
        // Knowledge-unit identity (step 3): additive, sent whenever the
        // record has one (null whenever there was no computable text to
        // hash at present()-time — outcomes.js's own guard treats that the
        // same as any other caller that predates this field: simply absent
        // from the request, never a fabricated value).
        knowledgeUnitId: record.knowledgeUnitId,
        // Intervention linkage (step 5): the same id this specific card was
        // presented with (handleAsk's decision.interventionId, or
        // runSessionRecall's own freshly-minted one) — response-signals.js
        // carries it on every record it produces, resolved correctly even
        // when a second card was concurrently open (see that file's own
        // header). null for a dismissed-and-reopened edge case that can't
        // occur in practice (dismiss() clears the record entirely) and for
        // any record produced before this item existed in a given session.
        interventionId: record.interventionId,
        // Which rung of the ladder this answer was to, so recall and application evidence lands in its own dimension.
        questionLevel: record.level,
        ...(transferPending ? { transferCheck: transferPending.tier } : {}),
      });
      // A miss or an "I don't know" ends with the answer on screen, whether or not a fuller explanation was fetched (a right
      // second look fetches none). So a later right answer about this paragraph in this session is not an unaided one.
      if (record.paragraphKey && (record.correct === false || record.dontKnow === true)) assistedKeys.add(record.paragraphKey);
      if (transferPending) {
        // How a transfer check turned out, counted anonymously (carried over, one more try, or did not carry over).
        Promise.resolve(submitted).then((r) => { if (['carried', 'retry', 'did_not_carry'].includes(r?.transfer)) poolAdd('transfer_result', r.transfer); }).catch(() => {});
      }
      if (settleAfterSubmit) {
        Promise.resolve(submitted).then((r) => {
          // The server counts attempts per explanation and says when the second one failed to settle; the page also
          // counts its own, so a server that did not record it (memory off) still ends the series.
          if (r?.transfer === 'did_not_carry' || settleAfterSubmit.attempts >= 2) {
            const ev = transferTracker?.settle(settleAfterSubmit.unitId, false);
            if (ev) profileRecord(ev);
          }
        }).catch(() => {});
      }
    },
    onDismissed: (record) => {
      const declined = record?.interventionId ? pendingTransfer.get(record.interventionId) : null;
      if (declined) { pendingTransfer.delete(record.interventionId); transferDeclined.add(declined.unitId); } // a dismissal changes no evidence; the question is just not asked again this session
      try { leftOpen.note(record?.knowledgeUnitId, 'skipped', { text: record?.paragraphKey, index: record?.paragraphIndex }); } catch (e) {}
      let dismissedCard = null;
      try { dismissedCard = noteCardDismissed(record); } catch (e) {}
      try { decisionLog.record({ kind: 'dismissed', basis: lastShownBasis, cardType: dismissedCard }); } catch (e) {}
      try { betaFeedback?.noteClosed(); } catch (e) {} // BETA-FEEDBACK
      const wasCheck = dismissedCard === 'probe' || dismissedCard === 'return_check';
      let quiet = null;
      try { quiet = wasCheck ? orchestratorRef?.interventionPolicy.recordCheckDismissal() : orchestratorRef?.interventionPolicy.recordDismissal(); } catch (e) {}
      if (quiet) tellQuietStage(quiet, false, undefined, wasCheck);
    },
    // No onKnown: the card already offers Skip and "I don't know"; a third way out made the card harder to read.
    onSnooze: (durationMs, label) => { startSnooze(durationMs, label); },
  });
  {
    // Asked once it is on screen, whichever path showed it, so a card that was dropped can still come later.
    const showCard = questionCard.show;
    questionCard.show = (question, context = {}) => {
      const shown = showCard(question, context);
      if (shown && question && !context.restored) {
        askedQuestions.mark(askedLists.get(question), question.id);
        try { onAsked?.(question.id); } catch (e) { /* an extra */ }
      }
      return shown;
    };
  }

  // ── Quiz generation ─────────────────────────────────────────────────────
  // Item 13i: assignmentId, if this page has one, rides along on the quiz
  // URL exactly the way assignments.js already appends it to the PDF
  // viewer URL — quiz.js is a separate extension page (no content-script
  // context to inherit it from) and reads it back the same way viewer.js
  // does, to know it should report outcomes for this specific quiz.
  function openQuizPage(key) {
    let url = chrome.runtime.getURL('src/popup/quiz.html') + (key ? '?key=' + encodeURIComponent(key) : '');
    if (assignmentId) url += (key ? '&' : '?') + 'assignmentId=' + encodeURIComponent(assignmentId);
    try { chrome.runtime.sendMessage({ action: 'openTab', url }); } catch (e) {}
  }

  let quizGenerating = false;
  async function runQuiz() {
    if (quizGenerating) return false;
    const key = orchestratorRef?.documentKey();
    if (!key) return false;

    quizGenerating = true;
    try {
      const picked = sessionRecall.select(QUIZ_TARGET_COUNT);
      if (!picked.length) return false;

      const questions = [];
      if (assignmentId) {
        // Item 13i: a quiz outcome needs a real paragraph_index per
        // question (13g's server contract), and a question generated from
        // several paragraphs' COMBINED text (the ordinary path below)
        // cannot be attributed back to just one of them. So under
        // assignment context specifically, generation is one
        // fetchQuestions() call per picked paragraph instead — more AI
        // calls than the ordinary path, deliberately, only here — and each
        // resulting question is tagged with the real paragraphIndex
        // sessionRecall recorded it under (session-recall.js's own
        // comment on recordRead()). A paragraph with no recorded index
        // (shouldn't happen in practice, but not assumed) yields questions
        // with paragraphIndex: null — outcomes.js's own guard already
        // refuses to submit those rather than guessing one.
        for (const p of picked) {
          const identity = computeIdentity(p.text);
          const level = await pickLevel(identity);
          const opts = { count: Math.max(1, Math.round(QUIZ_TARGET_COUNT / picked.length)), kind: 'recall' };
          if (level !== 'recognition') opts.level = level;
          const qs = await fetchQuestions(p.text, opts);
          for (const q of qs) {
            q.paragraphIndex = Number.isInteger(p.paragraphIndex) ? p.paragraphIndex : null;
            // Evidence-silo fix (step 2) / knowledge-unit identity (step 3):
            // the same identity pickLevel() above was just called with —
            // computed once, attached here rather than recomputed later, so
            // a quiz answer to this question can be matched back to "this
            // concept" by quiz.js the same way an inline answer already is.
            // paragraphIndex (above) alone isn't enough for that:
            // pickLevelForConcept() matches on paragraphKey/knowledgeUnitId.
            q.paragraphKey = identity.paragraphKey;
            q.knowledgeUnitId = identity.knowledgeUnitId;
          }
          questions.push(...qs);
        }
      } else {
        // Item 44: quiz questions get generated at whatever level each picked
        // paragraph's session history calls for, not always recognition — but
        // this stays ONE fetchQuestions call per distinct level needed
        // (bounded at 4, the ladder's own size), not one per paragraph.
        // tests/contract/questions.js only accepts one level per call, so
        // paragraphs that land on the same level are combined into the same
        // request, same as the un-escalated version of this function always
        // combined all of them into one. In practice most paragraphs have no
        // prior attempt this session and land on 'recognition' together, so
        // this is usually still the same single call it always was.
        const groups = new Map(); // level -> paragraph texts
        for (const p of picked) {
          const level = await pickLevel(computeIdentity(p.text));
          if (!groups.has(level)) groups.set(level, []);
          groups.get(level).push(p.text);
        }

        // `count` requests how many QUESTIONS to write from the combined text,
        // not how many paragraphs are in it — a single paragraph can and does
        // yield several questions (this is exactly what the un-escalated
        // version of this function always asked for: QUIZ_TARGET_COUNT
        // questions from however many paragraphs got picked). Splitting into
        // level groups must not silently shrink that request to "one question
        // per paragraph" — each group's share of QUIZ_TARGET_COUNT is
        // proportional to how many of the picked paragraphs landed in it, so
        // the single-group case (the common one — most paragraphs have no
        // prior attempt yet) asks for exactly QUIZ_TARGET_COUNT, same as before.
        for (const [level, texts] of groups) {
          const share = Math.max(1, Math.round((QUIZ_TARGET_COUNT * texts.length) / picked.length));
          const opts = { count: share, kind: 'recall' };
          if (level !== 'recognition') opts.level = level;
          const qs = await fetchQuestions(texts.join('\n\n'), opts);
          questions.push(...qs);
        }
      }
      if (questions.length < QUIZ_MIN_QUESTIONS) return false;

      await new Promise((resolve) => chrome.storage.local.set({
        sra_quiz_pending: { key, questions: questions.slice(0, QUIZ_TARGET_COUNT), createdAt: Date.now() },
      }, resolve));
      for (const q of questions.slice(0, QUIZ_TARGET_COUNT)) askedQuestions.mark(askedLists.get(q), q.id);

      openQuizPage(key);
      return true;
    } catch (e) {
      return false;
    } finally {
      quizGenerating = false;
    }
  }

  /* This IS onQuizOfferEligible's implementation. Reader-initiated once
   * shown — quiz-offer.js never touches intervention-policy.js, and neither
   * does dismissing this card. */
  function showQuizOffer(result) {
    if (!s().assistantEnabled) return;
    // The workspace has no quiz page (that page is the extension's own); it ends a reading with Explain it back instead.
    if (globalThis.__ALCOIA_PLATFORM__?.noQuizOffer) return;
    // The end-of-reading offer is a check, not detection: it follows the checks' own back-off (or an explicit snooze), not the detector's.
    try { const st = orchestratorRef?.interventionPolicy.stats(); if (st && (st.checkStage >= 2 || st.snoozeStopped)) { maybeAskBeta(); return; } } catch (e) {}
    const fingerprint = 'quiz-offer-' + (result.key || 'doc');
    const root = reservePopup(fingerprint);
    if (!root) { maybeAskBeta(); return; } // BETA-FEEDBACK

    root.innerHTML = `
      <div class="sra-controls">
        <button class="sra-ctrl-btn sra-close-btn" title="Dismiss">✕</button>
      </div>
      <div class="sra-popup-body">
        <div class="sra-q-text">Ready to test what you remember?</div>
      </div>
      <div class="sra-popup-divider"></div>
      <div class="sra-actions">
        <button class="sra-btn sra-btn-primary sra-quiz-start-btn">Take the quiz</button>
        <button class="sra-btn sra-btn-secondary sra-q-skip">Not now</button>
      </div>`;

    const dismiss = () => { closePopup(root, fingerprint); setTimeout(maybeAskBeta, 400); }; // BETA-FEEDBACK: the beta question waits for this card
    root.querySelector('.sra-close-btn').onclick = dismiss;
    root.querySelector('.sra-q-skip').onclick = dismiss;
    root.querySelector('.sra-quiz-start-btn').onclick = async () => {
      const btn = root.querySelector('.sra-quiz-start-btn');
      btn.disabled = true;
      btn.textContent = 'Preparing…';
      const ok = await runQuiz();
      if (!ok) { btn.disabled = false; btn.textContent = 'Take the quiz'; return; }
      dismiss();
    };

    showPopup(root, null);
  }

  // ── Session recall — reader-initiated review ───────────────────────────
  let recallRunning = false;
  function waitForCardToClose() {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = setInterval(() => {
        // Item 44: a review question can now render either markup branch
        // (.sra-q-options for recognition, .sra-q-freetext for the other
        // three levels) — .sra-q-text is on the card regardless of level,
        // so this keeps detecting "still open" correctly whichever the
        // engine picked, instead of only ever recognising recognition's own
        // markup and resolving instantly for anything else.
        const open = document.querySelector('.sra-popup .sra-q-text');
        if (!open || Date.now() - started > 120000) { clearInterval(tick); resolve(); }
      }, 400);
    });
  }
  async function runSessionRecall(count = 5) {
    if (recallRunning) return;
    const picked = sessionRecall.select(count);
    if (!picked.length) {
      showSimulateToast('Nothing read yet to review');
      return;
    }

    recallRunning = true;
    try {
      const questions = [];
      for (const entry of picked) {
        const identity = computeIdentity(entry.text);
        // Item 44: what level to ask THIS concept at is decided from the
        // reader's own session history for it, not always recognition —
        // the same pickLevel() every question-generating path below uses.
        const level = await pickLevel(identity);
        const opts = { count: 1 };
        if (level !== 'recognition') opts.level = level;
        const qs = await fetchQuestions(entry.text, opts);
        // text: entry.text carried through so reportIntervention below can
        // report it (step 19) -- the exact same text identity was already
        // computed from a few lines up, never re-fetched.
        if (qs.length) questions.push({ question: qs[0], paragraphKey: identity.paragraphKey, knowledgeUnitId: identity.knowledgeUnitId, paragraphIndex: entry.paragraphIndex, level, text: entry.text });
        if (questions.length >= count) break;
      }

      if (!questions.length) {
        showSimulateToast('Could not prepare a review right now');
        return;
      }

      for (const item of questions) {
        // Item 44: adversarial gets its own calm, non-hostile framing
        // instead of the generic review line — see epistemic-engine.js's
        // own header for why that rung specifically needs it spelled out.
        const evidence = engineModule.evidenceLineForLevel(item.level) || 'Reviewing what you read this session';
        // Step 5: this path is reader-initiated, never gated by
        // intervention-policy.js, so there is no `decision.interventionId`
        // to reuse — minted here instead, using the same shared generator
        // intervention-policy.js itself calls, so every question-bearing
        // presentation in this codebase gets its identity the same way.
        const interventionId = interventionIdModule.generateInterventionId();
        const shown = questionCard.show(item.question, {
          evidence: [evidence],
          paragraphKey: item.paragraphKey,
          knowledgeUnitId: item.knowledgeUnitId,
          interventionId,
          passage: item.text,
          why: whyFor('session_recall'),
        });
        if (!shown) continue;
        reportIntervention(interventionId, item.knowledgeUnitId, item.paragraphIndex, 'session_recall', item.text);
        await waitForCardToClose();
      }
    } finally {
      recallRunning = false;
    }
  }

  /* Returns true only if a card reached the screen. paragraphIndex (item
   * S6/E4 follow-up) is the active paragraph's real ordinal, captured by
   * orchestrator.js at the moment it decided to intervene — see that
   * file's own comment. Threaded through to questionCard.show()'s context
   * purely so an eventual onAnswered record can carry it; nothing in this
   * function's own question-generation logic reads it.
   *
   * Item 13a, affordance 3 (active surfacing): when state.substate is
   * 'unclear' — today, always, since no dedicated confusion/overload
   * signal exists yet (items 13b/13c/13d build those) — the question card
   * ALSO shows the three self-report options alongside the real question,
   * rather than replacing it. Deliberately additive, not a swap: the
   * question is still this system's primary intervention (the project notes
   * decision #1), and the self-report options are what "visibly ask rather
   * than infer" actually means here — an honest admission next to the
   * question, not instead of it. Costs no extra budget: it rides the SAME
   * 'ask' interruption intervention-policy.js already gated before this
   * function was ever called. */
  // A card that takes too long to make is dropped, not shown late. The three automatic paths (question, explanation or
  // repair, scheduled review) all ask the server and wait. A slow answer (a rate limit and a retry, a bad connection)
  // used to put a card up after the reader had scrolled far past the paragraph, or opened another page. Now, after
  // GENERATION_MAX_MS the result is thrown away and nothing is shown or counted, and a result that does arrive in time
  // is shown only if the paragraph it is about is still near the screen. A card the reader asked for (a selection, a
  // button) is not affected: they are waiting for it.
  const GENERATION_MAX_MS = 15000;
  function withDeadline(promise, fallback) {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(fallback), GENERATION_MAX_MS);
      Promise.resolve(promise).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
    });
  }
  function generationIsStale(el, startedAt) {
    if (Date.now() - startedAt > GENERATION_MAX_MS) return true;
    if (!el) return false;
    try {
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      if (r.width === 0 && r.height === 0) return false; // not laid out (a test, a hidden frame): nothing to judge
      return r.bottom < -vh * 0.5 || r.top > vh * 1.5;
    } catch (e) { return false; }
  }

  /* The last check before an automatic card goes up: wait for a pause in what the reader is doing (quiet-moment.js), then
   * make sure the card still makes sense: the assistant and cards still on, no other card opened meanwhile, the paragraph
   * still near the screen. A card the reader asked for goes up at once. */
  async function goodMoment(el, decision) {
    if (decision?.selfReported === true) return true;
    const openBefore = !!ui.hasVisibleQuestionCard?.(); // the policy already ruled on a card that was open when it decided
    if (orchestratorRef?.waitForQuiet && !(await orchestratorRef.waitForQuiet())) return false;
    if (!s().assistantEnabled || s().showInterventions === false) return false;
    if (!openBefore && ui.hasVisibleQuestionCard?.()) return false;
    if (ui.hasExplanationInUse?.() === true) return false; // they are reading an explanation: nothing lands on top of it
    if (readerBusy()) return false; // they reached the end, or the page's own questions, while this was being made
    return !generationIsStale(el, Date.now());
  }

  // A reader who asked for help (a self-report) must never be left with nothing when generation fails; an automatic
  // card that cannot be made stays silent, as before.
  function helpUnavailable(decision) {
    if (decision?.selfReported !== true) return;
    try { ui.showStatusToast(t('help.unavailable', uiLang()), 6000); } catch (e) {}
  }

  async function handleAsk(decision, state, target, paragraphIndex, { bankOnly = false } = {}) {
    const el = target || (currentParagraph?.type === 'dom' ? currentParagraph.data : null);
    const text = el ? (el.innerText || el.textContent || '').trim() : (state.signal?.text || '');
    if (!text) return false;

    // Step 12A: this and checkRetentionCandidate (below) are the two
    // AUTOMATIC paths that reach AI generation — see automatic-
    // intervention-guard.js's own header. orchestrator.js's own
    // interventionInFlight already keeps a second state-subscription
    // dispatch from re-entering this function, but checkRetentionCandidate
    // is invoked from onParagraphRead, entirely outside that guard, so it
    // is not enough on its own to prevent this specific function and that
    // one from generating concurrently. Acquired after the text/target
    // extraction above (which never reaches an AI call either way, so
    // guarding it would serve nothing), released in `finally` regardless
    // of how generation or presentation turns out.
    if (!automaticInterventionGuard.tryAcquire()) return false;
    try {
      const identity = computeIdentity(text);
      // Item 44: same engine, same rule, as every other caller — in practice
      // this is almost always 'recognition' here, since the interruption
      // budget already refuses to ask about the same paragraph twice
      // automatically; a higher rung only comes up if this exact paragraph
      // was already tested via a review or the quiz earlier this session.
      // A light check (the learner's own evidence on this concept says a short confirmation is enough) is one easy question.
      const level = decision.light || bankOnly ? 'recognition' : await pickLevel(identity);
      const opts = { ...(level !== 'recognition' ? { level } : {}), ...(bankOnly ? { bankOnly } : {}) };

      const startedAt = Date.now();
      const questions = await withDeadline(fetchQuestions(text, opts), []);
      if (!questions.length) {
        // They asked for help and no question could be made: an explanation a person wrote, when there is one.
        const source = decision.selfReported === true && !bankOnly ? await withDeadline(nextSource(identity.knowledgeUnitId, 'explain'), null) : null;
        if (source && showSourceCard(source, { anchorRect: el?.getBoundingClientRect?.() ?? null })) {
          reportIntervention(decision.interventionId, identity.knowledgeUnitId, Number.isInteger(paragraphIndex) ? paragraphIndex : null, 'ask', text, 'explain');
          return true;
        }
        helpUnavailable(decision);
        return false;
      }
      if (generationIsStale(el, startedAt)) return false;
      if (!(await goodMoment(el, decision))) return false;

      let anchorRect = null;
      try { if (el) anchorRect = el.getBoundingClientRect(); } catch (e) {}
      if (el) highlightElement(el, 4000);

      const evidenceOverride = engineModule.evidenceLineForLevel(level);

      // Step 5: minted by intervention-policy.js at the moment this 'ask'
      // decision was made (the "intervention selected" step of the causal
      // chain) — reused here as-is, not regenerated, so the id genuinely
      // identifies the decision that led to this presentation.
      const interventionId = decision.interventionId;
      const shown = questionCard.show(pickVariant(questions), {
        evidence: evidenceOverride ? [evidenceOverride] : decision.evidence,
        anchorRect,
        paragraphKey: identity.paragraphKey,
        knowledgeUnitId: identity.knowledgeUnitId,
        paragraphIndex: Number.isInteger(paragraphIndex) ? paragraphIndex : null,
        showSelfReport: state.substate === 'unclear',
        interventionId,
        passage: text,
        why: whyFor('ask', { evidence: decision.evidence }),
      });
      if (shown) {
        reportIntervention(interventionId, identity.knowledgeUnitId, Number.isInteger(paragraphIndex) ? paragraphIndex : null, 'ask', text, 'retrieve');
      } else {
        // Step 12A: generation succeeded (a real, usable question came
        // back) but presentation did not — diagnostic-only, never a budget
        // spend. record() (called by orchestrator.js) already only runs
        // when `shown` is true, unchanged by this item; this is purely
        // what makes the "spent but not shown" case observable, per the
        // Step 12 audit's §6/§15 finding. Structural fields only —
        // decision.action/decision.reason are the same fixed, generic
        // strings orchestrator.js's own debugEnabled branch already logs,
        // never passage text, an id, or a hash.
        diagLog.log('questions', `generated_not_presented action=${decision.action} reason=${decision.reason}`);
      }
      return shown;
    } finally {
      automaticInterventionGuard.release();
    }
  }

  /* Learning Intelligence step 24 — explain / repair generation.
   *
   * Reached from the exact same onIntervention() 'ask' branch handleAsk is
   * (Step 23 kept decision.action === 'ask' for every policyAction that
   * renders through the question-card shell — see intervention-policy.js's
   * own POLICY_ACTIONS header, "several policyActions share one rendering
   * on purpose"); onIntervention below picks THIS function over handleAsk
   * specifically when decision.policyAction is 'explain' or 'repair'.
   *
   * kind: 'explain' | 'repair', passed straight through from the caller.
   * Chooses the generation mode here — the one place the two intents'
   * actual server-side DIFFERENCE is decided on this client: 'explain' asks
   * for mode 'explain_more' (the SAME generator a wrong retrieval answer
   * already offers — explain is genuinely that same kind of help, offered
   * proactively rather than only after a miss); 'repair' asks for the new
   * 'repair' mode (src/ai/summary-prompts.js, alcoiaServer step 24),
   * addressing a specific prior insufficient attempt rather than a first
   * encounter. Both are constrained mode strings validated server-side
   * against SUPPORTED_MODE_SET (step 24 §6/§7) — never a free-text prompt
   * built or sent by this client.
   *
   * Bounded-content discipline (step 24 §8): `text` is the SAME single
   * paragraph extraction handleAsk already uses — no new content source,
   * no whole-page or document transmission, no new Content Intelligence
   * fetch (step 24 §16) — fetchSummary() below sends exactly that text,
   * the identical bounded call every other summarize mode already makes.
   *
   * Shares handleAsk's own automaticInterventionGuard: this is the second
   * of the two automatic, AI-generation-triggering paths in this file (see
   * automatic-intervention-guard.js's own header) — the guard is held for
   * the full duration of the generation call, released only in `finally`,
   * so a concurrent retrieval/explain/repair/retention generation can never
   * overlap this one. */
  /* When no explanation can be made (the AI is down or over its limit) the reader gets, in this order: an explanation a
   * person wrote for this passage (inside makeExplanation), a stored question about it with its stored explanation, which
   * needs no AI, and only then a line saying help is not available. The last two are for a reader who asked; a card
   * alcoia would have shown on its own stays silent. */
  async function handleExplainOrRepair(kind, decision, state, target, paragraphIndex, textOverride) {
    const shown = await makeExplanation(kind, decision, state, target, paragraphIndex, textOverride);
    if (shown !== 'no_help') return shown;
    if (decision?.selfReported !== true) return false;
    return handleAsk(decision, state, target, paragraphIndex, { bankOnly: true });
  }

  const MAX_EXPLANATIONS = 3;
  async function makeExplanation(kind, decision, state, target, paragraphIndex, textOverride) {
    const el = textOverride ? null : (target || (currentParagraph?.type === 'dom' ? currentParagraph.data : null));
    const text = textOverride || (el ? (el.innerText || el.textContent || '').trim() : (state.signal?.text || ''));
    if (!text) return false;

    if (!automaticInterventionGuard.tryAcquire()) return false;
    try {
      const identity = computeIdentity(text);
      // An explanation for a paragraph built on a relationship (cause, dependence, contrast...) points the reader
      // at how the ideas connect; any other explanation, and every repair, is unchanged.
      // (A connection note already shown on this paragraph is not repeated: the next card is a plain explanation.)
      const usedHere = helpUsedOn(identity.paragraphKey);
      // With an idea to start from, the explanation already is the connection, made from what this reader knows.
      const est = learnerEstimates.get(identity.knowledgeUnitId);
      // Someone who asked wants to understand this, now: the first answer is about the words they pointed at, in plain words.
      // (A note on how two ideas connect was the usual first card here, and nobody who had asked found it helped.)
      const asked = decision?.selfReported === true && !decision.notHelped;
      const pointed = asked && askedAbout && Date.now() - askedAbout.at < 60000 ? sentenceWith(text, askedAbout.words) : null;
      const doubted = Boolean(pointed && askedAbout.doubted);
      const relate = kind !== 'repair' && !asked && hasRelationCues(text) && !usedHere.has('relate') && !est?.heldIdea && !est?.prerequisiteIdea;
      const mode = doubted ? 'explain_more' : kind === 'repair' ? 'repair' : decision?.summaryMode === 'simplify' ? 'simplify' : relate ? 'relate' : 'explain_more';
      // The way of explaining is chosen from THIS learner's own results (their account profile), mostly the best so far and
      // sometimes another so the order can change. Only explain and repair have styles; with no profile there is none.
      // The KIND of difficulty picks the layout when it is clear. Someone who said "I don't know" needs the idea built from
      // an example, step by step, not a different wording; everything else keeps the learner's own learned order.
      const preferStyles = est?.reason === 'said_dont_know' ? ['example_first', 'step_by_step'] : null;
      // Plainer on each later card for the same paragraph: the first card keeps the ordinary everyday-words wording, a
      // second asks for no jargon, a third for the smallest steps. Only the words change, never the facts.
      const cardsSoFar = [...usedHere].filter((t) => t.startsWith('#')).length;
      // After "Not really" every card counts, a connection note too.
      const waysSoFar = Math.max(cardsSoFar, [...usedHere].filter((t) => !t.startsWith('#')).length);
      const helpsSoFar = decision?.notHelped ? waysSoFar : cardsSoFar;
      const plainness = mode === 'relate' ? null : helpsSoFar >= 2 ? 'basic' : helpsSoFar === 1 || asked ? 'plain' : null;
      const style = mode === 'relate' || doubted ? null : pickExplanationStyle(mode, identity.knowledgeUnitId, identity.paragraphKey, preferStyles);
      // Sometimes one sentence carries the paragraph; then the explanation is about that sentence, which is marked on
      // the page (key-terms.js says when). Only for a plain explanation of a paragraph on
      // the page, and only while "Mark key words when explaining" is on.
      const focusSentence = pointed && mode === 'explain_more' ? pointed : (mode === 'explain_more' && el && s().autoKeyTerms !== false)
        ? keyTermsModule.centralSentence(text) : null;
      // From the reading's own claims (document graph, via the estimates): a repair whose paragraph rests on an earlier
      // idea the learner has not shown they hold explains that idea first; otherwise an explanation starts from an idea
      // they have shown they hold. Both combine with the central
      // sentence: the earlier or held idea is the starting point, the marked sentence is what gets explained.
      // Either idea may come from another reading: the server knows how this learner did on it there.
      const ideaOpts = est?.prerequisiteIdea ? { prerequisite: est.prerequisiteIdea } : est?.heldIdea ? { held: est.heldIdea } : {};
      const startsFrom = ideaOpts.prerequisite && est.prerequisiteIdeaName ? { key: 'card.startsFirst', idea: est.prerequisiteIdeaName }
        : ideaOpts.held && est.heldIdeaName ? { key: 'card.startsKnown', idea: est.heldIdeaName } : null;
      const startedAt = Date.now();
      // The bottom of the ladder. Two explanations here have not been enough, so one written by a person comes before a
      // third from alcoia. With none to show, the plainest explanation is made as before.
      const person = nextSource(identity.knowledgeUnitId, kind);
      const showPerson = async () => {
        const source = await withDeadline(person, null);
        if (!source || generationIsStale(el, startedAt)) return false;
        if (!(await goodMoment(el, decision))) return false;
        let rect = null;
        try { if (el) rect = el.getBoundingClientRect(); } catch (e) {}
        decision.closeThis?.();
        if (!showSourceCard(source, { anchorRect: rect, why: whyFor(kind === 'repair' ? 'repair' : 'explain') })) return false;
        if (el) highlightElement(el, 4000);
        noteHelpUsed(identity.paragraphKey, 'source');
        reportIntervention(decision.interventionId, identity.knowledgeUnitId, Number.isInteger(paragraphIndex) ? paragraphIndex : null, 'ask', text, kind === 'repair' ? 'repair' : 'explain');
        return true;
      };
      if (helpsSoFar >= 2 && await showPerson()) return true;
      const generated = await withDeadline(fetchSummary(text, mode, '', { paragraphKey: identity.paragraphKey, style, focus: focusSentence, ...(plainness ? { plainness } : {}), ...(doubted ? { doubted } : ideaOpts) }), null);
      if (!generated) {
        return (await showPerson()) ? true : 'no_help';
      }
      if (generationIsStale(el, startedAt)) return false;
      // Asked "Did this help?" when there is something to learn or something else to offer. "Not really" brings the
      // person's explanation straight away: the reader just said this one did not do it.
      const spare = await Promise.race([person, new Promise((r) => { setTimeout(() => r(null), 400); })]);
      if (!(await goodMoment(el, decision))) return false;
      // Otherwise alcoia explains it again in another way: a layout this paragraph has not had, in plainer words. At most
      // MAX_EXPLANATIONS for one paragraph.
      const another = waysSoFar + 1 < MAX_EXPLANATIONS;
      let saidHelped = false;
      const onFeedback = !style && !spare && !another ? null : (helped) => {
        if (style) { noteStyleFeedback(mode, style, helped); try { transferTracker?.noteTap(identity.knowledgeUnitId); } catch (e) {} }
        try { if (helped) leftOpen.settle(identity.knowledgeUnitId); else leftOpen.note(identity.knowledgeUnitId, 'help_no', { text, index: paragraphIndex }); } catch (e) {}
        saidHelped = helped === true;
        if (helped) return undefined;
        if (spare) return () => showSourceCard(spare, { anchorRect });
        return !another ? undefined : { later: async (closeThis) => (await makeExplanation(kind, {
          ...decision, closeThis, // the next card takes this one's place
          selfReported: true, notHelped: true, summaryMode: undefined, evidence: [], interventionId: interventionIdModule.generateInterventionId(),
        }, state, target, paragraphIndex, textOverride)) === true };
      };

      let anchorRect = null;
      try { if (el) anchorRect = el.getBoundingClientRect(); } catch (e) {}
      if (el) highlightElement(el, 4000);

      // Step 5: same reuse pattern as handleAsk — this decision's own
      // interventionId, minted by intervention-policy.js at the moment the
      // explain/repair decision was made, never regenerated here.
      const interventionId = decision.interventionId;
      decision.closeThis?.();
      const shown = questionCard.showExplanation(kind, generated, {
        evidence: decision.evidence,
        anchorRect,
        paragraphKey: identity.paragraphKey,
        knowledgeUnitId: identity.knowledgeUnitId,
        interventionId,
        why: relate || decision.notHelped ? null : whyFor(kind === 'repair' ? 'repair' : 'explain'),
        ...(focusSentence ? { focusSentence } : {}),
        ...(startsFrom ? { startsFrom } : {}),
        ...(onFeedback ? { onFeedback } : {}),
        // Closed without a "Yes": the help stays within reach. The small "?" stands beside the paragraph, and opening it
        // explains the part again in another way. A reader who scrolls on and feels stuck later finds it where they left it.
        onClosed: () => {
          if (saidHelped || !margin || !el || helpUsedOn(identity.paragraphKey).size > 6) return;
          margin.add(identity.paragraphKey, el, { text, paragraphIndex, reported: true, identity }, { again: true, quiet: true });
        },
      });
      if (shown) { try { leftOpen.note(identity.knowledgeUnitId, 'help', { text, index: paragraphIndex }); } catch (e) {} }
      if (shown && style) noteStyleShown(mode, style, identity.paragraphKey);
      if (shown) noteHelpUsed(identity.paragraphKey, mode === 'relate' ? 'relate' : style || '_default');
      if (shown) margin?.remove(identity.paragraphKey); // helped: the mark has done its job
      // The passage's key phrases stay marked on the page while the reader works through it (Settings can turn this off;
      // hover shows an x and a click removes a mark). Only when the card is about a paragraph element on the page.
      if (shown && el && s().autoKeyTerms !== false) {
        try {
          const sentenceMarked = focusSentence ? keyTermsModule.markSentence(el, focusSentence) : false;
          if (!sentenceMarked) keyTermsModule.markKeyTerms(el, cueModule.cuesOf(generated).passageCues);
        } catch (e) { /* marking is optional */ }
      }
      // Remembered so a later transfer check can say whether this explanation carried over (assigned readings only).
      if (shown) { try { transferTracker?.noteExplained(identity.knowledgeUnitId, { text, mode, style, paragraphIndex }); } catch (e) {} }
      if (shown) {
        // Step 12: same intervention-evidence contract as handleAsk, same
        // wire-level type 'ask' — interventions.type's own CHECK constraint
        // (alcoiaServer) has no separate 'explain'/'repair' value, and this
        // item's own §12 is explicit that reporting stays additive-or-
        // reused rather than inventing a new type. The retrieve/explain/
        // repair distinction lives in which generation mode produced the
        // content the reader actually saw, not in a new reporting field.
        reportIntervention(interventionId, identity.knowledgeUnitId, Number.isInteger(paragraphIndex) ? paragraphIndex : null, 'ask', text, decision.policyAction === 'repair' ? 'repair' : 'explain');
      } else {
        diagLog.log('questions', `generated_not_presented action=${decision.action} policyAction=${decision.policyAction} reason=${decision.reason}`);
      }
      return shown;
    } finally {
      automaticInterventionGuard.release();
    }
  }

  /* Marks in the margin (margin-marks.js): the reader can open one for an explanation of that paragraph, or leave it. */
  const MARK_SEEN_KEY = 'sra_mark_explained';
  const marksModule = await loadModule('src/content/margin-marks.js');
  const margin = typeof ui.createLayer !== 'function' ? null : marksModule.createMarginMarks({
    createLayer: () => ui.createLayer(),
    scrollBox: () => (document.documentElement.classList.contains('is-fullscreen') ? document.querySelector('.annotator') : null),
    words: { get help() { return t('mark.help', uiLang()); }, get first() { return t('mark.first', uiLang()); } },
    // Said once, ever: what the mark is.
    explainOnce: async () => {
      const got = await new Promise((resolve) => chrome.storage.local.get({ [MARK_SEEN_KEY]: false }, resolve));
      if (got[MARK_SEEN_KEY]) return false;
      chrome.storage.local.set({ [MARK_SEEN_KEY]: true });
      return true;
    },
    onOpen: (data, el) => openMark(data, el),
  });

  async function addMark(el, paragraphIndex, reported) {
    if (!margin || !s().assistantEnabled || s().showInterventions === false) return;
    // A reader who turned cards away twice on this page asked to be left alone. "?" at the bottom is still there.
    if ((orchestratorRef?.interventionPolicy?.stats?.().quietStage ?? 0) >= 2) return;
    const text = String(el?.innerText || el?.textContent || '').trim();
    if (wordCount(text) < 20) return;
    const identity = computeIdentity(text);
    const est = learnerEstimates.get(identity.knowledgeUnitId);
    if (est?.action === 'abstain') return; // they have shown they know this one
    if (!reported && identity.knowledgeUnitId) markedUnits.add(identity.knowledgeUnitId);
    if (await snoozeControl.isActive()) return;
    if (margin.add(identity.paragraphKey, el, { text, paragraphIndex, reported, identity })) {
      try { leftOpen.note(identity.knowledgeUnitId, 'slow', { text, index: paragraphIndex }); } catch (e) {}
      try { decisionLog.record({ kind: 'mark_shown' }); } catch (e) {}
    }
  }

  /* Opening a mark is the reader saying "yes, this one": it is counted as difficulty now, and answered with an explanation
   * (a repair when their last answer here was wrong), through the same path as any help they ask for. */
  async function openMark(data, el) {
    const { text, paragraphIndex, identity } = data;
    if (!data.reported) { data.reported = true; host.onStruggle(text, paragraphIndex, null, null); }
    try { decisionLog.record({ kind: 'mark_opened' }); } catch (e) {}
    const est = learnerEstimates.get(identity.knowledgeUnitId);
    const kind = est?.action === 'intervene' && est.kind === 'repair' ? 'repair' : 'explain';
    const decision = {
      allow: true, action: 'ask', policyAction: kind, selfReported: true, reason: 'the reader opened a margin mark',
      evidence: [], paragraphKey: identity.paragraphKey, interventionId: interventionIdModule.generateInterventionId(),
    };
    const shown = await handleExplainOrRepair(kind, decision, { signal: { text } }, el, paragraphIndex);
    if (shown) orchestratorRef?.interventionPolicy?.record(decision);
    return shown === true;
  }

  /* Intelligence-architecture audit, step 7 -- a due retention item becomes
   * an actual interruption only if it matches a paragraph the reader is
   * ALREADY reading (never reconstructed from the hash -- see retention.js's
   * own header) and the intervention policy allows it (due is a candidate,
   * not an order — the project notes' own step 7 entry). Called fire-and-forget
   * from onParagraphRead below, mirroring handleAsk's own shape closely but
   * triggered by dueKnowledgeUnits, never by a classified reading state.
   *
   * Deliberately checks assistantEnabled and snoozeControl itself, the same
   * two gates onIntervention already applies to every state-driven
   * interruption — this path reaches the screen through a completely
   * different trigger (onParagraphRead, not the state-engine subscription
   * onIntervention normally answers), so nothing upstream of this function
   * already checked either for it. */
  async function checkRetentionCandidate(text, paragraphIndex) {
    if ((!dueKnowledgeUnits.size && !focusKnowledgeUnits.size) || !text) return;
    if (!s().assistantEnabled) return;
    // "Show intervention popups" (settings: Interventions) — a view-only
    // switch, same reasoning as onIntervention's own check below: detection,
    // scheduling and reporting all keep running underneath, only the card
    // itself never reaches the screen while this is off.
    if (s().showInterventions === false) return;
    if (!orchestratorRef?.interventionPolicy) return;

    const identity = computeIdentity(text);
    if (!identity.knowledgeUnitId) return;
    const isDue = dueKnowledgeUnits.has(identity.knowledgeUnitId);
    // A due review comes first. An instructor focus is only a preference among moments the policy
    // already allows, and never while the reader is struggling or drifting: it must not add friction.
    const isFocus = !isDue && focusKnowledgeUnits.has(identity.knowledgeUnitId) && lastCogState !== 'struggling' && lastCogState !== 'drifting' && lastCogState !== 'away';
    if (!isDue && !isFocus) return;

    if (await snoozeControl.isActive()) return;

    // Step 9A: ui.hasVisibleQuestionCard() is called directly here (this
    // closure already holds `ui`, unlike orchestrator.js, which reaches it
    // through host.isQuestionCardVisible() instead — see that callback's
    // own comment below for why two different call sites need two
    // different paths to the same fact).
    const decision = orchestratorRef.interventionPolicy.evaluateRetentionCandidate({
      paragraphKey: identity.paragraphKey,
      questionCardVisible: ui.hasVisibleQuestionCard(),
      kind: isFocus ? 'focus' : 'retention',
      mode: isFocus ? focusKnowledgeUnits.get(identity.knowledgeUnitId) : undefined,
    });
    if (!decision.allow) return;

    // A flagged concept the learner reliably does not know: help comes first (an explanation, or a direct correction
    // when confident wrong answers dominate), through the same generation, guard and card as any other explanation.
    if (isFocus && (decision.policyAction === 'explain' || decision.policyAction === 'repair')) {
      const kind = decision.policyAction === 'repair' ? 'repair' : 'explain';
      const shown = await handleExplainOrRepair(kind, decision, { signal: { text } }, null, paragraphIndex, text);
      if (shown) {
        orchestratorRef.interventionPolicy.record(decision);
        focusKnowledgeUnits.delete(identity.knowledgeUnitId);
        presentedRetentionUnits.add(identity.knowledgeUnitId);
      }
      return;
    }

    // Step 12A: same shared guard handleAsk acquires — see that function's
    // own comment, and automatic-intervention-guard.js's header. This is
    // the one call site the guard actually exists for: this function is
    // reached from onParagraphRead, fire-and-forget, outside
    // orchestrator.js's own interventionInFlight entirely, so without this
    // a due retention candidate and a state-driven ask could both reach
    // fetchQuestions() at once.
    if (!automaticInterventionGuard.tryAcquire()) return;
    try {
      // A light check (a flagged idea the learner already knows) is one short, easy confirmation, never a stretch.
      const level = decision.light ? 'recognition' : await pickLevel(identity);
      const opts = level !== 'recognition' ? { level } : {};
      const startedAt = Date.now();
      const questions = await withDeadline(fetchQuestions(text, opts), []);
      if (!questions.length) return;
      if (generationIsStale(null, startedAt)) return;
      if (!(await goodMoment(null, decision))) return;

      const shown = questionCard.show(pickVariant(questions), {
        evidence: decision.evidence,
        paragraphKey: identity.paragraphKey,
        knowledgeUnitId: identity.knowledgeUnitId,
        paragraphIndex: Number.isInteger(paragraphIndex) ? paragraphIndex : null,
        interventionId: decision.interventionId,
        passage: text,
        why: whyFor('retention', { focus: !!isFocus }),
        ...(isFocus ? {} : { contextLine: contextLineFor(text) }), // a scheduled review of an earlier paragraph
      });
      // "Budget spent only on yes" — the same rule orchestrator.js's own
      // comment states for handleAsk's path, applied here directly since
      // this path has no orchestrator call site to do it for us.
      if (shown) {
        orchestratorRef.interventionPolicy.record(decision);
        // A focus question is an ordinary 'ask': only a 'retention' answer moves a review schedule.
        reportIntervention(decision.interventionId, identity.knowledgeUnitId, Number.isInteger(paragraphIndex) ? paragraphIndex : null, isFocus ? 'ask' : 'retention', text, undefined, isFocus ? 'focus' : 'retention');
        // Belt-and-suspenders alongside the policy's own paragraph-key dedup:
        // this specific knowledge unit has now been presented this session,
        // so it should not be attempted again even if a later paragraph
        // happens to produce a different paragraphKey for the same
        // knowledgeUnitId (duplicate content at a different position).
        dueKnowledgeUnits.delete(identity.knowledgeUnitId);
        focusKnowledgeUnits.delete(identity.knowledgeUnitId);
        // Step 27: also remembered past this single delete, since
        // refreshRetentionDue() can otherwise resurrect this exact entry
        // from a still-stale server response before this presentation's own
        // outcome has had a chance to advance/regress it -- see that
        // function's own comment above for the full race.
        presentedRetentionUnits.add(identity.knowledgeUnitId);
      } else {
        // Step 12A: same "generated but not presented" diagnostic as
        // handleAsk — see that function's own comment for the exact
        // conditions and privacy reasoning.
        diagLog.log('questions', `generated_not_presented action=${decision.action} reason=${decision.reason}`);
      }
    } finally {
      automaticInterventionGuard.release();
    }
  }

  /* Scheduled quick checks ("probes"). A reader who reads smoothly triggers nothing, which leaves the instructor
   * with no evidence from exactly the students who are doing well, and can make a fluent reader think the tool
   * is not working. So, in an assigned reading only, a short quick check is offered after a set amount of
   * material has been read, then again after each further stretch, for as long as the reading goes on. The
   * amount is measured in words actually read (each paragraph counted once), so it adapts to the length of the
   * material without scanning it: a long reading gets more checks, a short one may get none.
   *
   * It is deliberately modest:
   *   - never while the reader is struggling or drifting (the help path owns those moments);
   *   - never when anything was shown or answered in the current stretch (the stretch restarts, see probeCovered);
   *   - never about a paragraph the learner has already shown they know (the server's estimate says abstain);
   *   - always through the same policy gates as every other question (budget, 3-minute gap, dismissal
   *     back-off, one card at a time), and it can never take the last free slot of the session budget;
   *   - tagged 'probe' so its answers stay distinguishable from questions triggered by difficulty;
   *   - about a paragraph chosen AT RANDOM from those already read since the last check, not the one just read:
   *     a question on the paragraph in front of you tests short-term echo, a question on an earlier one tests
   *     what stayed. A paragraph is asked about at most once per session.
   * Questions alternate between multiple choice and fill-in-the-blank (choose the word). */
  const PROBE_FIRST_WORDS = 500;
  // Then 500 words after the last card of any kind, or at the end of a section when that comes first, as long as there was
  // enough in it to ask about (owner decision, 25 December 2026). The gap between cards still applies on top.
  const PROBE_EVERY_WORDS = 500;
  const PROBE_SECTION_MIN_WORDS = 150;
  // About one question for every 500 words read, so checks twice as often are not twice the questions.
  const probeSize = () => Math.max(1, Math.min(PROBE_CAROUSEL_CAP, Math.round(probe.words / PROBE_EVERY_WORDS)));
  const PROBE_MIN_PARAGRAPH_WORDS = 30;
  // A quick check never appears within this long after a normal card, and if both are due at once the normal
  // card goes first (the check simply waits for the next paragraph).
  const PROBE_QUIET_MS = 30000;
  const probeBlocked = () => (
    readerBusy() ||
    ui.hasVisibleQuestionCard() || ui.hasExplanationInUse?.() === true
    || (lastNormalCardAt !== 0 && Date.now() - lastNormalCardAt < PROBE_QUIET_MS)
    || lastCogState === 'struggling' || lastCogState === 'drifting' || lastCogState === 'away'
  );
  const PROBE_MIN_READING_MS = 30000;
  const probe = { words: 0, dwell: 0, nextAt: PROBE_FIRST_WORDS, counted: new Set(), asked: 0, busy: false, sectionWaiting: false, read: [], askedKeys: new Set(), lastTyped: false };
  const PROBE_READ_CAP = 80;
  const wordCount = (t) => (String(t || '').trim().match(/\S+/g) || []).length;
  // Quick checks are spaced by how THIS learner has responded to them (their profile on the account): a learner who keeps
  // turning them away gets them further apart, one who engages gets them closer, and one who reliably turns them away
  // gets none. Without a profile the spacing is the starting value.
  /* Transfer check. An answer right after an explanation is recorded as assisted (it shows the reader could answer with
   * the help in front of them). This asks a NEW application-level question (or, at recall depth, a delayed recall
   * question) to see whether the idea carries over. The server says whether a unit needs one and at which tier from its
   * own clock; the page adds what only it can see: at least two other paragraphs read since the explanation. It goes
   * through exactly the gates every automatic card does (assistant on, interventions shown, snooze, one card at a time,
   * the shared budget, cooldown and dismissal back-off, the automatic-intervention guard). A dismissal changes no
   * evidence and the question is not asked again this session. */
  async function checkTransferCandidate(text, paragraphIndex) {
    if (!transferTracker || !learnerEstimatesManager || !text) return;
    if (!s().assistantEnabled || s().showInterventions === false) return;
    if (!orchestratorRef?.interventionPolicy) return;
    const here = computeIdentity(text);
    const candidates = transferTracker.readyUnits().map((r) => ({ unitId: r.unitId, text: r.text, paragraphIndex: r.paragraphIndex ?? (Number.isInteger(paragraphIndex) ? paragraphIndex : null) }));
    if (here.knowledgeUnitId && transferHints.get(here.knowledgeUnitId)?.tier === 'delayed' && !candidates.some((c) => c.unitId === here.knowledgeUnitId)) {
      candidates.push({ unitId: here.knowledgeUnitId, text, paragraphIndex: Number.isInteger(paragraphIndex) ? paragraphIndex : null });
    }
    const open = candidates.filter((c) => !transferDeclined.has(c.unitId) && ![...pendingTransfer.values()].some((p) => p.unitId === c.unitId));
    if (!open.length) return;
    // The server's answer may not know about a fresh explanation yet: ask again, but not more often than once a minute.
    if (open.some((c) => !transferHints.has(c.unitId)) && Date.now() - lastEstimatesAt > 60_000) await refreshLearnerEstimates();
    const ready = open
      .map((c) => ({ ...c, hint: transferHints.get(c.unitId) }))
      .filter((c) => c.hint) // candidates are already limited to spacing-met units and a delayed unit being read
      .sort((a, b) => Number(b.hint.focus) - Number(a.hint.focus));
    const pick = ready[0];
    if (!pick) return;
    const level = pick.hint.level === 'recall' ? 'free_recall' : 'scenario';
    if (!supportedQuestionLevels().includes(level)) return;
    if (await snoozeControl.isActive()) return;

    const identity = computeIdentity(pick.text);
    const decision = orchestratorRef.interventionPolicy.evaluateRetentionCandidate({
      paragraphKey: identity.paragraphKey,
      questionCardVisible: ui.hasVisibleQuestionCard(),
      kind: 'transfer',
    });
    if (!decision.allow) return;
    if (!automaticInterventionGuard.tryAcquire()) return;
    try {
      const fetched = await fetchQuestions(pick.text, { level });
      // Each try is a different question: one already asked about this paragraph is passed over.
      const questions = fetched.filter((q) => !transferTracker.askedBefore(pick.unitId, q?.q));
      if (!questions.length) return;
      if (!(await goodMoment(null, decision))) return;
      const chosen = pickVariant(questions);
      const shown = questionCard.show(chosen, {
        evidence: decision.evidence,
        paragraphKey: identity.paragraphKey,
        knowledgeUnitId: pick.unitId,
        paragraphIndex: pick.paragraphIndex,
        interventionId: decision.interventionId,
        // The grader checks the cited span against this passage, so a free-text answer can be confirmed at all.
        passage: pick.text,
        why: whyFor('transfer'),
        ...(pick.hint.tier === 'delayed' ? { contextLine: contextLineFor(pick.text) } : {}),
      });
      if (shown) {
        orchestratorRef.interventionPolicy.record(decision);
        pendingTransfer.set(decision.interventionId, { unitId: pick.unitId, tier: pick.hint.tier });
        transferTracker.noteAsked(pick.unitId, chosen.q);
        transferHints.delete(pick.unitId);
        reportIntervention(decision.interventionId, pick.unitId, pick.paragraphIndex, 'ask', pick.text, 'retrieve', 'transfer');
      }
    } finally {
      automaticInterventionGuard.release();
    }
  }

  const probeProfile = () => policyProfileManager?.getProfile?.().cards?.probe;
  function noteSmoothReading(text, dwellMs, paragraphIndex) {
    if (!assignmentId || !Number.isInteger(paragraphIndex) || paragraphIndex < 0) return;
    if (lastCogState === 'struggling' || lastCogState === 'drifting' || lastCogState === 'away') return;
    const words = wordCount(text);
    if (words < SMOOTH_MIN_WORDS || !(dwellMs > 0)) return;
    if (words / (dwellMs / 60000) > SMOOTH_MAX_WPM) return;
    const unit = knowledgeUnitModule.computeKnowledgeUnitId(text);
    if (!unit || smoothSent.has(unit) || struggledUnits.has(unit) || helpedUnits.has(unit) || markedUnits.has(unit)) return;
    smoothSent.add(unit);
    submitOutcome({ paragraphIndex, struggled: false, reached: true, source: 'inline', knowledgeUnitId: unit });
  }
  function probeCovered() { probe.sectionWaiting = false; probe.words = 0; probe.read = []; probe.nextAt = Math.round(PROBE_EVERY_WORDS * (probeProfile()?.cooldownFactor ?? 1)); }

  /* "Before you read on" (LearnHarness's predict-then-teach, kept to the reading): once the reader has read every
   * paragraph a later claim rests on, and before they reach it, one short question asks what they expect. They can write
   * it down. Nothing is graded or sent: the words stay in this tab, and come back once, after the paragraph that settles
   * it: the reader says whether they still think so, then sees the reading's own sentence. No verdict. Spends the same interruption budget as
   * every content-triggered card (evaluateContentTrigger), never over an open question card, never while snoozed. */
  async function checkPrediction(text, dwellMs = 0) {
    if (!predictions.length || !text) return;
    if (leftOpenModule.isSkim(wordCount(text), dwellMs)) return; // scrolled past: it has settled nothing for them
    const unitId = computeIdentity(text).knowledgeUnitId;
    if (!unitId) return;
    predictionReadUnits.add(unitId);
    for (const [settledBy, written] of predictionsWritten) {
      if (!predictionReadUnits.has(settledBy) || ui.hasVisibleQuestionCard() || ui.hasExplanationInUse?.() || readerBusy() || !s().assistantEnabled || s().showInterventions === false || await snoozeControl.isActive()) continue;
      predictionsWritten.delete(settledBy);
      const about = predictions.find((x) => x.unitId === settledBy)?.prompt; // said again: by now they have forgotten it
      questionCard.showExplanation('explain', `${about ? `${about} ` : ''}${t('pred.settled', uiLang(), { text: written })}`, { paragraphKey: `pred-end:${settledBy}`, isPrompt: true, ownWords: true, stillThink: { says: predictions.find((x) => x.unitId === settledBy)?.says || '' } });
      return;
    }
    const p = predictionToOffer(predictions, { justRead: unitId, readUnits: predictionReadUnits, shown: predictionsShown });
    if (!p) return;
    if (!s().assistantEnabled || s().showInterventions === false || !orchestratorRef?.interventionPolicy) return;
    if (ui.hasVisibleQuestionCard() || ui.hasExplanationInUse?.() || readerBusy()) return;
    if (await snoozeControl.isActive()) return;
    const decision = orchestratorRef.interventionPolicy.evaluateContentTrigger({ paragraphKey: `pred:${p.unitId}` });
    if (!decision.allow) return;
    // One card at a time: a quick check or an explanation may be on its way already, asked for a moment earlier and still
    // being fetched. Without this the two arrived together. (This runs to the end without waiting, so it holds nothing up.)
    if (!automaticInterventionGuard.tryAcquire()) return;
    automaticInterventionGuard.release();
    predictionsShown.add(p.unitId);
    const lead = t('pred.before', uiLang());
    const shown = questionCard.showExplanation('explain', `${lead} ${p.prompt}`, {
      paragraphKey: `pred:${p.unitId}`, isPrompt: true,
      write: { onDone: (written) => {
        predictionsWritten.set(p.unitId, written.replace(/[.。]+$/, ''));
        try { ui.showStatusToast(t('pred.kept', uiLang()), 5000); } catch (e) { /* said once, never needed */ }
      } },
    });
    if (shown) orchestratorRef.interventionPolicy.record(decision);
  }

  /* Smooth-reading carousel (docs/TODO-NOW.md). Instead of one question about one random paragraph, a reader who has read
   * smoothly gets a short run of stored questions, one per paragraph, each answered in the same card with the stored
   * explanation shown straight away. Up to PROBE_CAROUSEL_CAP (3, provisional) questions, taken from the paragraphs read since
   * the last card of any kind (probe.read is reset by every card), never one the learner already knows (estimate says
   * abstain), never one already asked. No confidence step, no model call. One policy decision pays for the whole run; the
   * next card waits while anything else is on screen or the reader is struggling, and a reader who closes a card early ends
   * the run (one dismissal for the back-off, none for the rest). Each answer sends its own outcome (type 'probe').
   * Returns true when a carousel was started (it then owns the rest), false when no stored question exists. */
  const PROBE_CAROUSEL_CAP = 3;
  const MAX_LOOKED = 8; // paragraphs looked up in one run: the server allows 10 in 10 seconds
  const LOOK_FURTHER = 3; // stored questions looked at beyond the number shown, to find one worth asking
  async function runProbeCarousel(choices, first, decision) {
    if (!assignmentId) return false;
    const size = probeSize();
    // Spread out, no repeated idea, new before already-tested (carousel-pick.js). A paragraph with no stored question, or one
    // that repeats an idea already in the run, falls through to the next.
    const order = carouselPick.orderCandidates(choices.map((c) => ({ ...c, hasEvidence: learnerEstimates.has(c.identity?.knowledgeUnitId) })), size);
    const queue = [];
    const related = []; // about an idea already in the run, from another side
    let looked = 0;
    for (const c of order) {
      if (queue.length >= size + LOOK_FURTHER || looked >= MAX_LOOKED) break;
      looked += 1;
      const qs = await fetchQuestions(c.text, { bankOnly: true });
      if (!qs.length) continue;
      const item = { ...c, question: pickVariant(qs) };
      const against = [...queue, ...related].map((k) => carouselPick.compare(k, item));
      if (against.includes('repeat')) continue;
      (against.includes('related') ? related : queue).push(item);
    }
    while (queue.length < size && related.length) queue.push(related.shift());
    if (!queue.length) return false;
    // A question that catches something people commonly believe before they read comes first (`held`, set when the
    // questions are made). Asking a reader what they already had right teaches them nothing.
    queue.sort((a, b) => Number(b.question?.held === true) - Number(a.question?.held === true));
    queue.length = Math.min(queue.length, size);
    // Type, then pick: from the first, every second quick check is answered in the reader's own words, and so is one about an idea they
    // already picked right elsewhere. Never on something shaky, and never a question that needs its choices in view (`open`).
    for (const c of queue) {
      const id = c.identity?.knowledgeUnitId;
      const estimate = learnerEstimates.get(id);
      const rung = ideaStart.get(id) ?? estimate?.startLevel ?? null;
      const climbed = rung === 'free_recall' || rung === 'scenario';
      const shaky = estimate?.level === 'needs_help' || rung === 'recognition';
      const type = c.question.open === true && !shaky && supportedQuestionLevels().includes('free_recall')
        && (climbed || !probe.lastTyped);
      if (type) c.question = Object.assign(c.question, { level: 'free_recall' });
      // Every other typed check, and always when the question is about a common wrong belief, gives one of its wrong choices
      // as Sam's answer for the reader to put right: spotting a mistake is a use of the idea that nobody can guess at.
      if (type && (c.question.held === true || !probe.lastSam)) {
        const wrong = c.question.options.filter((_, i) => i !== c.question.answerIndex);
        // The server names the mistake people really make (`sam`); without it, either wrong choice.
        c.question.samSays = wrong.includes(c.question.sam) ? c.question.sam : wrong[Math.min(wrong.length - 1, Math.floor(random() * wrong.length))];
      }
      if (type) probe.lastSam = !!c.question.samSays;
      probe.lastTyped = type;
    }
    if (!(await goodMoment(null, decision))) return true; // no pause came: dropped, and still due at the next paragraph
    if (probeBlocked()) return true; // a normal card appeared while fetching; it has priority, the check is dropped
    let index = 0;
    let missed = 0;
    let stopped = false;
    // The check asks about the part just finished, so it often arrives when the next one has been started: show where they were.
    const place = currentParagraph?.type === 'dom' ? currentParagraph.data : null;
    const finishRun = () => {
      probe.busy = false;
      carouselAnswered = null;
      try { ui.highlightElement(place, 4000); } catch (e) { /* only a pointer */ }
      // After one question the reader has just seen what they missed; the note is for a longer run. It is ours, not the model's.
      if (missed > 0 && index > 0 && !stopped) {
        try { questionCard.showExplanation('explain', t(missed === 1 ? 'carousel.lookAgainOne' : 'carousel.lookAgainMany', uiLang(), { n: missed }), { paragraphKey: 'carousel-end', ownWords: true }); } catch (e) { /* never blocks */ }
      }
    };
    const showAt = async (i) => {
      index = i;
      const item = queue[i];
      const identity = item.identity;
      const interventionId = i === 0 ? decision.interventionId : interventionIdModule.generateInterventionId();
      // Between cards: wait while another card is open or the reader is struggling, drifting or away; give up after a while.
      for (let waited = 0; i > 0 && probeBlocked(); waited += 500) {
        if (waited >= 20000 || stopped) { stopped = true; finishRun(); return; }
        await new Promise((r) => setTimeout(r, 500));
      }
      const idx = Number.isInteger(item.paragraphIndex) ? item.paragraphIndex : null;
      const shown = questionCard.show(item.question, {
        evidence: decision.evidence,
        paragraphKey: identity.paragraphKey,
        knowledgeUnitId: identity.knowledgeUnitId,
        paragraphIndex: idx,
        interventionId,
        passage: item.text,
        why: whyFor('probe'),
        contextLine: contextLineFor(item.text),
        carousel: {
          index: i,
          total: queue.length,
          onNext: () => { if (i + 1 < queue.length) showAt(i + 1).catch(() => { stopped = true; finishRun(); }); else finishRun(); },
          onStop: () => { stopped = true; finishRun(); },
        },
      });
      if (!shown) { stopped = true; finishRun(); return; }
      if (i === 0) orchestratorRef.interventionPolicy.record(decision);
      probe.asked += 1;
      probe.askedKeys.add(item.key);
      reportIntervention(interventionId, identity.knowledgeUnitId, idx, 'probe', item.text, 'retrieve');
    };
    // Count a wrong answer toward the closing line: the card's answer record says whether it was right.
    carouselAnswered = (record) => { if (record && record.correct === false) missed += 1; };
    probe.busy = true;
    try { await showAt(0); } catch (e) { stopped = true; finishRun(); }
    return true;
  }
  let carouselAnswered = null;

  async function checkProbe(text, paragraphIndex, sectionEnd = false, dwellMs = 0) {
    if (!assignmentId || !getSession || !text) return;
    // Scrolled past, not read: it does not count toward the next check and is never what a check asks about.
    if (leftOpenModule.isSkim(wordCount(text), dwellMs)) return;
    probe.dwell += Math.min(dwellMs || 0, 120000);
    const key = text.slice(0, 80).trim();
    if (!probe.counted.has(key)) {
      probe.counted.add(key);
      const n = wordCount(text);
      probe.words += n;
      if (n >= PROBE_MIN_PARAGRAPH_WORDS) {
        probe.read.push({ text, paragraphIndex, key });
        if (probe.read.length > PROBE_READ_CAP) probe.read.shift();
      }
    }
    const sectionDue = (sectionEnd || probe.sectionWaiting) && probe.words >= PROBE_SECTION_MIN_WORDS * (probeProfile()?.cooldownFactor ?? 1);
    if ((probe.words < probe.nextAt && !sectionDue) || probe.busy) return;
    // Nothing to ask someone who has only just started: words counted while they were busy above the reading, or
    // while they were looking for their place, are not words read.
    if (probe.dwell < PROBE_MIN_READING_MS) { probe.sectionWaiting = sectionDue; return; }
    // Not on the heels of a mark: a paragraph that may have been hard is not the moment for a routine check.
    if (markedUnits.has(knowledgeUnitModule.computeKnowledgeUnitId(text))) { probe.sectionWaiting = sectionDue; return; }
    if (wordCount(text) < PROBE_MIN_PARAGRAPH_WORDS && !sectionDue) return; // wait for a substantive paragraph
    if (!s().assistantEnabled || !orchestratorRef?.interventionPolicy) return;
    // Same "Show intervention popups" view-only switch as onIntervention and
    // checkRetentionCandidate — a quick check is still a card on screen.
    if (s().showInterventions === false) return;
    if (probeBlocked()) return;
    // A random paragraph already read in this stretch, not one the learner has shown they know, not one asked before.
    const choices = [];
    for (const p of probe.read) {
      if (probe.askedKeys.has(p.key)) continue;
      const id = computeIdentity(p.text);
      if (!id.knowledgeUnitId) continue;
      const e = learnerEstimates.get(id.knowledgeUnitId);
      if (e && e.action === 'abstain') continue; // already shown they know this one
      choices.push({ ...p, identity: id });
    }
    if (!choices.length) return;
    const chosen = choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
    const identity = chosen.identity;
    text = chosen.text;
    paragraphIndex = chosen.paragraphIndex;
    if (await snoozeControl.isActive()) return;

    const decision = orchestratorRef.interventionPolicy.evaluateRetentionCandidate({
      paragraphKey: identity.paragraphKey,
      questionCardVisible: ui.hasVisibleQuestionCard(),
      kind: 'probe',
    });
    if (!decision.allow) return; // stays due; the next paragraph tries again

    if (!automaticInterventionGuard.tryAcquire()) return;
    probe.busy = true;
    try {
      // The smooth-reading carousel: one stored question per paragraph read smoothly since the last card, up to a few.
      // Needs stored questions; a paragraph with none is skipped, and with none at all the single check below runs as before.
      if (await runProbeCarousel(choices, chosen, decision)) return;
      let questions = await fetchQuestions(text, { kind: probe.asked % 2 === 1 ? 'cloze' : 'recall' });
      if (!questions.length && probe.asked % 2 === 1) questions = await fetchQuestions(text, { kind: 'recall' });
      if (!questions.length) return;
      // Fetching took time: a normal card may have appeared meanwhile. It has priority, so drop the check.
      if (!(await goodMoment(null, decision)) || probeBlocked()) return;
      const shown = questionCard.show(pickVariant(questions), {
        evidence: decision.evidence,
        paragraphKey: identity.paragraphKey,
        knowledgeUnitId: identity.knowledgeUnitId,
        paragraphIndex: Number.isInteger(paragraphIndex) ? paragraphIndex : null,
        interventionId: decision.interventionId,
        passage: text,
        why: whyFor('probe'),
        contextLine: contextLineFor(text), // a probe about an earlier paragraph
      });
      if (shown) {
        orchestratorRef.interventionPolicy.record(decision);
        probe.asked += 1;
        probe.askedKeys.add(chosen.key);
        reportIntervention(decision.interventionId, identity.knowledgeUnitId, Number.isInteger(paragraphIndex) ? paragraphIndex : null, 'probe', text, 'retrieve');
        probeCovered();
      }
    } finally {
      probe.busy = false;
      automaticInterventionGuard.release();
    }
  }

  // A long absence followed by a return to the same paragraph is its own retrieval check, never a struggle
  // signal: the reader may simply have been away. One check per return, and it yields to any normal card.
  const returnCheck = { busy: false, lastAt: 0 };
  const RETURN_CHECK_GAP_MS = 5 * 60 * 1000;
  async function checkReturnCheck(blurMs) {
    if (returnCheck.busy || !s().assistantEnabled || !orchestratorRef?.interventionPolicy) return;
    if (Date.now() - returnCheck.lastAt < RETURN_CHECK_GAP_MS) return;
    const el = currentParagraph?.type === 'dom' ? currentParagraph.data : null;
    const text = el ? String(el.innerText || el.textContent || '').trim() : '';
    if (wordCount(text) < PROBE_MIN_PARAGRAPH_WORDS) return;
    if (probeBlocked() || await snoozeControl.isActive()) return;
    const identity = computeIdentity(text);
    if (!identity.knowledgeUnitId) return;
    const decision = orchestratorRef.interventionPolicy.evaluateRetentionCandidate({
      paragraphKey: identity.paragraphKey,
      questionCardVisible: ui.hasVisibleQuestionCard(),
      kind: 'return_check',
    });
    if (!decision.allow) return;
    if (!automaticInterventionGuard.tryAcquire()) return;
    returnCheck.busy = true;
    try {
      const questions = await fetchQuestions(text, { kind: 'recall' });
      if (!questions.length || !(await goodMoment(null, decision)) || probeBlocked()) return;
      const shown = questionCard.show(pickVariant(questions), {
        evidence: decision.evidence,
        paragraphKey: identity.paragraphKey,
        knowledgeUnitId: identity.knowledgeUnitId,
        paragraphIndex: null,
        interventionId: decision.interventionId,
        passage: text,
        why: whyFor('return_check'),
        contextLine: contextLineFor(text), // a return after an absence
      });
      if (shown) {
        orchestratorRef.interventionPolicy.record(decision);
        returnCheck.lastAt = Date.now();
        reportIntervention(decision.interventionId, identity.knowledgeUnitId, null, 'return_check', text, 'retrieve');
      }
    } finally {
      returnCheck.busy = false;
      automaticInterventionGuard.release();
    }
  }

  // ── Paragraph state — what setCurrentParagraph/setPrevParagraphText/
  // setCogState/getCurrentParagraph hold ──────────────────────────────────
  let currentParagraph = null;
  let prevParagraphText = '';
  let lastCogState = 'unknown';

  // ── Paragraph finder ────────────────────────────────────────────────────
  // pdfHandler/pptxHandler are deliberately not imported or known about
  // here — see this file's own header and the project notes' item-30a section.
  // content.js (today) and the PDF/PPTX viewer (item 30c) both inject
  // whatever handler they detected, or nothing at all.
  let pdfHandler = null;
  let pptxHandler = null;
  function setPdfHandler(h) { pdfHandler = h; }
  function setPptxHandler(h) { pptxHandler = h; }

  const overlayUtils = await loadModule('src/content/overlay-utils.js');

  async function findParagraphAt(cx, cy) {
    if (pdfHandler?.findParagraphAt)  { const p = await pdfHandler.findParagraphAt(cx, cy);  if (p) return { type: 'pdf', data: p }; }
    if (pptxHandler?.findParagraphAt) { const p = await pptxHandler.findParagraphAt(cx, cy); if (p) return { type: 'pptx', data: p }; }
    const el = document.elementFromPoint(cx, cy);
    if (!el) return null;
    return { type: 'dom', data: overlayUtils.getBlockAncestor(el) || el };
  }

  // ── The callback surface orchestrator.js requires ───────────────────
  const host = {
    sessionTracker,
    log,
    findParagraphAt,
    // Stage B: the server's estimate for the knowledge unit of this paragraph element, or null when there is
    // none (no assignment, no account, learner memory off, or simply no evidence yet).
    // Alt+M: the reader marks the paragraph they are on as hard. No card now; it is weighted up for the end-of-session
    // check (the same recall path struggles use) and counted locally. Returns true when there was a paragraph to mark.
    markParagraph: () => {
      try {
        const text = currentParagraphText();
        if (!text) return false;
        sessionRecall.recordStruggle(text);
        try { decisionLog.record({ kind: 'marked' }); } catch (e) {}
        try { ui.showStatusToast(t('mark.done', uiLang())); } catch (e) {}
        return true;
      } catch (e) { return false; }
    },
    learnerEstimateFor: (el) => {
      try {
        const text = el ? (el.innerText || el.textContent || '').trim() : '';
        if (learnerEstimates.size) {
          const id = text ? knowledgeUnitModule.computeKnowledgeUnitId(text) : null;
          if (id && learnerEstimates.get(id)) return learnerEstimates.get(id);
        }
        // No account estimate: on an ordinary page, what this device has seen of the paragraph's ideas.
        if (deviceConcepts && text) return deviceConcepts.estimateFor(computeIdentity(text).paragraphKey);
        return null;
      } catch (e) { return null; }
    },
    logDecision: (entry) => {
      if (entry?.kind === 'shown') {
        lastShownBasis = entry.basis ?? null;
        try { noteDetectorShown(entry.state, entry.basis); } catch (e) {}
        const c = cardsShown.get(lastCardId);
        if (c && !c.logged) { c.logged = true; entry = { ...entry, cardType: c.type }; }
      }
      if (entry?.kind === 'self_report') { try { noteSelfReport(entry.previousState); noteBeforeReport(entry.before); } catch (e) {} }
      // A card that was held back, counted anonymously by a closed class of reason, at most once a minute per class so a
      // reader who stays in one state is not counted on every evaluation.
      if (entry?.kind === 'decision' && entry.action === 'hold') {
        try {
          const cls = holdClassOf(entry.reason);
          const t = Date.now();
          if (cls && t - (holdCounted.get(cls) ?? 0) > 60000) { holdCounted.set(cls, t); poolAdd('card_held_back', cls); }
        } catch (e) {}
      }
      // The card's own 'shown' entry (with its kind) is written when the card is reported; this one adds the detector's side.
      decisionLog.record(entry);
    },
    getCurrentParagraph: () => currentParagraph,
    setCurrentParagraph: (p) => { currentParagraph = p; },
    setPrevParagraphText: (t) => { prevParagraphText = t; },
    setCogState: (label) => { lastCogState = label; },
    // Step 9A (active intervention awareness): orchestrator.js has no
    // reference to `ui` at all (by design — it decides, ui-controller.js
    // renders), so this is the one callback that carries ui-controller.js's
    // own hasVisibleQuestionCard() fact across that boundary, the same
    // "UI controller owns visibility, orchestrator transports the fact,
    // policy consumes the fact" shape this item's own brief asks for. A
    // plain, synchronous getter — no new state is created here, this reads
    // straight through to ui-controller.js's own openPopups.
    isQuestionCardVisible: () => ui.hasVisibleQuestionCard(),
    onParagraphRead: (text, dwellMs, paragraphIndex, { sectionEnd = false } = {}) => {
      sessionRecall.recordRead(text, dwellMs, paragraphIndex);
      // Intelligence-architecture audit, step 7 -- fire-and-forget, same
      // pattern as submitOutcome/reportIntervention elsewhere in this
      // file. orchestrator.js calls onParagraphRead synchronously,
      // unawaited (see its own comment on this call site), so this must
      // not become async from the caller's own point of view either.
      try {
        if (deviceConcepts) Promise.resolve(deviceConcepts.noteRead(computeIdentity(text).paragraphKey, text)).then(() => checkConnections()).catch(() => {});
      } catch (e) {}
      try { if (exposureReporter) { const id = computeIdentity(text).knowledgeUnitId; if (id) exposureReporter.note(id); } } catch (e) {}
      try { transferTracker?.noteParagraphRead(computeIdentity(text).knowledgeUnitId); } catch (e) {}
      // Whichever is asked first takes the shared guard and budget. An instructor focus on application prefers the transfer check.
      if (transferPreferred) checkTransferCandidate(text, paragraphIndex).catch(() => {});
      checkRetentionCandidate(text, paragraphIndex).catch(() => {});
      if (!transferPreferred) checkTransferCandidate(text, paragraphIndex).catch(() => {});
      checkProbe(text, paragraphIndex, sectionEnd, dwellMs).catch(() => {});
      try {
        const unit = computeIdentity(text).knowledgeUnitId;
        leftOpen.passed(unit, { text, words: wordCount(text), dwellMs, index: paragraphIndex, known: learnerEstimates.get(unit)?.action === 'abstain' });
      } catch (e) { /* never blocks reading */ }
      try { noteSmoothReading(text, dwellMs, paragraphIndex); } catch (e) { /* never blocks reading */ }
      checkPrediction(text, dwellMs).catch(() => {});
    },
    // Maybe hard, not sure (or sure, but a card would come too soon): a mark in the margin. `reported` says the paragraph
    // was already counted as difficulty, so opening the mark must not count it twice.
    onUnsure: (el, paragraphIndex, { reported = false } = {}) => { addMark(el, paragraphIndex, reported).catch(() => {}); },
    onRouteChange: () => { try { margin?.clear(); } catch (e) {} },
    onReturnCheck: (blurMs) => { checkReturnCheck(blurMs).catch(() => {}); },
    onStruggle: (text, paragraphIndex, substate, selfReported) => {
      sessionRecall.recordStruggle(text);
      try { const unit = knowledgeUnitModule.computeKnowledgeUnitId(text); if (unit) struggledUnits.add(unit); } catch (e) { /* never blocks */ }
      // Item S6/E4 follow-up — see submitOutcome's own header just above.
      // substate/selfReported: already resolved by orchestrator.js at the
      // moment struggle was decided (13a's 'unclear' default translated to
      // null there, not here — see its own comment). source: 'inline'
      // names this specific chokepoint — the in-page retrieval prompt —
      // distinct from quiz.js's separate, never-transmitted path (13i,
      // untouched by this item).
      // Item DC-2: same text.slice(0, 80).trim() paragraph key every other
      // paragraph-identity check in this codebase already uses (handleAsk's
      // own paragraphKey, intervention-policy.js's paragraphKey()) — so a
      // key produced by selection-explain.js's markParagraphExplained() is
      // directly comparable here with no second convention to keep in sync.
      const explanationPrecededAttempt = explanationPreceded(text.slice(0, 80).trim());
      // Knowledge-unit identity (step 3): computed straight from the same
      // text, not via computeIdentity() — this call site never needed a
      // paragraphKey of its own (wasParagraphExplained above still uses the
      // old text-slice convention, unchanged), only this one new field.
      const knowledgeUnitId = knowledgeUnitModule.computeKnowledgeUnitId(text);
      submitOutcome({ paragraphIndex, struggled: true, substate, selfReported, source: 'inline', explanationPrecededAttempt, knowledgeUnitId });
    },
    onQuizOfferEligible: (result) => showQuizOffer(result),
    onIntervention: async (decision, state, target, paragraphIndex) => {
      if (!s().assistantEnabled) return false;
      // "Show intervention popups" (settings: Interventions, default on) —
      // a view-only switch, same shape as the master switch's own comment
      // above but narrower: the state engine, the intervention policy, and
      // every signal feeding the instructor view and learner memory keep
      // running exactly as before. Only the thing a reader would actually
      // SEE (a nudge, a question card, an explain/repair card) is
      // suppressed here, at the one dispatcher every automatic render path
      // (ask/explain/repair/nudge) already goes through. Ambient signals
      // that never reach this function at all (onStruggle's own
      // submitOutcome, the self-report button, scroll kinematics) are
      // completely unaffected — this is why it's independent of the
      // self-report button's own visibility switch, not the same toggle.
      if (s().showInterventions === false) return false;
      // Item 18: only the final render is suppressed — see snooze.js's own
      // header for why detection/coverage/the quiz gate keep running above.
      if (await snoozeControl.isActive()) return false;
      if (decision.action === 'nudge') {
        showNudge(target);
        if (target) highlightElement(target, 3000);
        // "Lost focus" is the reader's own word (never something Alcoia guessed), so it gets a way back in, not only a mark.
        if (decision.policyAction === 'nudge' && state?.isSelfReported === true && target) {
          await showWayBack(target, paragraphIndex).catch(() => false);
        }
        return true;
      }
      if (decision.action === 'ask') {
        // Learning Intelligence step 24: decision.action stays 'ask' for
        // every policyAction that renders through the question-card shell
        // (Step 23's own design — see intervention-policy.js's POLICY_ACTIONS
        // header), so policyAction is what actually picks the generation
        // path here. 'explain'/'repair' are genuinely different generation
        // behavior (see handleExplainOrRepair's own header); anything else
        // ('retrieve', or an older/unset policyAction for backward
        // compatibility) keeps the existing retrieval-question path.
        if (decision.policyAction === 'explain' || decision.policyAction === 'repair') {
          return await handleExplainOrRepair(decision.policyAction, decision, state, target, paragraphIndex);
        }
        return await handleAsk(decision, state, target, paragraphIndex);
      }
      return false;
    },
  };

  return {
    host,
    setOrchestrator,
    comprehensionMonitor,
    // Same instance as host.sessionTracker — exposed at the top level too
    // since content.js's own content-script-only manual paths (the
    // receipt, the simulate/manual AI-trigger path) need it directly, not
    // just through orchestrator.js's view of `host`.
    sessionTracker,
    // Step 27 — owned here (the timer is created here), so the ability to
    // stop it belongs here too, the same "unreachable otherwise" reasoning
    // orchestrator.js's own stop() already states for its idleTimer. Not
    // called anywhere today — the content script lives as long as the
    // page, same as that one.
    stopRetentionRefresh,
    stopAdaptationSync,
    askBetaQuestion: () => maybeAskBeta(), // BETA-FEEDBACK: the workspace asks at the end of a reading itself
    fetchSummary,
    fetchQuestions,
    fetchGrading,
    // Exposed for callers that need the same token-attaching relay
    // fetchSummary/fetchQuestions use, without going through either of them.
    callBackend,
    questionCard,
    runQuiz,
    runSessionRecall,
    // Item 13a — affordances 1 (content.js's Alt+C) and 2 (a settings/
    // popup-triggered equivalent) both call showSelfReportCard() directly;
    // reportSelfState() is exposed separately in case a caller ever needs
    // to submit one without the standalone card (none does today).
    showSelfReportCard,
    leftOpen,
    // The page has learned something about the reader (the check before reading): what they know is asked about less.
    refreshEstimates: () => refreshLearnerEstimates(),
    askAbout,
    // Bring help to one part the reader chose to go back to: the "?" beside it, ready to open.
    offerHelpAt: (el, unitId, index = null) => {
      const text = String(el?.innerText || el?.textContent || '').trim();
      if (!margin || wordCount(text) < 20) return false;
      return margin.add(computeIdentity(text).paragraphKey, el, { text, paragraphIndex: index, reported: true, identity: computeIdentity(text) }, { again: true, quiet: true });
    },
    reportSelfStateAt,
    setShowSelfReportButton,
    reportSelfState,
    // startSnooze/SNOOZE_OPTIONS used to also be exposed here for the
    // popup's old "Pause" button (a remote snoozeReminders message) —
    // removed along with that button; the card's own snooze control
    // (onSnooze, above) reaches startSnooze directly via closure, with no
    // need to export it.
    snoozeControl,
    sessionRecall,
    // responseSignals lives here since it feeds questionCard, which is
    // host-owned.
    responseSignals,
    diagLog,
    installToken,
    setPdfHandler,
    setPptxHandler,
    getCogState: () => lastCogState,
    getPrevParagraphText: () => prevParagraphText,
  };
}
