/* question-card.js — the retrieval question, in front of the reader
 *
 * The primary intervention. Answering is what produces the only ground truth
 * in the system, so this is the card that matters; the summary popup is the
 * fallback for when a question could not be generated or was answered wrong.
 *
 * Three rules that are not negotiable in here:
 *
 * 1. The reader can always leave. Dismissing is one click, it is never scored
 *    as a wrong answer, and no question is ever asked twice for the same
 *    paragraph. Being tested against your will is the thing that makes
 *    software like this hated.
 * 2. The card names nothing about itself. No badge, no "why this appeared"
 *    line: only the content (question, or explanation) and the controls. The
 *    decision record stays in code and in the diagnostics log; an opt-in
 *    diagnostics view could show it again.
 * 3. Confidence is captured at commit time, alongside the answer — not as a
 *    post-answer "are you sure?" probe. A probe that surfaces more often
 *    after wrong answers leaks the result, and readers learn to read the
 *    interface instead of the passage (the project notes, confidence calibration).
 *    So clicking an option only *selects* it; committing — which grades it
 *    and reveals the result — happens once, in the confidence step below,
 *    with whatever confidence (or none, it is skippable) the reader gave.
 *
 * Item 43 — grading authority now degrades by level (the project notes, signal
 * hierarchy). `recognition` keeps the exact flow above: pick one of four
 * options, graded deterministically and instantly. The other three levels
 * cannot be multiple-choice — free_recall and scenario have answers a model
 * has to judge, and adversarial's whole point is the reader's own argument —
 * so they get a free-text input instead, alongside the SAME confidence
 * control. What happens after commit differs by level:
 *   free_recall / scenario   the answer is sent for grading (fetchGrading,
 *                             host.js) and the verdict — correct, incorrect,
 *                             or unknown — decides what's shown. scenario's
 *                             fetchGrading() call structurally cannot return
 *                             "incorrect" (see that file), so this module
 *                             never has an "assert wrong" branch to reach
 *                             for it in the first place.
 *   adversarial               never sent anywhere. The system acknowledges
 *                             the argument; it does not mark it.
 * Nothing here ever renders raw model output as HTML: the grader returns a
 * verdict enum, not prose, and every string this file puts in the DOM is
 * either fixed copy or passed through esc()/renderHighlightedExplanation()
 * exactly as the recognition path already did.
 */

import { calibratedLine } from './calibration-copy.js';
import { SNOOZE_OPTIONS } from './snooze.js';
import { renderHighlightedExplanation, cuesOf } from './keyword-highlight.js';
import { gradedResultMarkup, spanMarkup, respondedResultMarkup } from './graded-result.js';
import { t, uiLang, isRtl } from '../shared/i18n.js';

const GRADED_LEVELS = ['free_recall', 'scenario'];
const FREE_TEXT_LEVELS = ['free_recall', 'scenario', 'adversarial'];
// Mirrors tests/contract/grading.js's MAX_ANSWER_CHARS — enforced here via
// the textarea's own maxlength (the reader physically cannot type past it)
// AND again in commit() below, so nothing bypasses it via a pasted value.
const MAX_ANSWER_CHARS = 500;


/* The optional "Why am I seeing this?" line. context.why = { key, auto }: key is one of the why.* strings in i18n.js,
 * chosen by shared/why-this.js from the reason the card was shown; auto is true for a card alcoia chose to show on its own
 * (not one the reader asked for), which adds where to turn those off. It is closed by default, never blocks answering, and
 * names no card type or internal state. A card with no usable key shows no line at all. */
