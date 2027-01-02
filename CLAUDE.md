# CLAUDE.md

## First rule

**Never let the AI do the thinking that the user should be doing.** Before building anything, ask what the person would have worked out on their own, and leave that part to them: their answer before ours, their example before ours, their link between two ideas before ours.

## 14 November 2026: "I know this", then-and-now line, detector counters
- The question card has an "I know this" button (only when the host passes `onKnown`): it leaves without a dismissal and without credit, and logs `flag_known` locally. 3 or 4 options are accepted (the stored bank has three).
- The outcome reply's `thenAndNow` shows one muted line under the card (`then.line`, all 12 languages, no motion).
- Answered detector-triggered cards and probes add `flag_wrong / flag_right_sure / probe_wrong / probe_right_sure` to the pool (by state and basis) and the local log. Not accuracy.
- Response table, overload row: an overloaded reader (substate `overload`) gets a shorter, plainer explanation (summarize mode `simplify`) instead of a question, only when their own evidence has not already chosen a response. Not built: the fork row (the `unclear` two-button strip) and help requests.
- Alt+M marks the paragraph you are on as hard: no card, a short status line, and the paragraph is weighted up for the end-of-session check (same path struggles use). Counted locally as `marked`. No touch control yet.

## 15 November 2026: cards back off when turned away, "how often" beta question
- Within one reading (page), the policy has two steps (`intervention-policy.js`, `recordDismissal` / `recordSnooze` return `'reduced'` or `'stopped'`). Fewer cards: after 3 closes without an answer on the page, the raised dismissal bar, or a snooze; the gap between automatic cards doubles and a question needs the raised confidence. No more cards: any further close or snooze; no automatic card of any kind (nor the end-of-reading quiz offer) on that page; reader-initiated help still works; `reset()` starts over. The reader gets a status line (`cards.reduced` / `cards.stopped`, 12 languages). Reading signals the class view uses are unaffected (struggle outcomes are reported before the policy is asked; smooth rows come from paragraph reads). Placeholders: 3, x2.
- BETA-FEEDBACK: the end-of-reading beta card first asks "How often did Alcoia interrupt you on this page?" (Too often / About right / Not often enough), sent as `interruptions` with counts only (cards shown, closed, snoozes, quiet stage), then the existing "bad time" question.

## 19 November 2026: challenge questions for readers who are doing well, "check it against the text"
- The challenge level (adversarial: a counterexample or a critic's objection to one of the author's claims, answered in the reader's own words, never graded) was reachable only after systematic overconfidence, so almost nobody saw it. Now also, once per session (`epistemic-engine.js`, `nextLevel`), after a correct scenario or free-recall answer about a paragraph that ARGUES for a position. Factual paragraphs (definitions, procedures, reference and how-to text, anatomy, maths) keep the old ladder exactly. It replaces the next question, never adds one. `argument-cues.js` (`hasArgumentCues`, English stance words only, plain modal verbs like "should"/"must" deliberately not counted; other languages keep the old ladder) sets `identity.argues` in `host.js computeIdentity`. Still never after a wrong or inconclusive answer; Teaching Intent depth `recall` still caps it.
- Explanation and repair cards end with one muted line, `card.checkText` (12 languages): "Check it against the text: does the passage say the same?"
- The server now tells explanations to present opinions as the author's view (alcoiaServer `ATTRIBUTION_RULE`).
- Not verified in a browser or with real readers.

## 20 November 2026: scrolling boxes (orchestrator `scrollRoot`)
`createOrchestrator` takes an optional `scrollRoot`, a function returning the element that scrolls instead of the window (or null). The scroll listener is now a capture listener on the document that accepts the window or that one element and ignores every other scrolling element, so pages without the option behave as before. Why: the workspace's full-screen Word and PDF view makes the reading area a fixed scrolling box, so the window never scrolls and never fires `scroll`; the active paragraph then only moved on the 5 s idle tick and scroll speed read 0. The workspace must pass `scrollRoot: () => (document.documentElement.classList.contains('is-fullscreen') ? document.querySelector('.annotator') : null)` in `detection/boot.js` (not done in this repo). The reading line itself (40% of `window.innerHeight`) is unchanged: it is measured against the whole window, not the visible document area. Verified by unit tests (a scroll in the named box moves the active paragraph; another box and the no-option case are ignored; the box test fails without the capture phase). Not verified in a browser.

## 20 November 2026: PowerPoint closed for the beta
Owner decision: slide decks already explain a lot, so how Alcoia should help on them is worked out during the beta. A
local `.pptx` is no longer opened in alcoia's viewer (`background.js`: `isLocalPptx = false`, the old test kept in a
comment); the browser handles it. The settings toggle reads "Open local PDF files in alcoia" and the upgrade page lists
"PDF files". The PowerPoint viewer, handler and assigned decks already uploaded are untouched (the server refuses new
deck uploads). Copy tests updated.

