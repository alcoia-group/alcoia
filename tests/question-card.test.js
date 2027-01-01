// @vitest-environment jsdom
/* Two things pinned here at the card level, since nothing else in the suite
 * renders the actual DOM:
 *
 * 1. A correct answer ends the interaction — confirmation only, never the
 *    explanation (the project notes, product intent). The explanation path is the
 *    failure path, reached only on a wrong answer.
 * 2. Confidence is captured at commit time, alongside the answer, not as a
 *    post-answer probe — clicking an option only selects it; grading and
 *    reveal happen once, from the confidence step (the project notes, confidence
 *    calibration).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createQuestionCard } from '../alcoia/src/content/question-card.js';
import { createResponseSignals } from '../alcoia/src/content/signals/response-signals.js';
import { esc } from '../alcoia/src/content/ui-controller.js';

function fakeUI() {
  const root = document.createElement('div');
  document.body.appendChild(root);
  return {
    root,
    reservePopup: () => root,
    showPopup: () => {},
    closePopup: (el) => { el.remove(); },
    flashPopup: () => {},
  };
}

const QUESTION = {
  q: 'What did the passage say?',
  options: ['Right answer', 'Wrong one', 'Also wrong', 'Still wrong'],
  answerIndex: 0,
  explanation: 'The passage spells out the right answer in detail.',
  span: 'The passage spells out the right answer in detail, right here.',
};

function pick(root, index) {
  root.querySelector(`.sra-q-option[data-index="${index}"]`).click();
}
function rate(root, level) {
  if (level === null) root.querySelector('.sra-q-conf-skip').click();
  else root.querySelector(`.sra-q-conf-btn[data-conf="${level}"]`).click();
  // "Say it first" (below) is passed by with one press everywhere it is not the subject of the test.
  root.querySelector('.sra-q-say-show')?.click();
}
function rateOnly(root, level) {
  root.querySelector(level === null ? '.sra-q-conf-skip' : `.sra-q-conf-btn[data-conf="${level}"]`).click();
}

function typeAnswer(root, text) {
  const textarea = root.querySelector('.sra-q-answer-input');
  textarea.value = text;
  textarea.dispatchEvent(new Event('input'));
}
function submitAnswer(root) {
  root.querySelector('.sra-q-submit-text').click();
}

const FREE_RECALL_QUESTION = {
  q: 'What is the relationship described as?',
  span: 'The passage spells out the right answer in detail, right here.',
  explanation: 'The passage calls it real but weak.',
  level: 'free_recall',
};
const SCENARIO_QUESTION = { ...FREE_RECALL_QUESTION, level: 'scenario' };
const ADVERSARIAL_QUESTION = { ...FREE_RECALL_QUESTION, level: 'adversarial' };

beforeEach(() => { document.body.innerHTML = ''; });

describe('selecting an option', () => {
  it('does not grade or commit — it only opens the confidence step', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);

    expect(onAnswered).not.toHaveBeenCalled();
    expect(ui.root.querySelector('.sra-q-result')).toBeNull();
    expect(ui.root.querySelector('.sra-q-option[data-index="0"]').disabled).toBe(false);
    expect(ui.root.querySelector('.sra-q-confidence')).toBeTruthy();
  });

  it('marks the tentative pick without marking correct/wrong', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 1);

    const opt = ui.root.querySelector('.sra-q-option[data-index="1"]');
    expect(opt.classList.contains('sra-q-selected')).toBe(true);
    expect(opt.classList.contains('sra-q-correct')).toBe(false);
    expect(opt.classList.contains('sra-q-wrong')).toBe(false);
  });

  it('changing the pick before committing counts as a revise, not two answers', () => {
    const ui = fakeUI();
    const responseSignals = createResponseSignals();
    const reviseSpy = vi.spyOn(responseSignals, 'revise');
    const card = createQuestionCard({
      ui, esc, responseSignals, onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    expect(reviseSpy).not.toHaveBeenCalled(); // first pick is not a revision
    pick(ui.root, 1);
    expect(reviseSpy).toHaveBeenCalledTimes(1);
    pick(ui.root, 1); // clicking the same option again is not a revision
    expect(reviseSpy).toHaveBeenCalledTimes(1);
  });
});

describe('committing without rating confidence', () => {
  it('is one click away ("Rather not say") and grades normally', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, null);

    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered.mock.calls[0][0].confidence).toBeNull();
    expect(ui.root.querySelector('.sra-q-confidence')).toBeNull();
    expect(ui.root.querySelector('.sra-q-result').textContent).not.toMatch(/spells out the right answer/);
  });
});

describe('a correct answer', () => {
  it('shows a bare confirmation and never the explanation text', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, null);

    const result = ui.root.querySelector('.sra-q-result');
    expect(result).toBeTruthy();
    expect(result.classList.contains('sra-q-result-correct')).toBe(true);
    expect(result.textContent).not.toMatch(/spells out the right answer/);
    expect(ui.root.querySelector('.sra-q-span')).toBeNull();
    expect(ui.root.querySelector('.sra-q-option[data-index="0"]').disabled).toBe(true);
  });

  it('never fetches or renders the fuller explanation', async () => {
    const ui = fakeUI();
    const fetchExplanation = vi.fn(async () => 'more detail');
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchExplanation,
      onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, 'high');
    await new Promise((r) => setTimeout(r, 10));

    expect(fetchExplanation).not.toHaveBeenCalled();
    expect(ui.root.querySelector('.sra-q-explain')).toBeNull();
  });

  it('carries no praise beyond a neutral confirmation', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, null);

    const text = ui.root.querySelector('.sra-q-result').textContent;
    expect(text).not.toMatch(/great|nice|well done|good job/i);
  });

  // Unsure and right may be luck, or the option that sounded like the text: one line says why it is right. Sure and right does not need it.
  it.each([['high', false], ['low', true], ['guess', true]])('with %s confidence, the reason is shown: %s', (level, shown) => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, level);

    const result = ui.root.querySelector('.sra-q-result');
    expect(result.classList.contains('sra-q-result-correct')).toBe(true);
    expect(/spells out the right answer/.test(result.textContent)).toBe(shown);
  });
});

describe('a wrong answer', () => {
  it('shows the inline explanation and the quoted span', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 1);
    rate(ui.root, null);

    const result = ui.root.querySelector('.sra-q-result');
    expect(result.classList.contains('sra-q-result-wrong')).toBe(true);
    expect(result.textContent).toMatch(/spells out the right answer/);
    expect(ui.root.querySelector('.sra-q-span')).toBeTruthy();
  });

  it('still offers a fuller explanation fetch, scoped to the span', async () => {
    const ui = fakeUI();
    const fetchExplanation = vi.fn(async () => 'more detail');
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchExplanation,
      onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 1);
    rate(ui.root, null);
    await vi.waitFor(() => expect(fetchExplanation).toHaveBeenCalledWith(QUESTION.span));

    await vi.waitFor(() => expect(ui.root.querySelector('.sra-q-explain')?.textContent).toMatch(/^more detail/));
  });
});

/* Item 19: memory cues marked in the explanation, never in
 * the question/options/quoted span, never on the correct-answer path. */