function whyBlock(context, L, esc) {
  const key = context?.why?.key;
  if (typeof key !== 'string' || !key.startsWith('why.')) return { html: '', wire: () => {} };
  const reason = L(key);
  if (!reason || reason === key) return { html: '', wire: () => {} };
  const text = context.why.auto ? `${reason} ${L('why.off')}` : reason;
  return {
    html: `<div class="sra-q-why"><button type="button" class="sra-q-why-toggle" aria-expanded="false">${esc(L('why.toggle'))}</button><div class="sra-q-why-text" hidden>${esc(text)}</div></div>`,
    wire: (root) => {
      const btn = root.querySelector('.sra-q-why-toggle');
      const box = root.querySelector('.sra-q-why-text');
      if (!btn || !box) return;
      btn.onclick = () => {
        const open = box.hasAttribute('hidden');
        if (open) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
    },
  };
}

/* One optional tap saying whether the help worked. It only reports to the caller; nothing is required, the card can be
 * closed without it, and a failing callback never affects the card. */
function helpedMarkup(context, L, esc) {
  if (typeof context.onFeedback !== 'function') return '';
  return `<span class="sra-q-helped"><span class="sra-q-helped-label">${esc(L('card.helpQ'))}</span> <button class="sra-btn sra-btn-secondary sra-q-helped-yes">${esc(L('card.yes'))}</button> <button class="sra-btn sra-btn-secondary sra-q-helped-no">${esc(L('card.notReally'))}</button></span>`;
}
function wireHelped(root, context, L, dismiss, settled = () => {}) {
  const box = root.querySelector('.sra-q-helped');
  if (!box) return;
  const answer = (helped) => {
    let next = null;
    try { next = context.onFeedback(helped); } catch (e) { /* feedback is optional */ }
    // The caller may have something better to offer: this card makes room for it.
    if (typeof next === 'function') { dismiss(); next(); return; }
    // Still being written: this card stays, and says so, until the next one is there.
    if (next?.later) {
      box.textContent = L('card.anotherWay');
      Promise.resolve().then(() => next.later(dismiss)).catch(() => false).then((shown) => {
        if (shown === false) box.textContent = L('card.noOtherWay');
        else dismiss();
      });
      return;
    }
    box.textContent = L('card.thanks');
    settled();
  };
  root.querySelector('.sra-q-helped-yes').onclick = () => answer(true);
  root.querySelector('.sra-q-helped-no').onclick = () => answer(false);
}

/* The reader's own example comes before ours. Writing it is optional, it is never sent or kept, and ours is one click away;
 * both then stand together, so they can compare. */
function wireEveryday(root, everyday, L, esc) {
  const box = root.querySelector('.sra-q-everyday');
  const show = box?.querySelector('.sra-q-everyday-show');
  if (!show) return;
  show.onclick = () => {
    const own = box.querySelector('.sra-q-own-example');
    if (String(own.value || '').trim()) own.disabled = true; else { own.remove(); box.querySelector('.sra-q-about').remove(); }
    show.remove();
    box.insertAdjacentHTML('beforeend', `<div class="sra-q-about">${esc(L('card.everyday'))}</div><div class="sra-q-explain" data-ai-generated="true">${esc(everyday)}</div>`);
  };
}

/* "You expected: ... Do you still think so?" Either answer brings the reading's own sentence, for the reader to compare.
 * There is no verdict, and neither the answer nor the words are kept or sent. */
function wireStillThink(root, says, L, esc, dismiss) {
  for (const btn of root.querySelectorAll('.sra-q-still')) {
    btn.onclick = () => {
      if (!says) { dismiss(); return; }
      const note = document.createElement('div');
      note.className = 'sra-q-says';
      note.innerHTML = `${esc(L('res.passageSays'))}<div class="sra-q-span">“${esc(says)}”</div>`;
      root.querySelector('.sra-popup-body').appendChild(note);
      const actions = root.querySelector('.sra-actions');
      actions.innerHTML = `<button class="sra-btn sra-btn-secondary sra-q-skip">${esc(L('card.close'))}</button>`;
      const close = actions.querySelector('.sra-q-skip');
      close.onclick = dismiss;
      close.focus?.({ preventScroll: true });
    };
  }
}

/* "What made you pick that one?": asked only when the reader was SURE and wrong, before the right answer is shown. Three
 * taps, or "Just show me". The tap decides what comes next, so it costs no extra model call and often saves one:
 *   mixed    I mixed up two ideas       -> the explanation that sets the two side by side
 *   before   It is what I already thought -> the explanation that answers that belief
 *   misread  I misread the text         -> the sentence itself; no explanation is requested at all
 * In an assigned reading the reason (one of these three words) goes with the answer, so the class view can say why. */
export const WRONG_REASONS = ['mixed', 'before', 'misread'];
function askWhy(root, question, chosen, confidence, esc, lang, onDone) {
  for (const btn of root.querySelectorAll('.sra-q-option')) {
    btn.disabled = true;
    btn.classList.remove('sra-q-selected');
    if (Number(btn.dataset.index) === chosen) btn.classList.add('sra-q-wrong');
  }
  const body = root.querySelector('.sra-popup-body');
  if (!body) { onDone(null); return; }
  const step = document.createElement('div');
  step.className = 'sra-q-result sra-q-result-wrong sra-q-say';
  step.innerHTML = `<strong>${esc(calibratedLine(false, confidence, lang) || t('res.notQuite', lang))}</strong>
    <div class="sra-q-say-label">${esc(t('say.prompt', lang))}</div>
    <div class="sra-q-say-options">${WRONG_REASONS.map((r) => `<button type="button" class="sra-q-say-btn" data-reason="${r}">${esc(t(`say.${r}`, lang))}</button>`).join('')}</div>
    <button type="button" class="sra-q-say-show">${esc(t('say.show', lang))}</button>`;
  body.appendChild(step);
  const done = (reason) => { step.remove(); onDone(reason); };
  for (const b of step.querySelectorAll('.sra-q-say-btn')) b.onclick = () => done(b.dataset.reason);
  step.querySelector('.sra-q-say-show').onclick = () => done(null);
}

/* A wrong pick, before the answer is shown: "Look again" brings the reading's own sentence and lets the reader choose once
 * more among what is left; "Just show me" goes straight to the answer. The first answer is already recorded as it was, so a
 * right second pick earns nothing. It may also have been a guess between what was left, so the question's own explanation
 * follows it (onRight): the one made with the question, so normally no model call.
 * Not offered when there is no cited sentence, or when the sentence is the answer itself (a gap to fill). */
const canLookAgain = (question) => Boolean(question.span && question.span.trim()) && !/_{3,}/.test(question.q);
function offerSecondTry(root, question, chosen, confidence, esc, lang, onReveal, onRight) {
  const body = root.querySelector('.sra-popup-body');
  if (!body) { onReveal(chosen); return; }
  const options = [...root.querySelectorAll('.sra-q-option')];
  for (const btn of options) {
    btn.disabled = true;
    btn.classList.remove('sra-q-selected');
    if (Number(btn.dataset.index) === chosen) btn.classList.add('sra-q-wrong');
  }
  const step = document.createElement('div');
  step.className = 'sra-q-result sra-q-result-wrong sra-q-retry';
  step.innerHTML = `<strong>${esc(calibratedLine(false, confidence, lang) || t('res.notQuite', lang))}</strong>
    <div class="sra-q-retry-actions"><button type="button" class="sra-btn sra-btn-primary sra-q-again">${esc(t('retry.again', lang))}</button>
    <button type="button" class="sra-q-say-show">${esc(t('say.show', lang))}</button></div>`;
  body.appendChild(step);
  step.querySelector('.sra-q-say-show').onclick = () => { step.remove(); onReveal(chosen); };
  step.querySelector('.sra-q-again').onclick = () => {
    step.className = 'sra-q-says sra-q-retry';
    step.innerHTML = `${esc(t('retry.sentence', lang))}${spanMarkup(question, esc)}`;
    const left = options.filter((b) => Number(b.dataset.index) !== chosen);
    for (const btn of left) {
      btn.disabled = false;
      btn.onclick = () => {
        const pick = Number(btn.dataset.index);
        if (pick !== question.answerIndex) { step.remove(); onReveal(pick); return; }
        for (const b of options) b.disabled = true;
        btn.classList.add('sra-q-correct');
        step.firstChild.textContent = t('res.passageSays', lang); // no longer an instruction to pick
        const note = document.createElement('div');
        note.className = 'sra-q-result sra-q-result-correct';
        note.innerHTML = `<span class="sra-q-check" aria-hidden="true">✓</span><strong>${esc(t('retry.right', lang))}</strong>${question.explanation ? ` ${renderHighlightedExplanation(question.explanation, esc, question.cues || [])}` : ''}`;
        if (question.explanation && !question.byInstructor) {
          note.dataset.aiGenerated = 'true';
          note.insertAdjacentHTML('beforeend', `<div class="sra-q-about">${esc(t('card.byAi', lang))}</div>`);
        }
        body.appendChild(note);
        if (!question.explanation) onRight?.();
      };
    }
    left[0]?.focus?.({ preventScroll: true });
  };
}

/* Wrong answers are not scolded. The reader gets the correct option marked,
 * the sentence it came from, and an offer of a fuller explanation. */
// The id the answer is reported under: the one the server gave the question. The server's column is a uuid and refuses
// anything else, so a made-up label here (this used to be the first words of the cited sentence) loses every answer.
// A question with no id of its own is given one, kept on the object so a second look at it is the same question.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function questionIdOf(question) {
  if (!question) return null;
  if (!UUID.test(String(question.id ?? ''))) {
    const r = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
    question.id = globalThis.crypto?.randomUUID?.() ?? `${r()}${r()}-${r()}-4${r().slice(1)}-a${r().slice(1)}-${r()}${r()}${r()}`;
  }
  return question.id;
}

