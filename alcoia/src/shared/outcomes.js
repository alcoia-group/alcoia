/* outcomes.js — reporting a real reading signal against a specific
 * assignment (item S6/E4 follow-up)
 *
 * Same shape as invites.js/assignments.js: injectable dependencies, never
 * throws, every failure resolves to `{ ok: false, error }`. Loaded via
 * loadModule() from host.js (not a static import) — host.js itself is
 * loaded both as a real ES module (reading-bridge.js) and dynamically
 * (content.js, a content script that cannot use static `import`), so
 * every one of ITS OWN sub-dependencies goes through the same injected
 * loader regardless of which context constructed it. See host.js's own
 * header.
 *
 * Confirmed by reading alcoiaServer's src/http/routes/outcomes.js
 * directly, not assumed:
 *   POST /api/assignments/:id/outcomes
 *     { paragraph_index, struggled?, question_id?, correct?, confidence?,
 *       reached?, substate?, self_reported?, source?, selected_answer? } -> 201 { recorded: true }
 * `explanation_preceded_attempt` (item DC-2) is accepted and stored by alcoiaServer
 * (outcomes.explanation_preceded_attempt, migration 1787900000008; a non-boolean value is stored as NULL).
 * Nothing reads it back yet. See that field's own comment below.
 * `knowledge_unit_id` (intelligence-architecture audit, step 3) IS
 * genuinely accepted and persisted server-side as of this same item — see
 * this module's own comment on it below for what it is and when it's sent.
 * `intervention_id` (intelligence-architecture audit, step 5) is likewise
 * genuinely accepted and persisted — see this module's own comment on it
 * below.
 * `correct` requires `question_id` to also be present (server-enforced,
 * 422 correct_requires_question_id otherwise) — this module does not
 * duplicate that check; its two real callers in host.js only ever set
 * `correct` alongside `questionId` together, from the same answered
 * record.
 *
 * substate/selfReported/source (confirmed the same way, against the same
 * file, migration 1787900000003): `substate` is one of 'confusion' /
 * 'overload' / 'unclear', or explicit `null` — never omitted when the
 * caller passed one, since omitting it would be indistinguishable from a
 * caller that never knew this field existed, and this module's whole job
 * is to say what was actually observed (or that nothing was). `self_
 * reported` is a boolean the server accepts ONLY alongside a real
 * (non-null) `substate` — 422 self_reported_requires_substate otherwise,
 * enforced at the DB level too — mirrored here so a caller mistake fails
 * the same way locally as it would against the server, not silently sent
 * and rejected. `source` is 'inline' or 'quiz', independent of the other
 * two — see host.js's own call sites for which value each one sends.
 *
 * NEVER sends a pseudonym field — confirmed the server derives it
 * server-side from the assignment's own salt and the authenticated
 * account (src/pseudonym/derive.js), and never reads one from the
 * request body at all. Nothing in this module's request-body
 * construction below includes that key, on purpose.
 *
 * TIMING: fire-and-forget, one POST per discrete signal, no batching.
 * This is a proposed resolution to a genuine ambiguity the brief flagged
 * explicitly (not guessed through) — see host.js's own header for the
 * full reasoning: it matches this codebase's own existing pattern for
 * every other outward call (fetchSummary/fetchQuestions are also
 * per-event), and a failed submit() must never visibly affect or block
 * the reading experience (the project notes invariant 8's "every failure
 * degrades to silence" spirit, extended here to a call that reports
 * OUT rather than reads IN).
 */