describe('keyword highlighting', () => {
  it('highlights terms in the inline explanation on a wrong answer', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show({ ...QUESTION, explanation: 'The relationship holds, but it weakens as the measurement apparatus becomes cheaper and noisier than laboratory equipment.', cues: ['weakens as the measurement apparatus becomes cheaper'] });
    pick(ui.root, 1);
    rate(ui.root, null);

    const result = ui.root.querySelector('.sra-q-result');
    expect(result.innerHTML).toContain('class="sra-term"');
  });

  it('marks nothing when the question came with no phrases', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 1);
    rate(ui.root, null);
    expect(ui.root.querySelector('.sra-q-result').innerHTML).not.toContain('class="sra-term"');
  });

  it('never highlights anything on a correct answer', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, null);

    expect(ui.root.querySelector('.sra-term')).toBeNull();
  });

  it('never highlights anything in the question text or the options', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    expect(ui.root.querySelector('.sra-q-text .sra-term')).toBeNull();
    for (const opt of ui.root.querySelectorAll('.sra-q-option')) {
      expect(opt.querySelector('.sra-term')).toBeNull();
      expect(opt.classList.contains('sra-term')).toBe(false);
    }
  });

  it('never highlights inside the quoted span — that is the passage, not the system\'s own words', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 1);
    rate(ui.root, null);

    const span = ui.root.querySelector('.sra-q-span');
    expect(span).toBeTruthy();
    expect(span.querySelector('.sra-term')).toBeNull();
  });

  it('highlights the fuller fetched explanation too, on the failure path', async () => {
    const ui = fakeUI();
    const { rememberCues } = await import('../alcoia/src/content/keyword-highlight.js');
    const TEXT = 'The measurement apparatus in the laboratory was noisy and imprecise throughout the experiment.';
    rememberCues(TEXT, { cues: ['noisy and imprecise throughout'] });
    const fetchExplanation = vi.fn(async () => TEXT);
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchExplanation,
      onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 1);
    rate(ui.root, null);
    await vi.waitFor(() => expect(ui.root.querySelector('.sra-q-explain')?.innerHTML).toContain('sra-term'));
  });

  it('never introduces unescaped HTML even if the explanation contained markup-like text', () => {
    const ui = fakeUI();
    const hostile = {
      ...QUESTION,
      explanation: '<img src=x onerror=alert(1)> the measurement apparatus was noisy in the laboratory',
    };
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(hostile);
    pick(ui.root, 1);
    rate(ui.root, null);

    expect(ui.root.querySelector('img')).toBeNull();
    expect(ui.root.querySelector('.sra-q-result').innerHTML).toContain('&lt;img');
  });
});

/* the project notes' confidence-calibration table, at the card level: the four
 * combinations render distinct copy, and wrong+high is never harsher in
 * tone than wrong+low. */
describe('calibration copy', () => {
  const cases = [
    { index: 0, level: 'high', expect: /you were sure/ },
    { index: 0, level: 'low',  expect: /knew more than you thought/ },
    { index: 1, level: 'high', expect: /you were sure/ },
    { index: 1, level: 'low',  expect: /weren't sure/ },
  ];

  it.each(cases)('answer index $index at $level confidence gets its own copy', ({ index, level, expect: pattern }) => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, index);
    rate(ui.root, level);

    expect(ui.root.querySelector('.sra-q-result').textContent).toMatch(pattern);
  });

  it('wrong+high carries no harsher tone than wrong+low', () => {
    const scold = /wrong|bad|shouldn't have|overconfident|too sure of yourself/i;
    for (const level of ['high', 'low']) {
      const ui = fakeUI();
      const card = createQuestionCard({
        ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
      });
      card.show(QUESTION);
      pick(ui.root, 1);
      rate(ui.root, level);
      expect(ui.root.querySelector('.sra-q-result').textContent).not.toMatch(scold);
    }
  });

  it('passes the confidence through to the response record', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {},
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, 'high');

    expect(onAnswered.mock.calls[0][0].confidence).toBe('high');
  });
});

describe('dismissal', () => {
  it('never scores a dismissal as an answer', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const onDismissed = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed,
    });
    card.show(QUESTION);
    ui.root.querySelector('.sra-close-btn').click();

    expect(onAnswered).not.toHaveBeenCalled();
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });

  it('is still available while the confidence step is open, and is not scored', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const onDismissed = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed,
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    expect(ui.root.querySelector('.sra-q-confidence')).toBeTruthy();
    ui.root.querySelector('.sra-close-btn').click();

    expect(onAnswered).not.toHaveBeenCalled();
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });
});

/* Item 18: reachable from "the intervention card itself... the moment a
 * reader most wants it is when one has just appeared". */
describe('snooze', () => {
  it('does not render a snooze control when onSnooze is not provided', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    expect(ui.root.querySelector('.sra-q-snooze-toggle')).toBeNull();
  });

  it('is available before any option is picked', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
      onSnooze: () => {},
    });
    card.show(QUESTION);
    expect(ui.root.querySelector('.sra-q-snooze-toggle')).toBeTruthy();
  });

  it('reveals a fixed, small set of durations on click', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
      onSnooze: () => {},
    });
    card.show(QUESTION);
    ui.root.querySelector('.sra-q-snooze-toggle').click();
    const buttons = ui.root.querySelectorAll('.sra-q-snooze-options button');
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    expect(buttons.length).toBeLessThanOrEqual(4);
  });

  it('choosing a duration calls onSnooze with a positive duration and dismisses the card', () => {
    const ui = fakeUI();
    const onSnooze = vi.fn();
    const onDismissed = vi.fn();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed, onSnooze,
    });
    card.show(QUESTION);
    ui.root.querySelector('.sra-q-snooze-toggle').click();
    ui.root.querySelector('.sra-q-snooze-options button').click();

    expect(onSnooze).toHaveBeenCalledTimes(1);
    expect(onSnooze.mock.calls[0][0]).toBeGreaterThan(0);
    expect(typeof onSnooze.mock.calls[0][1]).toBe('string');
    // Snoozing counts as a dismissal for item 10's backoff — this is the
    // same dismiss() path "Skip this" and the close button already use, not
    // a second bookkeeping call.
    expect(onDismissed).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it('is still offered after answering, for pausing future reminders — and does not double-count as a dismissal since the card was already answered', () => {
    const ui = fakeUI();
    const onSnooze = vi.fn();
    const onDismissed = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed, onSnooze,
    });
    card.show(QUESTION);
    pick(ui.root, 0);
    rate(ui.root, null);

    const toggle = ui.root.querySelector('.sra-q-snooze-toggle');
    expect(toggle).toBeTruthy();
    toggle.click();
    ui.root.querySelector('.sra-q-snooze-options button').click();

    expect(onSnooze).toHaveBeenCalledTimes(1);
    expect(onDismissed).not.toHaveBeenCalled(); // already answered, not dismissed
  });
});