export function createQuestionCard(deps = {}) {
  // "What made you pick that one?" is for a wrong answer the reader was sure of, at most twice a page, and not again once
  // they have passed it by twice in a row.
  let typedClosed = 0; // typed cards closed in a row without a try
  let saidCount = 0;
  let sayPassed = 0;
  const {
    ui,                 // reservePopup / showPopup / closePopup / flashPopup
    esc,
    responseSignals,
    fetchExplanation,   // async (spanText) => string
    fetchGrading,       // async ({ passage, span, spanRole, question, answer, level }) => { verdict, span } — item 43
    onAnswered,         // (record) => void — hands the signal to the engine
    onDismissed,        // (record) => void
    onKnown,            // (record) => void — "I know this": leaves without a dismissal and without credit
    onUnclear,          // (question, record) => void: the reader says the question itself is unclear. Not an answer, a miss or a dismissal
    onReason,           // (record, reason) => void: why they were sure of a wrong answer (WRONG_REASONS)
    onSnooze,           // (durationMs, label) => void — item 18
    onSelfReport,       // (subtype) => void — item 13a, affordance 3 (active surfacing)
  } = deps;

  /* question: { q, options[3 or 4] (the stored question bank has three), answerIndex, explanation, span, level?, span_role? }
   * context: { evidence[], anchorRect, paragraphKey, knowledgeUnitId, interventionId,
   *            passage?, showSelfReport?, contextLine? } — item 13a:
   *            showSelfReport renders the self-report options alongside this
   *            question, additive to the answer flow, never a replacement for it.
   *            contextLine (optional): one plain sentence naming which part of the reading the card is about; only
   *            for cards about an earlier paragraph (see shared/context-line.js). Rendered as muted text, not a badge.
   *            (badge and evidence are accepted and ignored: cards name nothing about themselves.)
   *            knowledgeUnitId (step 3) and interventionId (step 5) are documented
   *            here for shape completeness — this component does not compute
   *            either itself; it is response-signals.js's present()/answer() (called
   *            from this file, around the card, below) that actually captures them
   *            into the evidence record. interventionId is this specific card
   *            instance's own identity: unlike `fingerprint` below (content-based,
   *            so the same paragraph re-asked later reuses the same fingerprint),
   *            it must be unique to THIS presentation, which is exactly what lets
   *            two concurrently open cards (ui-controller.js's own MAX_POPUPS is 5,
   *            not 1) resolve independently rather than one silently clobbering the
   *            other's pending answer — see response-signals.js's own header.
   * Returns true only if the card actually reached the screen.
   *
   * Malformed model output degrades to silence here, not to a broken card.
   * A response that passed the server's own validation could still arrive
   * truncated or reshaped by a network failure between there and here, and
   * the shape checked below is exactly what the rest of this function reads
   * without a further guard. Any one of those missing used to mean either an
   * uncaught exception or a card reading literally "undefined" to the person
   * looking at it — worse than showing nothing, which is what invariant 9
   * asks for. recognition keeps its original, unchanged shape check; the
   * other three levels need q + span (the citation discipline item 42
   * already enforces server-side) and nothing about options/answerIndex,
   * since they are never shown multiple choice at those levels. */
  function show(question, context = {}) {
    if (!question || typeof question.q !== 'string' || !question.q.trim()) return false;

    const level = FREE_TEXT_LEVELS.includes(question.level) ? question.level : 'recognition';

    if (level === 'recognition') {
      if (!Array.isArray(question.options) || question.options.length < 3 || question.options.length > 4
        || question.options.some((o) => typeof o !== 'string' || !o.trim())
        || !Number.isInteger(question.answerIndex)
        || question.answerIndex < 0 || question.answerIndex >= question.options.length
      ) return false;
    } else if (typeof question.span !== 'string' || !question.span.trim()) {
      return false;
    }

    // The fixed words on the card follow the language of the page.
    const lang = uiLang();
    const L = (key, vars) => t(key, lang, vars);
    const fingerprint = 'q-' + (question.span || question.q).slice(0, 80).trim();
    // Step 9A: tags this popup as a genuine question card — the ONE thing
    // ui-controller.js's hasVisibleQuestionCard() looks for, so the policy
    // can tell "a retrieval question is on screen" apart from every other
    // popup kind (self-report, quiz-offer, plain explain) this same
    // reservePopup() machinery also serves. This is the single call site
    // every intervention type ('ask', 'session_recall', 'retention') already
    // shares — see this file's own header — so tagging it here covers all
    // three without a second call site to keep in sync.
    const root = ui.reservePopup(fingerprint, 'question');
    if (!root) return false;

    // Step 5: this card's own identity for the whole rest of its lifetime —
    // captured once, here, and threaded through every terminal call below
    // (commit/dismiss), so answering or dismissing THIS card can never
    // resolve a different, concurrently-open one's pending state. null for
    // a caller that predates interventionId (session-recall.js's own tests,
    // any hand-built context) — response-signals.js falls back to its
    // original single-slot behaviour in that case, unchanged.
    const interventionId = typeof context.interventionId === 'string' && context.interventionId ? context.interventionId : null;

    // Reported under the question's own id (questionIdOf), never the popup's fingerprint.
    responseSignals.present(question, { ...context, questionId: questionIdOf(question) });

    // Kept on the card so a pinned question nobody has answered yet can be shown again at the next read of this document
    // (ui-controller.js, pinned-cards.js). Cleared when the question is answered.
    root._restore = { type: 'question', question, context: {
      evidence: context.evidence, paragraphKey: context.paragraphKey, knowledgeUnitId: context.knowledgeUnitId,
      paragraphIndex: context.paragraphIndex, interventionId: context.interventionId, passage: context.passage, contextLine: context.contextLine,
    } };

    if (isRtl(lang)) root.setAttribute?.('dir', 'rtl');
    root.setAttribute?.('role', 'group');
    root.setAttribute?.('aria-label', 'Question');
    const contextLine = typeof context.contextLine === 'string' && context.contextLine.trim()
      ? `<div class="sra-q-context">${esc(context.contextLine.trim().slice(0, 200))}</div>`
      : '';

    const bodyInner = level === 'recognition'
      ? `<div class="sra-q-options">
          ${question.options.map((opt, i) =>
            `<button class="sra-q-option" data-index="${i}">${esc(opt)}</button>`).join('')}
        </div>`
      : `<div class="sra-q-freetext">
          <textarea class="sra-q-answer-input" maxlength="${MAX_ANSWER_CHARS}" rows="3" placeholder="${esc(L('card.typeAnswer'))}"></textarea>
          <div class="sra-q-answer-count"><span class="sra-q-answer-count-num">0</span>/${MAX_ANSWER_CHARS}</div>
        </div>`;

    // "Suppose Sam answers ...": a wrong answer from someone made up, to catch and put right in the reader's own words. Always
    // worded as a supposition, so nobody takes it for the reading's claim or Alcoia's.
    const samSays = level === 'free_recall' && typeof question.samSays === 'string' ? question.samSays.trim() : '';

    // A typed question has to be tried: recalling is what makes an idea stay, and with choices in view nobody types. The way
    // down is "I don't know", which brings the same question with its choices; the answer then counts as a pick, not a miss.
    // A reader who closed the last two typed cards untried gets the button for the choices straight away.
    const canShowChoices = (level === 'free_recall' || level === 'scenario') && Array.isArray(question.options)
      && question.options.length >= 3 && question.options.length <= 4 && question.options.every((o) => typeof o === 'string' && o.trim())
      && Number.isInteger(question.answerIndex) && question.answerIndex >= 0 && question.answerIndex < question.options.length;

    // Item 13a, affordance 3 (active surfacing): additive, alongside the
    // question — never instead of it (see host.js's own handleAsk comment
    // for why). Independent of answering: picking one does not commit,
    // dismiss, or otherwise affect the question above it — they are two
    // separate signals about two separate things.
    const selfReport = context.showSelfReport && onSelfReport
      ? `<div class="sra-self-report-inline">
          <button type="button" class="sra-self-report-prompt" aria-expanded="false">${esc(L('sr.prompt'))}</button>
          <div class="sra-self-report-options" hidden>
            <button type="button" class="sra-self-report-btn" data-self-report="overload">${esc(L('sr.overload'))}</button>
            <button type="button" class="sra-self-report-btn" data-self-report="confusion">${esc(L('sr.confusion'))}</button>
            <button type="button" class="sra-self-report-btn" data-self-report="disengaged">${esc(L('sr.disengaged'))}</button>
          </div>
        </div>`
      : '';

    // The smooth-reading carousel (host.js runProbeCarousel): { index, total, onNext, onStop }. No confidence step, no model
    // explanation (the stored one is shown with the answer), a Next/Done button, and closing early stops the carousel.
    const carousel = context.carousel && typeof context.carousel.onNext === 'function' ? context.carousel : null;
    const why = whyBlock(context, L, esc);
    root.innerHTML = `
      <div class="sra-controls">
        <button class="sra-ctrl-btn sra-close-btn" title="${esc(L('card.dismiss'))}">✕</button>
      </div>
      <div class="sra-popup-body">
        ${contextLine}
        ${carousel && carousel.total > 1 ? `<div class="sra-q-context">${esc(L('card.ofTotal', { n: carousel.index + 1, total: carousel.total }))}</div>` : ''}
        <div class="sra-q-text">${esc(question.q)}</div>
        ${samSays ? `<div class="sra-q-said"><div class="sra-q-about">${esc(L('sam.says'))}</div>“${esc(samSays)}”</div><div class="sra-q-tell">${esc(L('sam.tell'))}</div>` : ''}
        ${bodyInner}
        ${canShowChoices && typedClosed >= 2 ? `<button type="button" class="sra-q-choices">${esc(L('card.showChoices'))}</button>` : ''}
        ${selfReport}
        ${why.html}
        ${onUnclear ? `<button type="button" class="sra-q-unclear">${esc(L('card.unclear'))}</button>` : ''}
      </div>
      <div class="sra-popup-divider"></div>
      <div class="sra-actions">
        ${level !== 'adversarial' && responseSignals.dontKnow ? `<button type="button" class="sra-btn sra-btn-secondary sra-q-dontknow">${esc(L('card.dontKnow'))}</button>` : ''}
        ${onKnown ? `<button type="button" class="sra-btn sra-btn-secondary sra-q-known">${esc(L('card.known'))}</button>` : ''}
        <button class="sra-btn sra-btn-secondary sra-q-skip">${esc(L('card.skip'))}</button>
        ${onSnooze ? `<button type="button" class="sra-q-snooze-toggle">${esc(L('card.snooze'))}</button>` : ''}
      </div>`;

    if (selfReport) {
      // The three "how it feels" choices stay folded behind their prompt, so the card leads with the question.
      const prompt = root.querySelector('.sra-self-report-prompt');
      const opts = root.querySelector('.sra-self-report-options');
      prompt.onclick = () => { opts.hidden = !opts.hidden; prompt.setAttribute('aria-expanded', String(!opts.hidden)); };
      for (const btn of root.querySelectorAll('[data-self-report]')) {
        btn.onclick = () => {
          onSelfReport(btn.dataset.selfReport);
          for (const b of root.querySelectorAll('[data-self-report]')) b.disabled = true;
          btn.textContent = L('sr.thanks');
        };
      }
    }

    let committed = false;
    let selected = null; // tentative pick — recognition only, not yet graded

    const dismiss = () => {
      if (!committed) {
        if (canShowChoices) typedClosed += 1;
        const record = responseSignals.dismiss(interventionId);
        if (record && onDismissed) onDismissed(record);
      }
      ui.closePopup(root, fingerprint);
      if (carousel) { try { carousel.onStop?.(); } catch { /* never blocks closing */ } }
    };

    root.querySelector('.sra-close-btn').onclick = dismiss;
    root.querySelector('.sra-q-skip').onclick = dismiss;
    // "I know this": leaves the card without counting as a dismissal (no back-off) and without any evidence credit.
    const knownBtn = root.querySelector('.sra-q-known');
    if (knownBtn) {
      knownBtn.onclick = () => {
        if (!committed) {
          const record = responseSignals.dismiss(interventionId);
          try { onKnown(record); } catch (e) { /* optional */ }
        }
        ui.closePopup(root, fingerprint);
      };
    }

    const toChoices = () => {
      if (committed) return;
      const box = root.getBoundingClientRect?.();
      ui.closePopup(root, fingerprint);
      show({ ...question, level: 'recognition' }, { ...context, anchorRect: context.anchorRect || box || null });
    };
    const choicesBtn = root.querySelector('.sra-q-choices');
    if (choicesBtn) choicesBtn.onclick = toChoices;

    const body = root.querySelector('.sra-popup-body');

    // "This question is unclear": the question is at fault, so nothing is held against the reader. In a run of quick
    // checks the next one comes.
    const unclearBtn = root.querySelector('.sra-q-unclear');
    if (unclearBtn) {
      unclearBtn.onclick = () => {
        if (committed) return;
        committed = true;
        root._restore = null; ui.touchPinned?.(root);
        const record = responseSignals.dismiss(interventionId);
        try { onUnclear(question, record); } catch (e) { /* optional */ }
        for (const el of root.querySelectorAll('.sra-q-options, .sra-q-freetext, .sra-q-confidence, .sra-self-report-inline, .sra-q-why, .sra-q-submit-text, .sra-q-snooze-toggle')) el.remove();
        unclearBtn.remove();
        const note = document.createElement('div');
        note.className = 'sra-q-result sra-q-result-dontknow';
        note.innerHTML = `<strong>${esc(L('res.unclear'))}</strong>`;
        body.appendChild(note);
        finish();
      };
    }

    /* The moment a reader most wants to pause reminders is the moment one
     * has just appeared (the project notes, snooze) — but it stays offered after
     * answering too, for "stop bothering me for a while" once this one is
     * done. Choosing a duration routes through the same dismiss() path
     * "Skip this" uses: before an answer that records the dismissal (item
     * 10's backoff); after one, dismiss() is a no-op beyond closing the
     * card, since answering already counted as engagement, not evasion. */
    why.wire(root);
    const snoozeToggle = root.querySelector('.sra-q-snooze-toggle');
    if (snoozeToggle) {
      snoozeToggle.onclick = () => {
        if (root.querySelector('.sra-q-snooze-options')) return;
        const panel = document.createElement('div');
        panel.className = 'sra-q-snooze-options';
        panel.innerHTML = `
          <span class="sra-q-snooze-label">${esc(L('card.pauseFor'))}</span>
          ${SNOOZE_OPTIONS.map((o) => `<button type="button" data-snooze="${o.id}">${esc(L('snooze.' + o.id))}</button>`).join('')}`;
        // Appended to the body, not .sra-actions — that row is a non-wrapping
        // flex row and this needs its own line underneath it.
        body.appendChild(panel);
        for (const opt of SNOOZE_OPTIONS) {
          panel.querySelector(`[data-snooze="${opt.id}"]`).onclick = () => {
            onSnooze(opt.durationMs(Date.now()), opt.label);
            dismiss();
          };
        }
      };
    }

    /* Shared by every level — only what happens on commit (below) differs.
     * Called once, from the confidence step, with whatever confidence —
     * 'low', 'high', or null (skipped) — the reader gave alongside it. */
    function showConfidenceStep(onCommit) {
      if (committed || root.querySelector('.sra-q-confidence')) return;
      root.querySelector('.sra-q-choices')?.remove();
      const step = document.createElement('div');
      step.className = 'sra-q-confidence';
      step.innerHTML = `
        <div class="sra-q-confidence-label">${esc(L('card.howSure'))}</div>
        <div class="sra-q-confidence-options">
          <button type="button" class="sra-q-conf-btn" data-conf="guess">${esc(L('card.guessing'))}</button>
          <button type="button" class="sra-q-conf-btn" data-conf="low">${esc(L('card.notSure'))}</button>
          <button type="button" class="sra-q-conf-btn" data-conf="high">${esc(L('card.prettySure'))}</button>
          <button type="button" class="sra-q-conf-skip">${esc(L('card.ratherNot'))}</button>
        </div>`;
      body.appendChild(step);
      step.querySelector('[data-conf="guess"]').onclick = () => onCommit('guess');
      step.querySelector('[data-conf="low"]').onclick = () => onCommit('low');
      step.querySelector('[data-conf="high"]').onclick = () => onCommit('high');
      step.querySelector('.sra-q-conf-skip').onclick = () => onCommit(null);
    }

    function finish() {
      ui.markAnswered?.(root);
      root.querySelector('.sra-q-unclear')?.remove();
      root.querySelector('.sra-q-choices')?.remove();
      root.querySelector('.sra-q-dontknow')?.remove(); // answered: "I don't know" no longer applies
      const skip = root.querySelector('.sra-q-skip');
      if (skip) {
        if (carousel) {
          const last = carousel.index + 1 >= carousel.total;
          skip.textContent = L(last ? 'card.done' : 'card.next');
          skip.onclick = () => { ui.closePopup(root, fingerprint); try { carousel.onNext(); } catch { /* never blocks closing */ } };
        } else { skip.textContent = L('card.close'); skip.onclick = () => ui.closePopup(root, fingerprint); }
      }
    }

    /* "I don't know": a gap, not a refusal (dismiss) and not a wrong answer. The card shows what the reading says
     * (the correct option and its sentence for multiple choice, the cited sentence otherwise) and offers the fuller
     * explanation, because the reader just said they do not hold it. */
    const dontKnowBtn = root.querySelector('.sra-q-dontknow');
    if (dontKnowBtn) {
      dontKnowBtn.onclick = () => {
        if (committed) return;
        if (canShowChoices) { typedClosed = 0; toChoices(); return; }
        committed = true;

        root._restore = null; ui.touchPinned?.(root);
        root.querySelector('.sra-q-confidence')?.remove();
        root.querySelector('.sra-q-submit-text')?.remove();
        dontKnowBtn.remove();
        const record = responseSignals.dontKnow(interventionId);
        if (record && onAnswered) onAnswered(record);
        for (const btn of root.querySelectorAll('.sra-q-option')) {
          btn.disabled = true;
          btn.classList.remove('sra-q-selected');
          if (Number(btn.dataset.index) === question.answerIndex) btn.classList.add('sra-q-correct');
        }
        const ta = root.querySelector('.sra-q-answer-input');
        if (ta) ta.disabled = true;
        const note = document.createElement('div');
        note.className = 'sra-q-result sra-q-result-dontknow';
        note.innerHTML = `<strong>${esc(L('res.dontKnow'))}</strong>${spanMarkup(question, esc)}`;
        body.appendChild(note);
        if (fetchExplanation) offerExplanation(root, requestExplanation(question, fetchExplanation), esc, lang);
        finish();
      };
    }

    if (level === 'recognition') {
      /* Grades and reveals. Deterministic, unchanged from before item 43. */
      const commit = (confidence) => {
        if (committed || selected === null) return;
        committed = true;

        root._restore = null; ui.touchPinned?.(root);
        root.querySelector('.sra-q-confidence')?.remove();

        const record = responseSignals.answer(selected, question, confidence, interventionId);
        if (record && onAnswered) onAnswered(record);

        if (record && !record.correct && !carousel) {
          const reveal = (reason, picked = selected) => {
            revealAnswer(root, question, picked, confidence, esc, lang);
            // They misread it: the sentence is the explanation, and no model is asked for another one.
            if (reason === 'misread' || !fetchExplanation) return;
            offerExplanation(root, requestExplanation(question, fetchExplanation, record.misconception, reason), esc, lang);
          };
          if (confidence === 'high' && saidCount < 2 && sayPassed < 2) {
            saidCount += 1;
            askWhy(root, question, selected, confidence, esc, lang, (reason) => {
              sayPassed = reason ? 0 : sayPassed + 1;
              if (reason && onReason) { try { onReason(record, reason); } catch (e) { /* never affects the card */ } }
              reveal(reason);
            });
          } else if (canLookAgain(question)) offerSecondTry(root, question, selected, confidence, esc, lang, (picked) => reveal(null, picked),
            () => { if (fetchExplanation) offerExplanation(root, requestExplanation(question, fetchExplanation, record.misconception), esc, lang); });
          else reveal(null);
        } else revealAnswer(root, question, selected, confidence, esc, lang);

        finish();
      };

      for (const btn of root.querySelectorAll('.sra-q-option')) {
        btn.onclick = () => {
          if (committed) return;
          const i = Number(btn.dataset.index);
          // Changing your mind before committing is hesitation, not an answer.
          if (selected !== null && selected !== i) responseSignals.revise(interventionId);
          selected = i;
          for (const b of root.querySelectorAll('.sra-q-option')) {
            b.classList.toggle('sra-q-selected', Number(b.dataset.index) === i);
          }
          if (carousel) { commit(null); return; }
          showConfidenceStep(commit);
        };
      }
    } else {
      /* free_recall / scenario / adversarial — free text. */
      const textarea = root.querySelector('.sra-q-answer-input');
      const countEl = root.querySelector('.sra-q-answer-count-num');
      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'sra-btn sra-btn-primary sra-q-submit-text';
      submitBtn.textContent = L('card.submit');
      submitBtn.disabled = true;
      root.querySelector('.sra-actions').prepend(submitBtn);

      textarea.addEventListener('input', () => {
        const len = textarea.value.length;
        if (countEl) countEl.textContent = String(len);
        submitBtn.disabled = len === 0;
      });

      const commit = async (confidence) => {
        if (committed) return;
        const answerText = textarea.value.trim().slice(0, MAX_ANSWER_CHARS);
        if (!answerText) return;
        committed = true;
        typedClosed = 0;

        root._restore = null; ui.touchPinned?.(root);
        root.querySelector('.sra-q-confidence')?.remove();
        submitBtn.remove();

        if (level === 'adversarial') {
          // Never graded, never sent anywhere — the system acknowledges the
          // argument; it does not mark it. `confidence` IS forwarded
          // though (bug fix) — the reader genuinely picked one via the
          // same showConfidenceStep() every other level uses; only
          // correct/gradingMethod stay fixed at null/'none' by design.
          const record = responseSignals.respond(answerText, confidence, interventionId);
          if (record && onAnswered) onAnswered(record);
          revealResponded(root, lang);
          finish();
          return;
        }

        const working = document.createElement('div');
        working.className = 'sra-q-explain';
        working.textContent = L('card.checking');
        body.appendChild(working);

        // Every failure here — no fetchGrading wired up, a thrown error, a
        // response that failed shape validation inside fetchGrading itself
        // — degrades to the same 'unknown' verdict (invariant 9), never a
        // thrown error reaching the reader as a broken card.
        let graded = { verdict: 'unknown', span: null };
        try {
          if (fetchGrading) {
            graded = await fetchGrading({
              passage: context.passage || '',
              span: question.span,
              spanRole: level === 'scenario' ? 'principle' : 'answer',
              question: question.q,
              answer: answerText,
              level,
              ...(samSays ? { claim: samSays } : {}),
            }) || graded;
          }
        } catch (e) { /* graded stays 'unknown' */ }
        working.remove();

        // Third, independent guard against ever showing the READER a false
        // "wrong" at scenario — host.js's fetchGrading() and
        // tests/contract/grading.js's validateGradingResponse() both already
        // refuse to produce this, but THIS is the one place that decides
        // what actually reaches the screen, so it does not rely solely on
        // either of those having held. The cost of getting this specific
        // check wrong is a reader who reasoned well being told they were
        // wrong — unrecoverable, per this item's own reasoning — so it is
        // checked here too, not assumed from upstream.
        const verdict = level === 'scenario' && graded.verdict === 'incorrect' && graded.basis !== 'contradiction' ? 'unknown' : graded.verdict;

        const gradeReason = verdict === 'unknown' ? (graded.reason === 'undecided' ? 'undecided' : 'unavailable') : null;
        const record = responseSignals.answerGraded(answerText, verdict, confidence, interventionId, gradeReason);
        if (record && onAnswered) onAnswered(record);

        revealGraded(root, question, verdict, level, esc, lang, gradeReason);

        // Only free_recall can ever reach here with subtype 'incorrect' —
        // fetchGrading() structurally cannot return "incorrect" for
        // scenario (see host.js and tests/contract/grading.js), and the
        // guard just above catches it a third time even if that ever slips,
        // so this condition is never true there in the first place, not merely
        // guarded against being acted on.
        if (record && record.subtype === 'incorrect') {
          if (fetchExplanation) offerExplanation(root, requestExplanation(question, fetchExplanation), esc, lang);
        }

        finish();
      };

      submitBtn.onclick = () => {
        if (committed || !textarea.value.trim()) return;
        // Locks the answer at the moment of submitting, before the
        // confidence step — the same moment revision stops being possible
        // in the multiple-choice flow (selecting a different option is
        // fine right up until the confidence step appears).
        textarea.disabled = true;
        submitBtn.disabled = true;
        if (carousel) { commit(null); return; } // a quick check asks nothing more
        showConfidenceStep(commit);
      };
    }

    ui.showPopup(root, context.anchorRect || null);
    return true;
  }

  /* Learning Intelligence step 24 — explain / repair. A deliberately
   * DIFFERENT shape of card than show() above: nothing to answer, nothing
   * graded, so it never touches responseSignals.present/answer/dismiss and
   * never calls onAnswered/onDismissed. Dismissing an explanation is not
   * "declining to be tested" — the same reasoning intervention-policy.js's
   * own dismissal-backoff comment already gives for why a nudge spends no
   * backoff either ("a nudge is not a test"), extended here to this second
   * non-test affordance. Reporting that the intervention was SHOWN (step 12
   * — reportIntervention, same `type: 'ask'`) is host.js's job, same as
   * handleAsk: this function only renders and returns whether it reached
   * the screen, exactly like show() does.
   *
   * Same generation-then-render ordering as show()/handleAsk, deliberately
   * NOT a fetch-then-fill-in-place pattern: `text` here is the ALREADY-
   * GENERATED explanation/repair prose — host.js awaits the right server
   * call (fetchSummary with mode 'explain_more' or 'repair') before ever
   * calling this function, exactly as it awaits fetchQuestions() before
   * calling show(). This keeps all network/generation timing, and the
   * automaticInterventionGuard that bounds it, entirely in host.js — this
   * module stays a pure renderer, same division of labour show() already
   * has with handleAsk.
   *
   * kind: 'explain' | 'repair' — decided by the caller (host.js, from
   * decision.policyAction) and used ONLY to pick the fixed, non-AI-sounding
   * copy the reader sees; the actual generation difference (which server
   * mode produced `text`) already happened before this call. Never the same
   * call for both — see this item's own "do not collapse explain and
   * repair" requirement.
   *
   * context: { evidence[], anchorRect, paragraphKey, knowledgeUnitId,
   *            interventionId } — same shape as show()'s own context,
   * minus anything answer-specific.
   *
   * Returns true only if the card actually reached the screen — same
   * contract as show(). */
  // context.isPrompt: the text is a question to think about ("Before you read on"), so no key words are marked in it.
  // context.write: { onDone(text) } adds an optional box to write in; the words go to the caller only, never to a server.
  // context.ownWords: the card holds the reader's own words, not a model's, so it carries no AI label.
  function showExplanation(kind, text, context = {}) {
    if (!text || typeof text !== 'string' || !text.trim()) return false;

    const isRepair = kind === 'repair';
    // An everyday example (server layout 'connection') comes after a fixed English marker; it is shown apart, under its
    // own label, so the reader can tell the reading's claim from the bridge to it.
    const EVERYDAY = '\n\nAn everyday example, not from your reading:';
    const { cues } = cuesOf(text); // looked up before the example is cut off
    const cut = text.indexOf(EVERYDAY);
    const everyday = cut >= 0 ? text.slice(cut + EVERYDAY.length).trim() : '';
    if (cut >= 0) text = text.slice(0, cut).trim();
    const lang = uiLang();
    const L = (key, vars) => t(key, lang, vars);
    const fingerprint = (isRepair ? 'r-' : 'x-') + text.slice(0, 80).trim();
    // Tagged a kind other than 'question' deliberately — ui-controller.js's
    // hasVisibleQuestionCard() exists specifically to mean "a retrieval
    // question the reader must answer is on screen" (see show()'s own
    // comment on this same call); an explain/repair card is neither, so it
    // must not count toward that gate.
    const root = ui.reservePopup(fingerprint, isRepair ? 'repair' : 'explain');
    if (!root) return false;

    if (isRtl(lang)) root.setAttribute?.('dir', 'rtl');
    root.setAttribute?.('role', 'group');
    root.setAttribute?.('aria-label', 'Explanation');

    const why = whyBlock(context, L, esc);
    root.innerHTML = `
      <div class="sra-controls">
        <button class="sra-ctrl-btn sra-close-btn" title="${esc(L('card.dismiss'))}">✕</button>
      </div>
      <div class="sra-popup-body">
        ${context.startsFrom?.idea ? `<div class="sra-q-about">${esc(L(context.startsFrom.key, { idea: context.startsFrom.idea }))}</div>` : ''}
        ${context.focusSentence ? `<div class="sra-q-about">${esc(L('card.aboutSentence'))}</div>` : ''}
        <div class="sra-q-explain sra-explain-text"${context.ownWords ? '' : ' data-ai-generated="true"'}>${context.isPrompt ? esc(text) : renderHighlightedExplanation(text, esc, cues)}</div>
        ${everyday ? `<div class="sra-q-everyday"><div class="sra-q-about">${esc(L('card.ownExample'))}</div><textarea class="sra-q-answer-input sra-q-own-example" rows="2" maxlength="${MAX_ANSWER_CHARS}" aria-label="${esc(L('card.ownExample'))}"></textarea><button type="button" class="sra-q-say-show sra-q-everyday-show">${esc(L('card.showExample'))}</button></div>` : ''}
        ${context.ownWords ? '' : `<div class="sra-q-about">${esc(L('card.byAi'))}</div>`}
        ${context.write ? `<div class="sra-q-freetext"><textarea class="sra-q-answer-input" maxlength="${MAX_ANSWER_CHARS}" rows="3" aria-label="${esc(L('card.typeAnswer'))}" placeholder="${esc(L('card.typeAnswer'))}"></textarea></div>` : ''}
        ${why.html}
      </div>
      <div class="sra-popup-divider"></div>
      <div class="sra-actions">
        ${helpedMarkup(context, L, esc)}
        ${context.stillThink
    ? `<button class="sra-btn sra-btn-secondary sra-q-still">${esc(L('card.yes'))}</button><button class="sra-btn sra-btn-secondary sra-q-still">${esc(L('pred.changed'))}</button>`
    : `<button class="sra-btn sra-btn-secondary sra-q-skip">${esc(L(context.write ? 'pred.readOn' : 'card.close'))}</button>`}
      </div>`;

    why.wire(root);
    const dismiss = () => {
      const written = context.write ? root.querySelector('.sra-q-answer-input')?.value.trim() : '';
      if (written) { try { context.write.onDone(written.slice(0, MAX_ANSWER_CHARS)); } catch (e) { /* the card still closes */ } }
      ui.closePopup(root, fingerprint);
    };
    root._onClosed = context.onClosed || null; // however it is closed: the button, the x or Escape (ui-controller closePopup)
    root.querySelector('.sra-close-btn').onclick = dismiss;
    if (everyday) wireEveryday(root, everyday, L, esc);
    if (context.stillThink) wireStillThink(root, context.stillThink.says, L, esc, dismiss);
    else root.querySelector('.sra-q-skip').onclick = dismiss;
    wireHelped(root, context, L, dismiss, () => ui.markAnswered?.(root));

    ui.showPopup(root, context.anchorRect || null);
    return true;
  }

  /* An explanation written by a person, which the instructor added to this reading (shared/sources.js): the last step of the
   * help ladder. The source is always named, its words are shown as they are, and a page opens in a new tab that is told
   * nothing about where the reader came from. Like showExplanation, nothing is answered or graded here.
   * context: { anchorRect, why, onOpen, onFeedback(helped) }. */
  function showSource(source, context = {}) {
    if (!source || (!source.body && !source.url)) return false;
    const lang = uiLang();
    const L = (key, vars) => t(key, lang, vars);
    const fingerprint = `s-${source.id}`;
    const root = ui.reservePopup(fingerprint, 'source');
    if (!root) return false;
    if (isRtl(lang)) root.setAttribute?.('dir', 'rtl');
    root.setAttribute?.('role', 'group');
    root.setAttribute?.('aria-label', L('src.label'));
    const own = source.type === 'own_words';
    let date = source.checkedOn;
    try { if (date) date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`)); } catch (e) { /* the plain date */ }
    const credit = [own || source.url ? null : source.sourceName, source.license].filter(Boolean).join(', '); // a link already names it
    const why = whyBlock(context, L, esc);
    root.innerHTML = `
      <div class="sra-controls">
        <button class="sra-ctrl-btn sra-close-btn" title="${esc(L('card.dismiss'))}">✕</button>
      </div>
      <div class="sra-popup-body">
        <div class="sra-q-about">${esc(L(own ? 'src.instructor' : 'src.label'))}</div>
        ${source.title ? `<div class="sra-q-text">${source.icon ? `<img class="sra-source-icon" src="${esc(source.icon)}" alt="" width="18" height="18">` : ''}${esc(source.title)}</div>` : ''}
        ${source.body ? `<div class="sra-source-body">${esc(source.body)}</div>` : ''}
        ${source.url ? `<a class="sra-source-link" href="${esc(source.url)}" target="_blank" rel="noopener noreferrer">${esc(L('src.open', { name: source.sourceName || new URL(source.url).hostname }))}</a>` : ''}
        ${credit ? `<div class="sra-q-about">${esc(credit)}</div>` : ''}
        ${!own && date ? `<div class="sra-q-about">${esc(L('src.chosen', { date }))}</div>` : ''}
        ${why.html}
      </div>
      <div class="sra-popup-divider"></div>
      <div class="sra-actions">
        ${helpedMarkup(context, L, esc)}
        <button class="sra-btn sra-btn-secondary sra-q-skip">${esc(L('card.close'))}</button>
      </div>`;
    why.wire(root);
    const dismiss = () => ui.closePopup(root, fingerprint);
    root.querySelector('.sra-close-btn').onclick = dismiss;
    root.querySelector('.sra-q-skip').onclick = dismiss;
    const icon = root.querySelector('.sra-source-icon');
    if (icon) icon.onerror = () => icon.remove(); // a page's own rules may forbid it
    const link = root.querySelector('.sra-source-link');
    if (link) link.addEventListener('click', () => { try { context.onOpen?.(); } catch (e) { /* a count, never needed */ } });
    wireHelped(root, context, L, dismiss, () => ui.markAnswered?.(root));
    ui.showPopup(root, context.anchorRect || null);
    return true;
  }

  return { show, showExplanation, showSource, GRADED_LEVELS };
}

/* Mark the options and show the sentence the answer came from. The span is
 * the reason the server insists on a verbatim citation — without it this
 * would just be an assertion.
 *
 * A correct answer ends the interaction: confirmation only, never
 * `question.explanation`, never the quoted span, whether or not confidence
 * was given. Explaining something the reader just demonstrated they know
 * adds load at the exact moment of consolidation and trains them to expect
 * the system to do the closing work (the project notes, product intent). The
 * explanation path is the failure path — reached only below, on a wrong
 * answer — and is never the default, regardless of confidence either.
 *
 * The explanation text (not the question, not the options, not the quoted
 * span — that is the passage itself) has its memory cues marked, never on
 * the correct-answer branch. See keyword-highlight.js. */
function revealAnswer(root, question, chosen, confidence, esc, lang = 'en') {
  for (const btn of root.querySelectorAll('.sra-q-option')) {
    const i = Number(btn.dataset.index);
    btn.disabled = true;
    btn.classList.remove('sra-q-selected');
    if (i === question.answerIndex) btn.classList.add('sra-q-correct');
    else if (i === chosen) btn.classList.add('sra-q-wrong');
  }

  const body = root.querySelector('.sra-popup-body');
  if (!body) return;

  const correct = chosen === question.answerIndex;
  // A reader who committed without rating confidence gets the bare path —
  // confidence rating is skippable and must not gate grading on anything.
  const calibrated = calibratedLine(correct, confidence, lang);

  const note = document.createElement('div');
  note.className = correct ? 'sra-q-result sra-q-result-correct' : 'sra-q-result sra-q-result-wrong';
  note.innerHTML = correct
    ? `<span class="sra-q-check" aria-hidden="true">✓</span><strong>${esc(calibrated || t('res.thatsRight', lang))}</strong>${question.explanation && (confidence === 'low' || confidence === 'guess') ? ` ${renderHighlightedExplanation(question.explanation, esc, question.cues || [])}` : ''}`
    : `<strong>${esc(calibrated || t('res.notQuite', lang))}</strong><div class="sra-q-rightis"><span class="sra-q-check" aria-hidden="true">✓</span>${esc(question.options?.[question.answerIndex] ?? '')}</div>${question.explanation ? ` ${renderHighlightedExplanation(question.explanation, esc, question.cues || [])}` : ''}
       ${spanMarkup(question, esc)}`;
  body.appendChild(note);
}

/* Item 43: reveals a MODEL-GRADED verdict — free_recall or scenario.
 * Three fixed, hardcoded copy branches keyed on the verdict enum; nothing
 * the model wrote is ever inserted here as markup. The span shown (on an
 * incorrect verdict, or on a scenario "unknown") is `question.span` — the
 * ORIGINAL, server-validated span this card was already given when the
 * question was generated (item 42), already run through esc() exactly like
 * the recognition path — never the grader's own echoed copy of it, which
 * this function does not even look at.
 *
 * scenario can only ever arrive here as 'correct' or 'unknown' — never
 * 'incorrect' (see commit()'s own comment) — so its "unknown" copy
 * deliberately reads as neutral, not as a near-miss: confirm or say
 * nothing, never a false correction (the project notes, item 43's whole reason to
 * exist). free_recall's "unknown" copy is worded the same way, for the same
 * reason — an inconclusive grade is not evidence of a wrong answer either. */
function revealGraded(root, question, verdict, level, esc, lang = 'en', reason = null) {
  const body = root.querySelector('.sra-popup-body');
  if (!body) return;
  const { className, innerHTML } = gradedResultMarkup({ verdict, level, question, esc, lang, reason });
  const note = document.createElement('div');
  note.className = className;
  note.innerHTML = innerHTML;
  body.appendChild(note);
}

/* Item 43: adversarial's whole reveal — see graded-result.js's
 * respondedResultMarkup(), shared with quiz.js. */
function revealResponded(root, lang = 'en') {
  const body = root.querySelector('.sra-popup-body');
  if (!body) return;
  const { className, innerHTML } = respondedResultMarkup(lang);
  const note = document.createElement('div');
  note.className = className;
  note.innerHTML = innerHTML;
  body.appendChild(note);
}

/* Scoped to the span, not the whole paragraph: the reader missed one specific thing and that is what to explain.
 * misconception: the label of the wrong option chosen, so the explanation addresses that misunderstanding only. */
function requestExplanation(question, fetchExplanation, misconception = null, reason = null) {
  const about = question.span || question.q;
  const extra = { ...(misconception ? { misconception } : {}), ...(reason === 'mixed' ? { style: 'contrast' } : {}) };
  const p = (async () => (Object.keys(extra).length ? fetchExplanation(about, extra) : fetchExplanation(about)))();
  p.catch(() => {}); // the reader may close the card before it is shown
  return p;
}

async function offerExplanation(root, fetched, esc, lang = 'en') {
  const body = root.querySelector('.sra-popup-body');
  if (!body) return;

  const holder = document.createElement('div');
  holder.className = 'sra-q-explain';
  holder.textContent = t('card.working', lang);
  body.appendChild(holder);

  try {
    const text = await fetched;
    // This fuller explanation is also failure-path-only (offerExplanation is
    // only ever called from the !record.correct/'incorrect' branch in
    // show()), so it gets the same highlighting treatment as the inline
    // explanation above.
    holder.dataset.aiGenerated = 'true';
    holder.innerHTML = text ? `<div>${renderHighlightedExplanation(text, esc)}</div><div class="sra-q-about">${esc(t('card.byAi', lang))}</div>` : '';
    if (!text) holder.remove();
  } catch (e) {
    holder.remove();
  }
}