## 22 November 2026: more than one card per paragraph, and a self-report is always answered
- **Up to 3 automatic cards on one paragraph** (`MAX_CARDS_PER_PARAGRAPH`, `intervention-policy.js`; `seenParagraphs` is now a count). It was one. A reader can need help on the same passage more than once. The gap between cards (3 minutes), the open-card check and every other limit still apply, and the question comes first as before: a later card is a retrieval at the learner's level unless their evidence already says explain or repair. The pretest, retention and content-trigger paths still treat a paragraph that has had any card as taken.
- **A later card is a different kind of help** (`host.js` `paragraphHelp`, `explanation-style.js`): the layouts already used on this paragraph, and one that failed a transfer check, are avoided while another is left; a connection note ("relate") is not repeated; a learner with no profile (signed out, memory off) gets a layout from the closed list on the second card, the first stays the ordinary prompt. When every layout with results has been used, one with no results yet is tried.
- **A self-report overrides the limits on automatic cards** (the decision carries `selfReported: true`): the 3-minute gap, "fewer cards" and "no more cards" stages, the dismissal and wrong-answer back-offs, a card kind the learner usually turns away, the per-paragraph cap, and a learner estimate that says a question would add nothing. What still holds: one card on screen at a time, and the server's rate limits. A card the reader asked for does not start the gap before the next automatic card and does not count toward the paragraph cap. What kind of help it gets (question, explain, repair, simplify) is decided as for any card.
- The session cap (`SESSION_CAP_ENABLED`) is off, as before.
- Verified: extension suite (2049 passed), new policy tests for each override and for the cap, a host test for a different style on a repeat (fails without the paragraph memory). Not verified: in a browser, with a real reader over several cards. Thresholds (3 cards, same gap) are provisional.

## 25 November 2026: repair by kind of difficulty
- A later card on the same paragraph prefers a layout that fits why the reader needs help: after "I don't know" (`said_dont_know` estimate) the explanation uses a worked-example layout (`example_first`, then `step_by_step`) unless already used on that paragraph (`chooseStyle` `prefer`). Misconception labels already steer the wording through the server. Verified by unit and host tests only.

## 25 November 2026: plainer wording on later cards
The second explanation or repair card on a paragraph asks the server for `plainness: 'plain'` (everyday words, short sentences, jargon explained) and the third for `'basic'` (no jargon, smallest steps, one daily-life example). The first card is unchanged. Counted per paragraph in `host.js` (`#n` entries in `paragraphHelp`). Verified by host tests only; not against a real model.

## 26 November 2026: completion notice on the join screen
When a class lets the instructor see completion (`completionVisible` from the invite preview or the LTI launch), the join screen shows an extra paragraph (`#disclosureCompletion`) and joins with `acknowledgedCompletion: true` (`acceptInvite`, `acknowledgeLtiDisclosure` take `{ acknowledgedCompletion }`; the field is sent only then). The server refuses a join or LTI ack without it (`completion_notice_required`). background.js keeps `completionVisible` in the pending LTI launch. Tests in `tests/invites.test.js`; not checked in a browser or with a real Canvas/Moodle launch.

## 2 December 2026: reading receipts removed
Owner decision: completion is in the console already and receipts carried the most individual detail we had. Gone from the extension: `content/receipt.js`, the Alt+I shortcut, the `showReceipt` message, the Settings Receipt button, the receipt styles, the upgrade page and join screen copy, and their tests. The server's receipt routes are closed by default (`FEATURE_RECEIPTS`). Lint clean, 2022 tests pass; not checked in a browser.