/* Item 43: free_recall, scenario and adversarial render free text instead
 * of the four options, alongside the SAME confidence control. */
describe('free-text levels (item 43)', () => {
  it('renders a textarea instead of options for free_recall/scenario/adversarial', () => {
    for (const q of [FREE_RECALL_QUESTION, SCENARIO_QUESTION, ADVERSARIAL_QUESTION]) {
      const ui = fakeUI();
      const card = createQuestionCard({
        ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
      });
      card.show(q);
      expect(ui.root.querySelector('.sra-q-answer-input')).toBeTruthy();
      expect(ui.root.querySelector('.sra-q-options')).toBeNull();
    }
  });

  it('a typed question can be turned into its choices, and the answer then counts as a pick, not a dismissal', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const onDismissed = vi.fn();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed });
    card.show(FREE_RECALL_QUESTION);
    expect(ui.root.querySelector('.sra-q-choices')).toBeNull(); // nothing to show
    card.show({ ...QUESTION, level: 'free_recall' }, { interventionId: 'iv_1' });
    expect(ui.root.querySelector('.sra-q-choices')).toBeNull(); // it has to be tried first
    ui.root.querySelector('.sra-q-dontknow').click(); // the way down
    const options = [...ui.root.querySelectorAll('.sra-q-option')];
    expect(options.length).toBeGreaterThan(2);
    options[QUESTION.answerIndex].click();
    ui.root.querySelector('[data-conf="high"]').click();
    expect(onDismissed).not.toHaveBeenCalled();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered.mock.calls[0][0]).toMatchObject({ level: 'recognition', correct: true, interventionId: 'iv_1' });
  });

  it('shows Sam\'s wrong answer to put right, sends it with the check, and drops it when the choices are asked for', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'correct', span: QUESTION.span }));
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered: vi.fn(), onDismissed: vi.fn() });
    const wrong = QUESTION.options.find((_, i) => i !== QUESTION.answerIndex);
    const sam = { ...QUESTION, level: 'free_recall', samSays: `${wrong}<i>` };
    card.show(sam, { interventionId: 'iv_1' });
    const said = ui.root.querySelector('.sra-q-said');
    expect(said.textContent).toMatch(/^Suppose Sam answers:/); // never a bare statement: nobody may take it for the reading
    expect(said.textContent).toContain(wrong);
    expect(said.querySelector('i')).toBeNull();
    ui.root.querySelector('.sra-q-dontknow').click();
    expect(ui.root.querySelector('.sra-q-said')).toBeNull();
    expect(ui.root.querySelectorAll('.sra-q-option').length).toBe(QUESTION.options.length);

    card.show(sam, { interventionId: 'iv_2' });
    const box = ui.root.querySelector('.sra-q-answer-input');
    box.value = 'No, because'; box.dispatchEvent(new Event('input'));
    ui.root.querySelector('.sra-q-submit-text').click();
    ui.root.querySelector('[data-conf="low"]').click();
    await vi.waitFor(() => expect(fetchGrading).toHaveBeenCalled());
    expect(fetchGrading.mock.calls[0][0].claim).toBe(`${wrong}<i>`);
    card.show({ ...QUESTION, level: 'free_recall' }, { interventionId: 'iv_3' });
    expect(ui.root.querySelector('.sra-q-said')).toBeNull();
  });

  it('offers the choices straight away once two typed questions in a row were closed untried, until one is tried', async () => {
    const ui = fakeUI();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {}, fetchGrading: async () => ({ verdict: 'correct', span: QUESTION.span }) });
    const typed = (n) => card.show({ ...QUESTION, q: `${QUESTION.q} ${n}`, level: 'free_recall' }, { interventionId: `iv_${n}` });
    typed(1); ui.root.querySelector('.sra-q-skip').click();
    typed(2);
    expect(ui.root.querySelector('.sra-q-choices')).toBeNull();
    ui.root.querySelector('.sra-q-skip').click();
    typed(3);
    expect(ui.root.querySelector('.sra-q-choices')).toBeTruthy();
    const box = ui.root.querySelector('.sra-q-answer-input');
    box.value = 'my own words'; box.dispatchEvent(new Event('input'));
    ui.root.querySelector('.sra-q-submit-text').click();
    ui.root.querySelector('[data-conf="high"]').click();
    await new Promise((r) => setTimeout(r, 0));
    typed(4);
    expect(ui.root.querySelector('.sra-q-choices')).toBeNull();
  });

  it('recognition (no level, or level "recognition") still renders options, unchanged', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(QUESTION);
    expect(ui.root.querySelector('.sra-q-options')).toBeTruthy();
    expect(ui.root.querySelector('.sra-q-answer-input')).toBeNull();
  });

  it('rejects a free-text-level question with no span — the citation discipline is not relaxed', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    expect(card.show({ q: 'no span here', level: 'free_recall' })).toBe(false);
  });

  it('the submit button starts disabled and enables only once text is typed', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    const submitBtn = ui.root.querySelector('.sra-q-submit-text');
    expect(submitBtn.disabled).toBe(true);
    typeAnswer(ui.root, 'my answer');
    expect(submitBtn.disabled).toBe(false);
    typeAnswer(ui.root, '');
    expect(submitBtn.disabled).toBe(true);
  });

  it('submitting shows the same confidence step as recognition, before anything is graded', () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'correct', span: FREE_RECALL_QUESTION.span }));
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading,
      onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'my answer');
    submitAnswer(ui.root);

    expect(ui.root.querySelector('.sra-q-confidence')).toBeTruthy();
    expect(fetchGrading).not.toHaveBeenCalled(); // not until confidence is given
  });

  it('free_recall: a correct verdict renders confirmation, no explanation', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'correct', span: FREE_RECALL_QUESTION.span }));
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'real but weak');
    submitAnswer(ui.root);
    rate(ui.root, null);

    await vi.waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(onAnswered.mock.calls[0][0].subtype).toBe('correct');
    expect(onAnswered.mock.calls[0][0].gradingMethod).toBe('model');
    const result = ui.root.querySelector('.sra-q-result');
    expect(result.classList.contains('sra-q-result-correct')).toBe(true);
  });

  it('free_recall: an incorrect verdict renders the wrong styling and offers an explanation', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'incorrect', span: FREE_RECALL_QUESTION.span }));
    const fetchExplanation = vi.fn(async () => 'more detail');
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, fetchExplanation,
      onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'a wrong guess');
    submitAnswer(ui.root);
    rate(ui.root, null);

    await vi.waitFor(() => expect(ui.root.querySelector('.sra-q-result')).toBeTruthy());
    expect(ui.root.querySelector('.sra-q-result').classList.contains('sra-q-result-wrong')).toBe(true);
    await vi.waitFor(() => expect(fetchExplanation).toHaveBeenCalledWith(FREE_RECALL_QUESTION.span));
  });

  it('free_recall: an unknown verdict renders neutrally, not as wrong, and offers no explanation', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'unknown', span: null }));
    const fetchExplanation = vi.fn(async () => 'more detail');
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, fetchExplanation,
      onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'an ambiguous answer');
    submitAnswer(ui.root);
    rate(ui.root, null);

    await vi.waitFor(() => expect(ui.root.querySelector('.sra-q-result')).toBeTruthy());
    const result = ui.root.querySelector('.sra-q-result');
    expect(result.classList.contains('sra-q-result-wrong')).toBe(false);
    expect(result.classList.contains('sra-q-result-unknown')).toBe(true);
    expect(fetchExplanation).not.toHaveBeenCalled();
  });

  /* The core safety property: even if a (mocked, misbehaving) fetchGrading
   * returns "incorrect" for a scenario question, the card must never show
   * it as wrong — this is the UI-layer guard, independent of host.js's own
   * and state-engine.js's own. */
  it('scenario: NEVER renders "wrong" even if fetchGrading misbehaves and returns incorrect', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'incorrect', span: SCENARIO_QUESTION.span }));
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered, onDismissed: () => {},
    });
    card.show(SCENARIO_QUESTION);
    typeAnswer(ui.root, 'my reasoning about the scenario');
    submitAnswer(ui.root);
    rate(ui.root, null);

    await vi.waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(onAnswered.mock.calls[0][0].subtype).not.toBe('incorrect');
    expect(ui.root.querySelector('.sra-q-result').classList.contains('sra-q-result-wrong')).toBe(false);
  });

  it('scenario: a confirmed contradiction IS shown as not quite, and recorded as incorrect', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'incorrect', span: SCENARIO_QUESTION.span, basis: 'contradiction' }));
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, fetchExplanation: async () => '', onAnswered, onDismissed: () => {},
    });
    card.show(SCENARIO_QUESTION);
    typeAnswer(ui.root, 'the opposite of what the principle says');
    submitAnswer(ui.root);
    rate(ui.root, null);

    await vi.waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(onAnswered.mock.calls[0][0].subtype).toBe('incorrect');
    expect(ui.root.querySelector('.sra-q-result').classList.contains('sra-q-result-wrong')).toBe(true);
  });

  it('scenario: a correct verdict is still shown as correct', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'correct', span: SCENARIO_QUESTION.span }));
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(SCENARIO_QUESTION);
    typeAnswer(ui.root, 'a correct application of the principle');
    submitAnswer(ui.root);
    rate(ui.root, null);

    await vi.waitFor(() => expect(ui.root.querySelector('.sra-q-result')).toBeTruthy());
    expect(ui.root.querySelector('.sra-q-result').classList.contains('sra-q-result-correct')).toBe(true);
  });

  it('a grader failure (thrown error) degrades to unknown, never a broken card', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => { throw new Error('network down'); });
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'an answer');
    expect(() => submitAnswer(ui.root)).not.toThrow();
    rate(ui.root, null);

    await vi.waitFor(() => expect(ui.root.querySelector('.sra-q-result')).toBeTruthy());
    expect(ui.root.querySelector('.sra-q-result').classList.contains('sra-q-result-unknown')).toBe(true);
  });

  /* Confirming, per level, that the adversarial gap (fixed above) does not
   * also exist here — read directly in response-signals.js/question-card.js
   * before writing this: answerGraded()'s own call site already forwards
   * `confidence` correctly for both of these levels, unlike respond()'s
   * former hardcoded null. Explicit tests, not just a read-through. */
  it('free_recall: passes the real confidence pick through to the record — was already correct', async () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const fetchGrading = vi.fn(async () => ({ verdict: 'correct', span: FREE_RECALL_QUESTION.span }));
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'an answer');
    submitAnswer(ui.root);
    rate(ui.root, 'high');

    await vi.waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(onAnswered.mock.calls[0][0].confidence).toBe('high');
  });

  it('scenario: passes the real confidence pick through to the record — was already correct', async () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const fetchGrading = vi.fn(async () => ({ verdict: 'correct', span: SCENARIO_QUESTION.span }));
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered, onDismissed: () => {},
    });
    card.show(SCENARIO_QUESTION);
    typeAnswer(ui.root, 'a correct application of the principle');
    submitAnswer(ui.root);
    rate(ui.root, 'low');

    await vi.waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(onAnswered.mock.calls[0][0].confidence).toBe('low');
  });

  it('a response failing shape validation (fetchGrading returns something malformed) resolves to unknown and renders nothing alarming', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => undefined); // simulates host.js's own defensive fallback shape being bypassed
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'an answer');
    submitAnswer(ui.root);
    rate(ui.root, null);

    await vi.waitFor(() => expect(ui.root.querySelector('.sra-q-result')).toBeTruthy());
    expect(ui.root.querySelector('.sra-q-result').classList.contains('sra-q-result-unknown')).toBe(true);
  });

  it('adversarial: never calls fetchGrading at all', async () => {
    const ui = fakeUI();
    const fetchGrading = vi.fn(async () => ({ verdict: 'correct', span: ADVERSARIAL_QUESTION.span }));
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(ADVERSARIAL_QUESTION);
    typeAnswer(ui.root, 'here is my counter-argument');
    submitAnswer(ui.root);
    rate(ui.root, null);

    expect(fetchGrading).not.toHaveBeenCalled();
    expect(ui.root.querySelector('.sra-q-result-responded')).toBeTruthy();
    expect(ui.root.querySelector('.sra-q-result-correct')).toBeNull();
    expect(ui.root.querySelector('.sra-q-result-wrong')).toBeNull();
  });

  it('adversarial: the record carries no verdict — correct stays null, gradingMethod is "none"', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {},
    });
    card.show(ADVERSARIAL_QUESTION);
    typeAnswer(ui.root, 'an argument');
    submitAnswer(ui.root);
    rate(ui.root, null);

    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered.mock.calls[0][0].correct).toBeNull();
    expect(onAnswered.mock.calls[0][0].gradingMethod).toBe('none');
  });

  /* Bug fix, found during the assignment-outcomes work: the reader's real
   * confidence pick on an adversarial answer used to be silently dropped
   * — the confidence STEP was always shown and always collected a value
   * (both existing adversarial tests above already prove that, via
   * rate(ui.root, null)), but nothing had ever exercised picking an
   * actual level here, which is exactly why the drop went unnoticed. */
  it('adversarial: a real confidence pick reaches the record — the previously-dropped case', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {},
    });
    card.show(ADVERSARIAL_QUESTION);
    typeAnswer(ui.root, 'an argument');
    submitAnswer(ui.root);
    rate(ui.root, 'high');

    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered.mock.calls[0][0].confidence).toBe('high');
    // Grading behaviour itself is untouched by this fix.
    expect(onAnswered.mock.calls[0][0].correct).toBeNull();
    expect(onAnswered.mock.calls[0][0].gradingMethod).toBe('none');
  });

  it('adversarial: "low" confidence also reaches the record, not just "high"', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {},
    });
    card.show(ADVERSARIAL_QUESTION);
    typeAnswer(ui.root, 'an argument');
    submitAnswer(ui.root);
    rate(ui.root, 'low');

    expect(onAnswered.mock.calls[0][0].confidence).toBe('low');
  });

  it('adversarial: skipping confidence still yields null, not a regression from the fix', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {},
    });
    card.show(ADVERSARIAL_QUESTION);
    typeAnswer(ui.root, 'an argument');
    submitAnswer(ui.root);
    rate(ui.root, null);

    expect(onAnswered.mock.calls[0][0].confidence).toBeNull();
  });

  it('never renders model output as HTML — the verdict drives fixed copy only, the span shown is the client\'s own known question.span', () => {
    const ui = fakeUI();
    const hostileSpanFromServer = '<img src=x onerror=alert(1)>';
    // fetchGrading's own returned `span` is deliberately NOT what gets
    // rendered — revealGraded() never looks at it, only at question.span,
    // which came from item 42's own server-validated question generation,
    // already trusted the same way the recognition path already trusts it.
    const fetchGrading = vi.fn(async () => ({ verdict: 'incorrect', span: hostileSpanFromServer }));
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading, onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'an answer');
    submitAnswer(ui.root);
    rate(ui.root, null);
    return vi.waitFor(() => {
      expect(ui.root.querySelector('.sra-q-result')).toBeTruthy();
    }).then(() => {
      expect(ui.root.innerHTML).not.toContain(hostileSpanFromServer);
      expect(ui.root.querySelector('img')).toBeNull();
    });
  });

  it('the answer input respects the length cap via maxlength', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    const textarea = ui.root.querySelector('.sra-q-answer-input');
    expect(Number(textarea.getAttribute('maxlength'))).toBe(500);
  });

  it('the textarea and submit button lock once the confidence step opens', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), fetchGrading: async () => ({ verdict: 'unknown', span: null }),
      onAnswered: () => {}, onDismissed: () => {},
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'an answer');
    submitAnswer(ui.root);

    expect(ui.root.querySelector('.sra-q-answer-input').disabled).toBe(true);
  });

  it('dismissing while the free-text card is open is not scored as an answer', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const onDismissed = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed,
    });
    card.show(FREE_RECALL_QUESTION);
    typeAnswer(ui.root, 'an answer I did not submit');
    ui.root.querySelector('.sra-close-btn').click();

    expect(onAnswered).not.toHaveBeenCalled();
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });
});