function makeEventId() {
  const rnd = (typeof crypto !== 'undefined' && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')
    : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `ev_${rnd}`;
}

export function createOutcomesManager(opts = {}) {
  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  const getSession = opts.getSession;
  const outcomesUrl = opts.outcomesUrl; // full URL, assignmentId already baked in by the caller

  /* Returns { ok: true } or { ok: false, error }. `error` is the server's
   * own code when one came back (assignment_not_found, assignment_closed,
   * assignment_salt_unavailable, not_a_participant, invalid_paragraph_index,
   * correct_requires_question_id, invalid_confidence), or a client-side one
   * (invalid_paragraph_index, no_session, no_outcomes_url, network_error). */
  async function submit({
    paragraphIndex, struggled, questionId, correct, confidence, reached,
    substate, selfReported, source, selectedAnswer, explanationPrecededAttempt,
    knowledgeUnitId, interventionId, questionLevel, transferCheck, dontKnow, misconception,
  } = {}) {
    if (!Number.isInteger(paragraphIndex) || paragraphIndex < 0) {
      return { ok: false, error: 'invalid_paragraph_index' };
    }
    const session = await getSession();
    if (!session || typeof session.token !== 'string' || !session.token) {
      return { ok: false, error: 'no_session' };
    }
    if (!outcomesUrl || !fetchImpl) return { ok: false, error: 'no_outcomes_url' };

    // One random token per signal. The server uses it to acknowledge a replay of this same request (a proxy duplicate)
    // without a second row; it identifies the event on this device, not the reader, and is derived from nothing.
    const body = { paragraph_index: paragraphIndex, event_id: makeEventId() };
    if (typeof struggled === 'boolean') body.struggled = struggled;
    if (typeof questionId === 'string' && questionId) body.question_id = questionId;
    if (typeof correct === 'boolean') body.correct = correct;
    // 'guess' is the card's "Guessing" choice; "I don't know" carries no confidence and no verdict.
    if (dontKnow === true && body.question_id && body.correct === undefined) body.dont_know = true;
    else if (confidence === 'low' || confidence === 'high' || confidence === 'guess') body.confidence = confidence;
    if (typeof reached === 'boolean') body.reached = reached;

    // A real classification: sent as-is, and self_reported rides with it
    // ONLY here — never alongside a null/absent substate (matches the
    // server's own self_reported_requires_substate constraint). Explicit
    // null: sent as null, not omitted — see this file's own header for why
    // that distinction matters. undefined (the caller never mentioned
    // substate at all): neither branch below fires, so the key stays
    // absent entirely, identical to every caller that predates this field.
    if (substate === 'confusion' || substate === 'overload' || substate === 'unclear') {
      body.substate = substate;
      if (typeof selfReported === 'boolean') body.self_reported = selfReported;
    } else if (substate === null) {
      body.substate = null;
    }
    if (source === 'inline' || source === 'quiz') body.source = source;

    // Item 13j-1: which specific option — correct or incorrect — the
    // reader chose, for a recognition-level (real discrete options)
    // question only. Explicit null when the caller passed one — a
    // free-text/scenario/adversarial-level answer has no discrete option
    // to record, and that absence is reported honestly, not omitted as if
    // the caller had never considered it. undefined (never mentioned at
    // all) leaves the key fully absent, identical to every caller that
    // predates this field — same three-way shape substate already uses,
    // above. The server accepts either a string or a number and treats it
    // as an opaque identifier (src/http/routes/outcomes.js, confirmed
    // directly) — sent through as given, not coerced to a string here.
    if (typeof selectedAnswer === 'string' || typeof selectedAnswer === 'number') {
      body.selected_answer = selectedAnswer;
      if (body.correct === false && typeof misconception === 'string' && misconception.trim().length >= 3) body.misconception = misconception.trim().slice(0, 160);
    } else if (selectedAnswer === null) {
      body.selected_answer = null;
    }

    // Item DC-2 — passive prerequisite-gap logging. Stored server-side
    // (outcomes.explanation_preceded_attempt, migration 1787900000008) but
    // not yet read by any aggregate or policy; unknown is sent as absent,
    // never as false.
    if (typeof explanationPrecededAttempt === 'boolean') {
      body.explanation_preceded_attempt = explanationPrecededAttempt;
    }

    // Intelligence-architecture audit, step 3 — stable, content-hashed
    // knowledge-unit identity (knowledge-unit.js), alongside the existing
    // paragraph_index this call always sends above. Additive and optional:
    // sent only when the caller computed one (paragraphKey.js/host.js's
    // computeIdentity() returns null for empty/unhashable text — see that
    // module's own header), never fabricated here, and never sent as an
    // explicit null the way substate/selectedAnswer are, since an absent
    // knowledge-unit id is not itself a reportable observation the way an
    // absent substate classification is. A caller that predates this field
    // (or an older content-script build not yet updated) simply never sets
    // it, leaving this key fully absent — identical to every field above.
    if (typeof knowledgeUnitId === 'string' && knowledgeUnitId) {
      body.knowledge_unit_id = knowledgeUnitId;
    }

    // Intelligence-architecture audit, step 5 — the specific intervention
    // (a question actually presented to the reader) this outcome is the
    // response to, when there was one. Additive and optional, same shape as
    // knowledge_unit_id just above: sent only when the record actually
    // carries one (an ambient struggle signal, or a dismissed/abandoned
    // interaction with nothing answered, has none to send), never
    // fabricated, never sent as an explicit null — an absent intervention
    // id is not itself a reportable observation any more than an absent
    // knowledge-unit id is.
    if (typeof interventionId === 'string' && interventionId) {
      body.intervention_id = interventionId;
    }
    // The kind of question answered (the ladder's own names; the server maps them to the evidence levels). Only an
    // answered question has one. Absent means recognition on the server.
    if (['recognition', 'free_recall', 'scenario', 'adversarial'].includes(questionLevel) && body.question_id) {
      body.question_level = questionLevel;
    }

    // A transfer check (a new application-level question asked to see whether an earlier explanation carried over).
    // Only asks to be treated as one: the server decides from its own clock and the stored evidence whether it is.
    if ((transferCheck === 'same_session' || transferCheck === 'delayed') && body.question_id) {
      body.transfer_check = transferCheck;
    }

    try {
      const resp = await fetchImpl(outcomesUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => null);
        return { ok: false, error: (data && typeof data.error === 'string' && data.error) || `status_${resp.status}` };
      }
      // Stage B: the server answers with the updated estimate for the unit this outcome touched (labels only),
      // so the very next decision can use it. Absent for older servers, for learner memory switched off, and
      // for replayed submissions.
      const data = await resp.json?.().catch(() => null);
      const learnerEstimate = data && data.learnerEstimate && typeof data.learnerEstimate === 'object' ? data.learnerEstimate : null;
      // For a transfer check the server also says how it went: 'carried', 'retry' (one more try) or 'did_not_carry'.
      const transfer = data && ['carried', 'retry', 'did_not_carry'].includes(data.transfer) ? data.transfer : null;
      const thenAndNow = data && data.thenAndNow && typeof data.thenAndNow.missedAt === 'string' ? { missedAt: data.thenAndNow.missedAt } : null;
      // The learner's plant for the idea this answer was about (shared/plants.js): which idea, which plant, and before.
      const g = data && data.growth;
      const growth = g && Number.isInteger(g.stage) && g.stage >= 1 && g.stage <= 5 ? { idea: typeof g.idea === 'string' ? g.idea.slice(0, 80) : null, from: Number.isInteger(g.from) ? g.from : 0, stage: g.stage } : null;
      const ideaLevels = data && Array.isArray(data.ideaLevels) ? data.ideaLevels : null;
      return { ok: true, ...(growth ? { growth } : {}), ...(ideaLevels ? { ideaLevels } : {}), ...(learnerEstimate ? { learnerEstimate } : {}), ...(thenAndNow ? { thenAndNow } : {}), ...(transfer ? { transfer } : {}) };
    } catch (e) {
      return { ok: false, error: 'network_error' };
    }
  }

  /* Why the reader was sure of a wrong answer ('mixed' | 'before' | 'misread'), added to the answer they just gave. */
  async function submitReason({ questionId, interventionId, reason } = {}) {
    if (!questionId || !['mixed', 'before', 'misread'].includes(reason)) return { ok: false, error: 'invalid_reason' };
    const session = await getSession();
    if (!session?.token || !outcomesUrl || !fetchImpl) return { ok: false, error: 'no_session' };
    try {
      const resp = await fetchImpl(`${outcomesUrl}/reason`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
        body: JSON.stringify({ question_id: questionId, ...(interventionId ? { intervention_id: interventionId } : {}), reason }),
      });
      return { ok: resp.ok === true };
    } catch (e) { return { ok: false, error: 'network_error' }; }
  }

  return { submit, submitReason };
}