## 4 December 2026: scheduled checks have their own back-off
The smooth-reading carousel probe and the return check are not detection, so they no longer share the detector's "fewer cards / no more cards" state. `intervention-policy.js` keeps a separate run (`checkConsecutive`, `checkDismissals`, `checkStage`) with the same two steps and placeholder numbers, fed by `recordCheckDismissal()` when a closed card is a `probe` or `return_check` (`host.js` `onDismissed`); answering a check resets only that run (`recordAnswered(correct, { check: true })`). Detector closes no longer stop checks and closed checks no longer reduce detector cards. Still shared: one card on screen, the gap since the last card, snooze (a snooze that reaches "no more cards" sets `snoozeStopped` and stops both), assistant off. The end-of-reading quiz offer follows the checks' state, not the detector's. New toasts `checks.reduced` / `checks.stopped` (12 languages). The beta "how often" counts still report the detector's stage only (the server's list is closed). Tests: `tests/intervention-policy-checks-lane.test.js`. Not checked in a browser.

## 5 December 2026: everyday examples behind a switch
A new way of explaining, `connection` (`shared/explanation-style.js`): the explanation stays on the passage and one everyday situation the passage's idea explains comes after it. The server checks the example (does the idea explain it, does it add a fact to take on trust) and labels it; the card shows it in its own box under "An everyday example, not from your reading" (`card.everyday`, 12 languages; `.sra-q-everyday`). Two switches, both off: `ALCOIA_CONFIG.CONNECTION_EXAMPLES` here (with it off `chooseStyle` never picks the style, even when the learner's profile ranks it first) and `FEATURE_CONNECTION_EXAMPLES` on the server. A beta trial, not a default. Tests: `tests/connection-style.test.js`, the everyday-example block in `tests/question-card.test.js`; suite 2052 pass, lint clean. Not checked in a browser or against a real model.

## 23 December 2026: help cards in the shared identity
Styles only, plus one behaviour. `styles/overlay.css` tokens and rules follow `alcoiaWeb/docs/design-identity.md`: white card, lilac edge, petal strip along the top (drag, pin, close live in it and no longer sit on the question text), Atkinson Hyperlegible Next for everything Alcoia says and Literata only for the cited sentence. Plus Jakarta Sans is no longer shipped. Dark values are in `ui-controller.js` `applyDarkMode`. The popup and other extension pages changed font only.
`keepWhole` (`ui-controller.js`): a card that grows (confidence step, verdict, explanation) scrolls what was added into view, never past the verdict, and moves up if it would leave the window. Suite 2052 pass; checked in Chromium through the workspace, not in the extension itself or on a real web page.

Same day, owner decision: a right answer is green (`--alc-right`) and a wrong one red (`--alc-miss`), with a tick or a cross as well; both have dark values in `applyDarkMode`. Other options and the explanation stay neutral.

## 24 December 2026: "say it first", and explanations written by people
- **What made you pick that one?** (`question-card.js` `askWhy`): only after a wrong multiple-choice answer the reader was SURE of, at most twice a page, and not again after two passes. Three taps: I mixed up two ideas (then the side-by-side explanation, style `contrast`), It is what I already thought (the explanation aimed at that belief), I misread the text (the cited sentence, and NO model call at all). It never adds a call: the explanation is requested only after the tap. In an assigned reading the word goes to `POST .../outcomes/reason`; the class view may say the main reason. This replaced a typed line within a day.
- **Explanations from people** (`shared/sources.js`, `showSource`, `host.js` `nextSource` / `showSourceCard`): assigned readings only, and only what the instructor added (`GET .../sources/for/:unitId?kind=hard|wrong_idea`). It is the last step of the ladder: the third help on a paragraph, a "Not really" tap on an alcoia explanation, or when no explanation could be made. The card names the source, its licence and the day the instructor chose it; the link opens with `noopener noreferrer`, https only. The site's icon comes from our server as image data (`safeIcon`), so the site is never contacted before the reader opens it. Each source shows once per page load. Counted anonymously by type (`source_shown` / `opened` / `helped` / `not_helped`). "Did this help?" is now also asked when a source is waiting, even with no learned style.
- Eight new strings in 12 languages, not reviewed by native speakers. Not checked inside the extension on a real web page.
- **AI is labelled** (EU AI Act article 50, in force since 2 August 2026): "Written by AI ..." under every explanation (`card.byAi`, `card.checkText`) and `data-ai-generated` on its element. Do not remove either.
- **No longer collected:** scroll-motion summaries and "opened an explanation of an equation" events. Nothing used them.