/* Item 13a, affordance 3 (active surfacing). Additive to the question —
 * never a replacement for it, per host.js's own handleAsk comment. */
describe('self-report, active surfacing (item 13a)', () => {
  it('context.showSelfReport renders the three options alongside the question', () => {
    const ui = fakeUI();
    const onSelfReport = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {}, onSelfReport,
    });
    card.show(QUESTION, { showSelfReport: true });

    const opts = ui.root.querySelectorAll('[data-self-report]');
    expect(opts).toHaveLength(3);
    const subtypes = [...opts].map((b) => b.dataset.selfReport).sort();
    expect(subtypes).toEqual(['confusion', 'disengaged', 'overload']);
    // The real question is still there too — additive, not a replacement.
    expect(ui.root.querySelector('.sra-q-text').textContent).toBe(QUESTION.q);
    expect(ui.root.querySelectorAll('.sra-q-option')).toHaveLength(4);
  });

  it('without showSelfReport (the default/normal case), no self-report options render at all', () => {
    const ui = fakeUI();
    const onSelfReport = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {}, onSelfReport,
    });
    card.show(QUESTION); // no context at all
    expect(ui.root.querySelectorAll('[data-self-report]')).toHaveLength(0);
  });

  it('showSelfReport true but no onSelfReport callback wired: renders no options rather than throwing on click', () => {
    const ui = fakeUI();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {},
    });
    expect(() => card.show(QUESTION, { showSelfReport: true })).not.toThrow();
    expect(ui.root.querySelectorAll('[data-self-report]')).toHaveLength(0);
  });

  it('clicking a self-report option calls onSelfReport with the right subtype', () => {
    const ui = fakeUI();
    const onSelfReport = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {}, onSelfReport,
    });
    card.show(QUESTION, { showSelfReport: true });
    ui.root.querySelector('[data-self-report="overload"]').click();

    expect(onSelfReport).toHaveBeenCalledTimes(1);
    expect(onSelfReport).toHaveBeenCalledWith('overload');
  });

  it('self-reporting does NOT answer, dismiss, or otherwise affect the question — two independent signals', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const onDismissed = vi.fn();
    const onSelfReport = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed, onSelfReport,
    });
    card.show(QUESTION, { showSelfReport: true });
    ui.root.querySelector('[data-self-report="confusion"]').click();

    expect(onAnswered).not.toHaveBeenCalled();
    expect(onDismissed).not.toHaveBeenCalled();
    // The question is still fully answerable afterward.
    pick(ui.root, 0);
    rate(ui.root, 'high');
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('active surfacing also works for a free-text (adversarial) question, not just recognition', () => {
    const ui = fakeUI();
    const onSelfReport = vi.fn();
    const card = createQuestionCard({
      ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {}, onSelfReport,
    });
    card.show(ADVERSARIAL_QUESTION, { showSelfReport: true });
    expect(ui.root.querySelectorAll('[data-self-report]')).toHaveLength(3);

    ui.root.querySelector('[data-self-report="disengaged"]').click();
    expect(onSelfReport).toHaveBeenCalledWith('disengaged');
  });
});

