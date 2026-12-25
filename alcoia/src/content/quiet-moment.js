/* quiet-moment.js: is the reader in the middle of doing something?
 *
 * The policy decides WHETHER a card is worth showing. This decides the moment. A card that is ready while someone is
 * typing a note, dragging out a selection or still scrolling lands on top of what they are doing, and closing it is the
 * natural reaction whatever it says. So an automatic card waits for a pause. If none comes within MAX_WAIT_MS it is
 * dropped: nothing is shown, no interruption is spent, and what the detection saw has already been reported.
 *
 * A card the reader asked for never waits. Only that something happened is noted, never what. Nothing leaves the page.
 * The times are provisional.
 */
export const QUIET = Object.freeze({
  TYPING_MS: 3000,     // since the last key in a text field
  SELECTING_MS: 2500,  // since the selection last changed (after that, a selection left standing is not activity)
  PRESSED_MS: 6000,    // since a press with no release (a release outside the window is never heard)
  SCROLLING_MS: 700,   // since the page last moved
  MAX_WAIT_MS: 8000,
  STEP_MS: 250,
});

const editable = (el) => !!el && (el.isContentEditable === true || /^(input|textarea|select)$/i.test(el.tagName || ''));

export function createQuietMoment(opts = {}) {
  const now = opts.now || (() => Date.now());
  const wait = opts.wait || ((ms) => new Promise((r) => { setTimeout(r, ms); }));
  let typedAt = -Infinity;
  let selectedAt = -Infinity;
  let scrolledAt = -Infinity;
  let pressedAt = -Infinity;

  function busy() {
    const t = now();
    return t - pressedAt < QUIET.PRESSED_MS || t - typedAt < QUIET.TYPING_MS || t - selectedAt < QUIET.SELECTING_MS || t - scrolledAt < QUIET.SCROLLING_MS;
  }

  return {
    // An event from the page. `target` is only looked at to tell a text field from the page (inside a shadow root too).
    note(kind, target) {
      if (kind === 'key') { if (editable(target)) typedAt = now(); }
      else if (kind === 'selection') selectedAt = now();
      else if (kind === 'scroll') scrolledAt = now();
      else if (kind === 'press') pressedAt = now();
      else if (kind === 'release') pressedAt = -Infinity;
    },
    busy,
    /* Resolves true at the first pause, false when none came in time. */
    async wait() {
      for (let waited = 0; busy(); waited += QUIET.STEP_MS) {
        if (waited >= QUIET.MAX_WAIT_MS) return false;
        await wait(QUIET.STEP_MS);
      }
      return true;
    },
  };
}