## 25 December 2026: struggles belong to the right paragraph, and cards wait for a pause
- **Which paragraph.** A slow paragraph is only known once the reader has left it, so `onStruggle`, the card, the learner estimate and the paragraph number used to be about the NEXT one. The orchestrator now uses the element the signal carries (`signalEl`), and falls back to the active paragraph for a self-report.
- **When it ends.** Nothing ever ended a struggle, so after one hard paragraph the rest of the page stayed `struggling`: no smooth-reading rows, no quick checks, and further hard paragraphs were swallowed as "no change". `settleAfter` ends it when another paragraph is read without trouble (20 words or more, not scrolled past), and the engine reports the same state on a different paragraph.
- **Wrong answers** are about the question's own paragraph. They are no longer filed as a struggle on the paragraph in view, open no second card, and no longer stop a run of quick checks.
- **Help before checks.** `onParagraphRead` now runs after the signals of the same moment, so a quick check cannot take the place of a help card, and a hard paragraph is not first sent as read without trouble.
- **A small scroll back** (150 px in 4 s) is not a struggle on its own. It only confirms a slow paragraph (`slow_then_scrolled_back`).
- **What can be timed:** paragraphs of 40 to 69 words (they never were), readers who page through a PDF, and full screen in the workspace (`onScroll(y, getBlocks)`).
- **The moment** (`quiet-moment.js`, `goodMoment` in `host.js`): an automatic card waits while the reader types, selects or scrolls, and is dropped after 8 seconds without a pause. Dropping spends nothing, and what was detected has already been reported. A card the reader asked for never waits.
- Times are first guesses. `tests/struggle-attribution.test.js` failed on the old code in 9 of 10 cases. More struggles now reach the class view than before, and on the right paragraphs, so do not compare its figures with earlier ones.

## 25 December 2026: marks in the margin, quick checks by section, and the plant
- **Sure gets a card, unsure gets a mark** (`content/sure.js`, `content/margin-marks.js`, `addMark` / `openMark` in `host.js`). Unsure: one slow paragraph, one re-read, a slow paragraph with only a small scroll up, or a pace compared with a general speed. A small pollen "?" stands beside the paragraph and nothing is sent, as hard or as easy, until the reader opens it. Opening it counts the paragraph as difficulty and brings an explanation through the same path as any help the reader asks for. A sure struggle whose card would come too soon (the 3-minute gap, a card already open, no pause, a slow server) also leaves a mark, already counted (`reported`). At most 12, one per paragraph, none when cards are off, snoozed, or stopped on the page. The first one ever says what it is (`sra_mark_explained`).
- Fewer struggles reach the class view than on the morning of the same day: a "maybe" is no longer reported unless the student says so.
- **Quick checks** (assigned readings): 500 words after the last card, or at a section end when that comes first and at least 150 words were read (`sectionEnded` in the orchestrator: a heading between the two paragraphs; never true in a PDF). About one question per 500 words read, up to three, so checks come twice as often without twice the questions.
- **The plant** (`shared/plants.js`, `noteAfterAnswer` in `host.js`): under an answered card, one line says what it did for that idea ("Price elasticity grew: Seed to Sprout."). The server decides (`alcoiaServer/src/knowledgeState/growth.js`). Only answers given alone count. Nothing is said after a wrong answer, and a plant never shrinks. No number, no celebration. New strings in 12 languages, not reviewed by native speakers.
- Checked by tests and in Chromium through the workspace; not in the extension on a real web page.

## 25 December 2026: an explanation starts from what the reader already knows
The server's estimates may carry `heldIdea` / `prerequisiteIdea` with a name, and since today the evidence can come from another reading. `handleExplainOrRepair` sends it with the request (it is part of both caches' keys, so it never replaces the ordinary explanation) and the card opens with one line: "Starts from price elasticity, which you answered well before" or "Starts with ..., which this part builds on" (`card.startsKnown`, `card.startsFirst`, 12 languages, not reviewed by native speakers). A paragraph with such an idea gets this instead of the `relate` card. Not checked on a real web page or with a real model.

## 26 December 2026: security pass
- The background worker's two relays (`proxyFetch`, `summarize`/`apiPost`) reach `BACKEND_ORIGIN` only (and `localhost` in an unpacked copy), and `openTab` opens web, file and extension addresses only. A new relayed address on another host will be refused with `address_not_allowed`.
- The PDF and PowerPoint viewer pages can be opened by any site with any `src`, so they open only http, https, file and blob addresses and escape error messages before showing them.
Tests: `tests/background-sensitive.test.js`. Not checked inside a built extension on a real page.