/* Learning Intelligence step 24 — showExplanation(), the explain/repair
 * renderer. A fake UI that records the `kind` reservePopup() was called
 * with, since that is the one thing ui-controller.js's real
 * hasVisibleQuestionCard() actually checks (see that file's own header) —
 * confirming it here is what proves an explain/repair card can never be
 * mistaken for a retrieval question by the policy's own active-card gate. */
function fakeUIWithKind() {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const reservedKinds = [];
  return {
    root,
    reservedKinds,
    reservePopup: (fingerprint, kind) => { reservedKinds.push(kind); return root; },
    showPopup: () => {},
    closePopup: (el) => { el.remove(); },
    flashPopup: () => {},
  };
}

describe('showExplanation() (Learning Intelligence step 24)', () => {
  it('returns false for empty/missing text, reserving no popup', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    expect(card.showExplanation('explain', '', {})).toBe(false);
    expect(card.showExplanation('explain', '   ', {})).toBe(false);
    expect(card.showExplanation('explain', null, {})).toBe(false);
    expect(ui.reservedKinds).toHaveLength(0);
  });

  it('tags the popup "explain", never "question" — so hasVisibleQuestionCard() would not count it', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    const shown = card.showExplanation('explain', 'A plain explanation of the idea.', {});
    expect(shown).toBe(true);
    expect(ui.reservedKinds).toEqual(['explain']);
  });

  it('tags the popup "repair", also never "question"', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    const shown = card.showExplanation('repair', 'The correct idea, contrasted with a common mix-up.', {});
    expect(shown).toBe(true);
    expect(ui.reservedKinds).toEqual(['repair']);
  });

  it('renders the given text, already highlighted the same way a wrong-answer explanation is', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    card.showExplanation('explain', 'A plain explanation of the idea.', {});
    expect(ui.root.querySelector('.sra-explain-text').textContent).toContain('A plain explanation of the idea.');
  });

  it('says which idea it starts from, as text and never as markup', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    card.showExplanation('explain', 'A plain explanation.', { startsFrom: { key: 'card.startsFirst', idea: '<b>Price</b>' } });
    expect(ui.root.querySelector('.sra-q-about').textContent).toBe('First, <b>Price</b>.');
  });

  it('explain and repair cards show no badge and only a neutral accessible name', () => {
    for (const kind of ['explain', 'repair']) {
      const ui = fakeUIWithKind();
      const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
      card.showExplanation(kind, 'text', { badge: 'a closer look', evidence: ['You slowed down'] });
      expect(ui.root.querySelector('.sra-state-badge')).toBeNull();
      expect(ui.root.querySelector('.sra-explain-badge')).toBeNull();
      expect(ui.root.querySelector('.sra-q-evidence')).toBeNull();
      expect(ui.root.querySelector('.sra-q-context')).toBeNull();
      expect(ui.root.getAttribute('aria-label')).toBe('Explanation');
    }
  });

  it('shows no answerable question markup — no options, no free-text box, no confidence step', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    card.showExplanation('repair', 'text', {});
    expect(ui.root.querySelector('.sra-q-option')).toBeNull();
    expect(ui.root.querySelector('.sra-q-freetext')).toBeNull();
    expect(ui.root.querySelector('.sra-q-confidence')).toBeNull();
    expect(ui.root.querySelector('.sra-q-text')).toBeNull();
  });

  it('never calls responseSignals.present/answer/dismiss or onAnswered/onDismissed — dismissing is not a graded event', () => {
    const ui = fakeUIWithKind();
    const responseSignals = createResponseSignals();
    const presentSpy = vi.spyOn(responseSignals, 'present');
    const dismissSpy = vi.spyOn(responseSignals, 'dismiss');
    const onAnswered = vi.fn();
    const onDismissed = vi.fn();
    const card = createQuestionCard({ ui, esc, responseSignals, onAnswered, onDismissed });

    card.showExplanation('explain', 'text', {});
    ui.root.querySelector('.sra-close-btn').click();

    expect(presentSpy).not.toHaveBeenCalled();
    expect(dismissSpy).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(onDismissed).not.toHaveBeenCalled();
  });

  it('closing the card removes it from the DOM, same as the question card\'s own dismiss', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    card.showExplanation('repair', 'text', {});
    expect(ui.root.isConnected).toBe(true);
    ui.root.querySelector('.sra-q-skip').click();
    expect(ui.root.isConnected).toBe(false);
  });
});