## 26 December 2026: answers are reported under the question's own id
Every answer given on a card was reported with a made-up `question_id` (`q-` and the first words of the cited sentence). The server's column is a uuid, so it refused every one, silently: no answer from a card had ever reached the class view, learner memory or the plants on a real server. Mocked tests accepted anything. `questionIdOf` (`question-card.js`) now uses the id the server gave the question, and makes one for a question without. Found by running the workspace against a real server and Postgres; run that again after changing what an outcome carries. Also: a prediction prompt (`isPrompt`) marks no key words and does not ask whether the passage says the same.

## 26 December 2026 (later): help first when asked, a box on predictions, shorter words
- **"I'm stuck" gets an explanation first** (`intervention-policy.js`), a repair when their last answer there was wrong. Cards alcoia shows on its own, reviews and quick checks still ask first. ("Lost focus" only points back to the paragraph, as before.)
- **When the AI is down** a reader who asked gets, in this order: an explanation a person wrote for the passage, a stored question about it with its stored explanation (`bankOnly`, no model), then one line saying help is not available. A card alcoia would have shown on its own stays silent. No page is looked up automatically: nobody would have checked it.
- **"Before you read on" has a box** (optional). The words stay in the tab, are never sent or graded, and come back once after the paragraph that settles it ("You expected: ... Do you still think so?").
- **AI text says "Written by AI" and nothing more.** The line asking the reader to check it against the text is gone from every card; joining a class already says AI can be wrong. Keep the label. Card copy stays to what the reader needs: no reasons, no reassurance. New strings in 12 languages, not reviewed by native speakers.

## 26 December 2026 (evening): memory cues instead of counted words, and a question that can be answered
- **Marked phrases are picked by the model that writes the explanation**, in the same call (alcoiaServer `src/ai/cues.js`): one to three short phrases that would bring the idea back ("depends on where you start"), never a single word. They arrive beside the text as `cues` (marked on the card), `variantCues` (one list per version) and `passageCues` (marked in the paragraph, checked by the server to be in it); a question carries `cues` for its explanation. `keyword-highlight.js` keeps them by explanation text. **With none, nothing is marked.** Do not bring back word counting: it found "percentage". This replaces what older notes say about how key words are chosen.
- `markKeyTerms` marks a phrase across bold or italic text; one click removes all of it.
- "You expected: ... Do you still think so?" has two answers (Yes, Not any more). Either one shows the reading's own sentence (`says` on a prediction), with no verdict; nothing is kept or sent. The new string is in 12 languages, not reviewed by native speakers.
- Whether the real model picks good phrases is unmeasured.

## 26 December 2026 (night): look again, and an unclear question
- **A second try before the answer** (`question-card.js` `offerSecondTry`): after a wrong multiple-choice pick the card says "Not quite." and offers "Look again" (the cited sentence, and one more pick among what is left) or "Just show me". The first answer is already recorded and stands; the second pick is never sent and earns nothing. A right second pick may have been a guess between what was left, so the question's own explanation follows it (normally no model call). After any miss the paragraph counts as helped for the rest of the session, so a later right answer there is not an unaided one. Not in a quick check, not for a gap to fill (the sentence is the answer), and not on top of "What made you pick that one?".
- **"This question is unclear"** (`onUnclear`): not an answer, a miss or a dismissal. BETA-FEEDBACK `unclear_question`, with the question's id in an assigned reading only, and only while the reader's beta questions are on.
- New strings in 12 languages, not reviewed by native speakers.

## 26 December 2026 (night, later): no question twice, and another way of explaining
- **No question twice** (`shared/asked-questions.js`): the ids of questions that reached the screen are kept on the device, one list per assigned reading or per passage, and sent as `seen` with the next request for that list only. The server answers with others (its CLAUDE.md, same date); an old server's repeats are dropped here. With nothing new left there is no card. `askedElsewhere` (createHost) adds questions the workspace asked outside the cards.
- **"Not really" explains it again** (`makeExplanation`): a layout this paragraph has not had, in plainer words, at most three explanations a paragraph. The first card stays with "Trying another way..." until the next is there. An explanation from a person still comes first when there is one. "Did this help?" is now asked whenever another way is left.
- Two new strings in 12 languages, not reviewed by native speakers.

## 26 December 2026 (class simulation): what students leave open, and an earlier hand on hard text
Eight stand-in students read one text through the workspace. What they did changed this code.
- **Parts left open** (`shared/left-open.js`, device only, never sent): help closed without "Yes", "I don't know", a miss, a skipped question, a slow or rushed paragraph. Nothing interrupts at that moment. The host page lists them at the end of the reading (`leftOpen`), can ask one question about a part (`askAbout`) or go back to it (`offerHelpAt`). An explanation closed without "Yes" also puts the "?" mark back beside its paragraph. How long someone looked is never said back to them.
- **Slow reading shows from the first paragraphs** (`comprehension-monitor.js`, `EARLY_SLOW_*`), on a weak basis: it leaves a mark, it does not open a card. Time spent on a card, on the page's own questions or outside the text is taken off the paragraph (`notReading`).
- **An answered card left open no longer blocks everything after it** (`markAnswered`, 20 s). Two cards could arrive together (a prediction and a quick check); not any more. `readerBusy` lets the page say "not now" (its own questions, the end of the reading).
- **Quick checks ask about common wrong beliefs first** (`held` on a stored question, set by the server): the run looks at up to three more stored questions than it shows. Asking what a reader already had right taught them nothing.
- The plant under an answered card is the small line icon (`shared/plants.js`); the drawings are only for above and below a reading, in the workspace (owner). The "Stuck here? Click for help." note now gives help when clicked.
Thresholds are first guesses. Seen in Chromium through the workspace; not in the extension on a real page.
Second round, same day, after a second group of readers:
- **"Not convinced"** is a fourth answer beside "I'm stuck", "Too much" and "Lost focus" (`reportSelfStateAt(node, subtype, words)`). It explains the sentence the reader pointed at from what the passage gives as its reason, or says plainly that it gives none (server flag `doubted`). Help on selected words is about those words, in plain words from the first card.
- **Nothing arrives on top of an explanation in use** (`hasExplanationInUse`, 45 s). A quick check needs 30 s of real reading first (`PROBE_MIN_READING_MS`). A skimmed paragraph no longer triggers "Before you read on".
- A wrong answer always shows which option was right. A right answer the reader was unsure of, or guessed, gets its explanation too.

## 26 December 2026: the question ladder belongs to the idea
Most readers answer one question and read on, so the harder questions on a paragraph were almost never met. Now an answer sets where the ladder starts on the next paragraph about the same idea (`ideaStart` in `host.js`, from `ideaLevels` on the outcome and estimates replies; the server decides, `alcoiaServer/src/learnerModel/ideaLevel.js`). Up after a right answer given alone, back to choices after a miss or help. The reader's own answers on a paragraph this session still come first. Quick checks stay multiple choice.
**"Show me choices"** on a typed question turns it into the same question with its options: a way down without leaving. The answer then counts as a pick, and it is not a miss or a dismissal. New string in 12 languages, not reviewed by native speakers.

## 26 December 2026: typed first (owner)
Recalling is what makes an idea stay, and with choices in view nobody types. This replaces "Show me choices is always there".
- A typed card shows no choices. **"I don't know" brings the same question with its choices**, and the answer then counts as a pick. A reader who closed two typed cards in a row untried gets "Show me choices" straight away, until they try one.
- **Every second quick check is typed, starting with the first** (`runProbeCarousel`), and so is one about an idea already picked right. Never on something shaky, never a question about a common wrong belief (its wrong choices are the point) unless the idea has climbed, and only a stored question the server marks `open` (it makes sense without its choices). No cap per reading. No "how sure" step in a quick check. Each typed check is one model call, where a pick costs none.

## 30 December 2026: "Suppose Sam answers ..."
A typed quick check can give one of the question's own wrong choices as the answer of someone made up, and ask what the reader would tell Sam (`samSays`, `runProbeCarousel`): the reader has to catch the mistake and say what is true. Always when the question is about a common wrong belief (`held`, which used to stay a pick), otherwise every other typed check. No model call to make it; the check sends the wrong answer as `claim`, so agreeing with Sam is a miss and "Sam is wrong" alone is undecided. It counts as recall like any typed answer.
- The card always says "Suppose", and the original question stays above, so nobody takes it for the reading's claim. "I don't know" brings the choices without Sam.
- Two new strings in 12 languages, not reviewed by native speakers. An older server ignores `claim` and judges against the sentence alone.