/* Cards name nothing about themselves: no badge, no "why this appeared" line. The one exception is a single plain
 * context sentence on cards about an earlier paragraph (shared/context-line.js). */
import { contextLineFor, CONTEXT_FALLBACK } from '../alcoia/src/shared/context-line.js';

describe('cards name nothing about themselves', () => {
  const LABELS = /quick check|from earlier|a closer look|clearing this up|let's clear this up|how the ideas connect|apply it|quiz\b|review|retrieval/i;

  it('a question card shows no badge, no evidence line and no label words, whatever the caller passes', () => {
    const ui = fakeUI();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    card.show(QUESTION, { badge: 'from earlier', evidence: ['You scrolled back to re-read'] });
    expect(ui.root.querySelector('.sra-q-badge')).toBeNull();
    expect(ui.root.querySelector('.sra-state-badge')).toBeNull();
    expect(ui.root.querySelector('.sra-q-evidence')).toBeNull();
    expect(ui.root.querySelector('.sra-q-context')).toBeNull();
    expect(ui.root.textContent).not.toMatch(LABELS);
    expect(ui.root.textContent).not.toContain('scrolled back');
    expect(ui.root.getAttribute('aria-label')).toBe('Question');
  });

  it('renders the context sentence as plain muted text above the question, escaped', () => {
    const ui = fakeUI();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    card.show(QUESTION, { contextLine: 'About the part that starts: "<script>alert(1)</script>"' });
    const line = ui.root.querySelector('.sra-q-context');
    expect(line.innerHTML).not.toContain('<script>');
    expect(line.textContent).toContain('<script>alert(1)</script>');
    expect(line.className).not.toMatch(/badge|pill/);
    expect(ui.root.querySelector('.sra-state-badge')).toBeNull();
    const kids = [...ui.root.querySelector('.sra-popup-body').children];
    expect(kids.indexOf(line)).toBeLessThan(kids.indexOf(ui.root.querySelector('.sra-q-text')));
  });
});

describe('contextLineFor', () => {
  it('quotes the first eight words and truncates at a word boundary', () => {
    expect(contextLineFor('One two three four five six seven eight nine ten'))
      .toBe('About the part that starts: "One two three four five six seven eight..."');
  });
  it('does not add dots when the paragraph is short', () => {
    expect(contextLineFor('A short one.')).toBe('About the part that starts: "A short one."');
  });
  it('falls back when the text is unavailable', () => {
    for (const v of [undefined, null, '', '   ', 42]) expect(contextLineFor(v)).toBe(CONTEXT_FALLBACK);
    expect(CONTEXT_FALLBACK).toBe('You read this earlier.');
  });
  it('never emits a very long word whole', () => {
    expect(contextLineFor('x'.repeat(500)).length).toBeLessThan(80);
  });
  it('uses no label words', () => {
    expect(contextLineFor('Some words here about things')).not.toMatch(/quick check|review|retrieval|from earlier/i);
  });
});


describe('stored question bank items have three options', () => {
  const THREE = { ...QUESTION, options: ['Right answer', 'Wrong one', 'Also wrong'] };
  it('a three-option question is shown, and answering it reports the answer', () => {
    const ui = fakeUI();
    const onAnswered = vi.fn();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed: () => {} });
    expect(card.show(THREE)).not.toBe(false);
    expect(ui.root.querySelectorAll('.sra-q-option').length).toBe(3);
    pick(ui.root, 0);
    rate(ui.root, 'high');
    expect(onAnswered).toHaveBeenCalled();
  });
  it('a question with two options or an answer index beyond its options is refused', () => {
    const ui = fakeUI();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {} });
    expect(card.show({ ...THREE, options: ['a', 'b'] })).toBe(false);
    expect(card.show({ ...THREE, answerIndex: 3 })).toBe(false);
  });
});

describe('"I know this"', () => {
  it('leaves the card with no dismissal and no answer; absent when the host gives no handler', () => {
    const ui = fakeUI();
    const onDismissed = vi.fn(); const onAnswered = vi.fn(); const onKnown = vi.fn();
    createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed, onKnown }).show(QUESTION);
    ui.root.querySelector('.sra-q-known').click();
    expect(onKnown).toHaveBeenCalledTimes(1);
    expect(onDismissed).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();

    const ui2 = fakeUI();
    createQuestionCard({ ui: ui2, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {} }).show(QUESTION);
    expect(ui2.root.querySelector('.sra-q-known')).toBeNull();
  });
});

describe('showExplanation() everyday example', () => {
  it('shows an everyday example apart, under its own label, and keeps it out of the explanation', () => {
    const ui = fakeUIWithKind();
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals() });
    card.showExplanation('explain', 'Water moves toward the saltier side.\n\nAn everyday example, not from your reading: Salted cucumber goes limp. <b>x</b>', {});
    const box = ui.root.querySelector('.sra-q-everyday');
    expect(box).not.toBeNull();
    // Theirs first: ours is not on the card until they ask for it, and what they wrote stays beside it.
    expect(box.textContent).not.toContain('cucumber');
    box.querySelector('.sra-q-own-example').value = 'Drying ham';
    box.querySelector('.sra-q-everyday-show').click();
    expect(box.querySelector('.sra-q-own-example').value).toBe('Drying ham');
    expect(box.textContent).toContain('An everyday example, not from your reading');
    expect(box.textContent).toContain('Salted cucumber goes limp.');
    expect(box.querySelector('b')).toBeNull();
    expect(ui.root.querySelector('.sra-explain-text').textContent).not.toContain('cucumber');
  });
  it('has no example box for an ordinary explanation', () => {
    const ui = fakeUIWithKind();
    createQuestionCard({ ui, esc, responseSignals: createResponseSignals() }).showExplanation('explain', 'A plain explanation of the idea.', {});
    expect(ui.root.querySelector('.sra-q-everyday')).toBeNull();
  });
});

describe('showExplanation() for a question to think about', () => {
  it('marks no key words and says only that AI wrote it', () => {
    const ui = fakeUIWithKind();
    createQuestionCard({ ui, esc, responseSignals: createResponseSignals() }).showExplanation('explain', 'Before you read on: what do you expect when similar goods are on sale?', { isPrompt: true });
    expect(ui.root.querySelector('.sra-explain-text').children).toHaveLength(0);
    expect(ui.root.querySelector('.sra-q-about').textContent).toBe('Written by AI');
    expect(ui.root.querySelector('textarea')).toBeNull();
  });

  it('gives a box to write in, hands the words back once the reader goes on, and an empty box hands back nothing', () => {
    for (const [typed, times] of [['  Buyers pick the cheaper one. ', 1], ['   ', 0]]) {
      const ui = fakeUIWithKind();
      const onDone = vi.fn();
      createQuestionCard({ ui, esc, responseSignals: createResponseSignals() }).showExplanation('explain', 'What do you expect?', { isPrompt: true, write: { onDone } });
      ui.root.querySelector('textarea').value = typed;
      expect(ui.root.querySelector('.sra-q-skip').textContent).toBe('Read on');
      ui.root.querySelector('.sra-q-skip').click();
      expect(onDone).toHaveBeenCalledTimes(times);
      if (times) expect(onDone).toHaveBeenCalledWith('Buyers pick the cheaper one.');
    }
  });

  it('shows the reader their own words as text, without an AI label', () => {
    const ui = fakeUIWithKind();
    createQuestionCard({ ui, esc, responseSignals: createResponseSignals() }).showExplanation('explain', 'You expected: “<b>x</b>”.', { isPrompt: true, ownWords: true });
    expect(ui.root.querySelector('.sra-explain-text').textContent).toContain('<b>x</b>');
    expect(ui.root.querySelector('[data-ai-generated]')).toBeNull();
    expect(ui.root.textContent).not.toContain('Written by AI');
  });
});

describe('what made you pick that one: asked only when the reader was sure and wrong', () => {
  const make = (over = {}) => {
    const ui = fakeUI();
    const onAnswered = vi.fn(); const onReason = vi.fn();
    const fetchExplanation = vi.fn(async () => 'The longer explanation.');
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered, onReason, onDismissed: () => {}, fetchExplanation, ...over });
    const missSure = () => { card.show(QUESTION); pick(ui.root, 1); rateOnly(ui.root, 'high'); };
    return { ui, card, onAnswered, onReason, fetchExplanation, missSure };
  };
  const tap = (ui, r) => ui.root.querySelector(`[data-reason="${r}"]`).click();

  it('records the answer first, and does not say which option is right until the reader goes on', () => {
    const { ui, onAnswered, fetchExplanation, missSure } = make();
    missSure();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(ui.root.querySelector('.sra-q-correct')).toBeNull();
    expect(fetchExplanation).not.toHaveBeenCalled(); // no model call is spent while asking
    ui.root.querySelector('.sra-q-say-show').click();
    expect(ui.root.querySelector('.sra-q-correct')).toBeTruthy();
  });

  it('the reason picks the help: a misreading needs no model at all, a mix-up gets the side-by-side', async () => {
    let m = make(); m.missSure(); tap(m.ui, 'misread');
    expect(m.fetchExplanation).not.toHaveBeenCalled();
    expect(m.ui.root.querySelector('.sra-q-span')).toBeTruthy();
    expect(m.onReason.mock.calls[0][1]).toBe('misread');
    m = make(); m.missSure(); tap(m.ui, 'mixed');
    expect(m.fetchExplanation.mock.calls[0][1]).toEqual({ style: 'contrast' });
    m = make(); m.missSure(); m.ui.root.querySelector('.sra-q-say-show').click();
    expect(m.onReason).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(m.ui.root.textContent).toContain('Written by AI'));
  });

  it('is not asked when the reader was unsure, guessing, right, or in a quick check', () => {
    for (const [index, conf, context] of [[1, 'low', {}], [1, null, {}], [1, 'guess', {}], [0, 'high', {}], [1, undefined, { carousel: { index: 0, total: 1, onNext: () => {}, onStop: () => {} } }]]) {
      const { ui, card } = make();
      card.show(QUESTION, context);
      pick(ui.root, index);
      if (conf !== undefined) rateOnly(ui.root, conf);
      expect(ui.root.querySelector('.sra-q-say')).toBeNull();
    }
  });

  it('is asked at most twice on a page', () => {
    const { ui, missSure } = make();
    missSure(); tap(ui, 'before'); missSure(); tap(ui, 'before'); missSure();
    expect(ui.root.querySelector('.sra-q-say')).toBeNull();
    ui.root.querySelector('.sra-q-say-show').click();
    expect(ui.root.querySelector('.sra-q-correct')).toBeTruthy();
  });
});