## 31 December 2026: "lost focus" gives a way back in
Pressing "Not interested / lost focus" only outlined the paragraph. Now a card (`showWayBack` in `host.js`) shows the sentence that mattered in the part before (`centralSentence`, no model), then one thing to find in this paragraph: its stored question when that makes sense without choices (`open`), else "Read just this paragraph. Then one question." "I've read it" asks it (`askAbout`; a model call only if nothing is stored, and only on that press). Only for the reader's own word, never for something Alcoia guessed: do not add detection of boredom. Four new strings in 12 languages, not reviewed by native speakers.

## 31 December 2026: quick checks use what the server knows about the text
A stored question may carry `ideas` (which ideas its paragraph states) and `sam` (the wrong answer worth giving as Sam's). `runProbeCarousel` covers different ideas first and comes back to the same one only when the run would be short (`compare` in `carousel-pick.js`). Without them (older server, no claim map) shared words and a random wrong choice decide, as before. At most 8 paragraphs are looked up in a run.

## 31 December 2026: what Alcoia draws on a page is sealed
Shadow roots were open, and scripted key presses and clicks were accepted. Any site the reader had switched Alcoia on for could open the highlights panel by script and read text saved on every other site, or spend the reader's AI calls. Confirmed in Chromium with a hostile page; the same page now gets nothing.
- `createShadowHost` makes closed roots. Our own code finds one with `shadowOf(host)`; never use `host.shadowRoot`. `__ALCOIA_OPEN_SHADOW__` opens them where the page is ours: the workspace, vitest (`tests/open-shadow.setup.js`) and the copy the browser checks build.
- Page-level listeners that act (`content.js`: keys, selecting, a highlight's own keys) ignore events with `isTrusted` false. A new one must too.
- After a run of quick checks the paragraph the reader was on is outlined: a check asks about the part just finished, so it often lands when the next one has been started. "N to look at again" is shown only after more than one question, without the AI label.

## 1 January 2027: their thinking first, and two columns
- **Confusion seen counts like confusion said.** A reader who keeps going back over one passage has already tried; they get an explanation. Trouble whose kind the signals cannot tell still gets a question first.
- **What showed before "I'm stuck"** (`content/signals/signal-names.js`): the signs of the last minute go with every self-report as counts, to the reader's profile (`before:<sign>`) and the anonymous pool (`before_report`). A sign that keeps coming before this reader's own reports is trusted up to a fifth more, never less. This is data to correct the rules with; nothing is trained on it.
- **Their example first** (`wireEveryday`): a card with an everyday example asks for the reader's own before showing ours. What they write stays on the card and is never sent.
- A question that needs two parts of a reading shows both sentences (`spanBefore`, `spanMarkup`).
- Help on selected words finds its paragraph when the page groups lines itself (`ownerOf`). Only the workspace does that grouping; this extension's own PDF page still groups lines on its own, so its paragraphs can differ from the server's.
- New strings in 12 languages, not reviewed by native speakers.

## 1 January 2027: pages in columns
`content/signals/columns.js`, used by the paragraph tracker, so the workspace, this extension's PDF page and web pages with CSS columns all behave the same.
- **Down one column, back up, down the next.** Once the foot of a column has been on the screen, going back up to the head means the next column. Two or three columns. A wide figure or heading across the page ends one stretch and starts another.
- **Given up, on purpose (owner):** re-reading the first column looks the same and is followed down the second. Selecting words in a column, or the pointer under the text, always settles it, and "I'm stuck" still works.
- Going back up for the next column is not reported as scrolling back (`movedToNextColumn`).
- The last lines of a column are read at the bottom of the screen and never reach the reading line. That time is not counted against the paragraph that is on the line (`untimed`).
- Columns that fit on the screen whole are followed but not timed: nothing says which one is being read.
- A block takes part only when it names its page (`sheet`, and `boxes()` for a paragraph in two places). Text beside an article on a web page is not a second column.
- This extension's PDF page used to join both columns line by line, so its questions were about half-sentences (`blocksInReadingOrder`). Within columns it also finds paragraphs by their indent.

## 2 January 2027: the signs before "I'm stuck" wait for the server
`noteBeforeReport` counts nothing until the reader's profile says `beforeReport: true` (server switch `FEATURE_BEFORE_REPORT`, off until account holders have had their notice). Signed out, or with learning memory off, there is no profile, so nothing is counted for them, the anonymous totals included.