describe('an explanation written by a person', () => {
  const SOURCE = { id: 's1', type: 'wikipedia', title: 'Osmosis', body: 'Water moves <b>across</b> a membrane.', url: 'https://en.wikipedia.org/wiki/Osmosis', sourceName: 'Wikipedia', license: 'CC BY-SA 4.0', checkedOn: '2026-12-20' };
  const make = () => { const ui = fakeUI(); return { ui, card: createQuestionCard({ ui, esc, responseSignals: createResponseSignals() }) }; };

  it('names the source, its licence and the date, and opens the page without saying where the reader came from', () => {
    const { ui, card } = make();
    expect(card.showSource(SOURCE)).toBe(true);
    expect(ui.root.textContent).toContain('Open Wikipedia');
    expect(ui.root.textContent).toContain('CC BY-SA 4.0');
    expect(ui.root.textContent).toMatch(/Chosen by your instructor on Dec 20, 2026/);
    expect(ui.root.querySelector('.sra-source-body').querySelector('b')).toBeNull();
    const a = ui.root.querySelector('a');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.target).toBe('_blank');
  });

  it('shows the site icon only as image data, never as an address on that site', () => {
    const { ui, card } = make();
    card.showSource({ ...SOURCE, icon: 'data:image/png;base64,AAAA' });
    expect(ui.root.querySelector('.sra-source-icon').src).toMatch(/^data:image/);
  });

  it('an instructor\'s own words say so and need no link', () => {
    const { ui, card } = make();
    card.showSource({ id: 's2', type: 'own_words', title: '', body: 'Think of a queue.', url: null, sourceName: 'Your instructor', license: '', checkedOn: null });
    expect(ui.root.textContent).toContain('From your instructor');
    expect(ui.root.querySelector('a')).toBeNull();
    expect(card.showSource({ id: 's3', type: 'link', body: '', url: null })).toBe(false);
  });
});

describe('look again: a second try before the answer', () => {
  const make = (over = {}) => {
    const ui = fakeUI();
    const onAnswered = vi.fn(); const onDismissed = vi.fn(); const onUnclear = vi.fn();
    const fetchExplanation = vi.fn(async () => 'The longer explanation.');
    const card = createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered, onDismissed, onUnclear, fetchExplanation, ...over });
    return { ui, card, onAnswered, onDismissed, onUnclear, fetchExplanation };
  };
  const miss = (m, q = QUESTION, ctx) => { m.card.show(q, ctx); pick(m.ui.root, 1); rateOnly(m.ui.root, 'low'); };

  it('gives nothing away until asked, then brings the sentence; a right second pick is not recorded and needs no model', () => {
    const m = make(); miss(m);
    const { root } = m.ui;
    expect(root.querySelector('.sra-q-correct')).toBeNull();
    expect(root.querySelector('.sra-q-span')).toBeNull();
    root.querySelector('.sra-q-again').click();
    expect(root.querySelector('.sra-q-span').textContent).toContain(QUESTION.span);
    expect(root.querySelector('.sra-q-correct')).toBeNull();
    pick(root, 0);
    expect(root.querySelector('.sra-q-result-correct').textContent).toContain("That's it.");
    // It may have been a guess between what was left, so the question's own explanation follows.
    expect(root.querySelector('.sra-q-result-correct').textContent).toContain(QUESTION.explanation);
    expect(root.querySelector('.sra-q-result-correct').textContent).toContain('Written by AI');
    expect(root.querySelector('.sra-q-retry').textContent).not.toContain('Pick again');
    expect(m.onAnswered).toHaveBeenCalledTimes(1);
    expect(m.onAnswered.mock.calls[0][0].correct).toBe(false); // the first answer stands
    expect(m.fetchExplanation).not.toHaveBeenCalled();
  });

  it('does not say AI wrote an explanation the instructor wrote', () => {
    const m = make(); miss(m, { ...QUESTION, byInstructor: true });
    m.ui.root.querySelector('.sra-q-again').click();
    pick(m.ui.root, 0);
    expect(m.ui.root.querySelector('.sra-q-result-correct').textContent).not.toContain('Written by AI');
  });

  it('asks for an explanation after a right second pick only when the question has none of its own', () => {
    const m = make(); miss(m, { ...QUESTION, explanation: '' });
    m.ui.root.querySelector('.sra-q-again').click();
    pick(m.ui.root, 0);
    expect(m.fetchExplanation).toHaveBeenCalledTimes(1);
  });

  it('shows the answer and the explanation after a second miss, or at once with "Just show me"', () => {
    let m = make(); miss(m);
    m.ui.root.querySelector('.sra-q-again').click();
    pick(m.ui.root, 1); // the first wrong pick stays closed
    expect(m.ui.root.querySelector('.sra-q-correct')).toBeNull();
    pick(m.ui.root, 2);
    expect(m.ui.root.querySelector('.sra-q-correct').dataset.index).toBe('0');
    expect(m.fetchExplanation).toHaveBeenCalledTimes(1);
    expect(m.onAnswered).toHaveBeenCalledTimes(1);
    m = make(); miss(m);
    m.ui.root.querySelector('.sra-q-say-show').click();
    expect(m.ui.root.querySelector('.sra-q-correct')).toBeTruthy();
  });

  it('is not offered when the sentence is the answer itself, or in a quick check', () => {
    let m = make(); miss(m, { ...QUESTION, q: 'The link is _____ in the data.' });
    expect(m.ui.root.querySelector('.sra-q-again')).toBeNull();
    m = make(); m.card.show(QUESTION, { carousel: { index: 0, total: 1, onNext: () => {}, onStop: () => {} } });
    pick(m.ui.root, 1);
    expect(m.ui.root.querySelector('.sra-q-again')).toBeNull();
    expect(m.ui.root.querySelector('.sra-q-correct')).toBeTruthy();
  });

  it('an unclear question is not an answer, not a miss and not a dismissal', () => {
    const m = make(); m.card.show(QUESTION);
    m.ui.root.querySelector('.sra-q-unclear').click();
    expect(m.onUnclear.mock.calls[0][0]).toBe(QUESTION);
    expect(m.onAnswered).not.toHaveBeenCalled();
    expect(m.onDismissed).not.toHaveBeenCalled();
    expect(m.ui.root.textContent).toContain("This one won't count.");
    expect(m.ui.root.querySelector('.sra-q-options')).toBeNull();
    m.card.show(QUESTION); pick(m.ui.root, 0); rateOnly(m.ui.root, null);
    expect(m.ui.root.querySelector('.sra-q-unclear')).toBeNull(); // answered: too late to say so
  });
});

describe('a question that joins two parts of a reading', () => {
  it('shows both sentences after a wrong answer, the earlier one first', () => {
    const ui = fakeUI();
    createQuestionCard({ ui, esc, responseSignals: createResponseSignals(), onAnswered: () => {}, onDismissed: () => {} })
      .show({ ...QUESTION, span: 'The later sentence of the reading.', spanBefore: 'The <b>earlier</b> sentence of the reading.' });
    ui.root.querySelector('.sra-q-dontknow').click();
    const spans = [...ui.root.querySelectorAll('.sra-q-span')].map((x) => x.textContent);
    expect(spans).toEqual(['“The <b>earlier</b> sentence of the reading.”', '“The later sentence of the reading.”']);
  });
});
