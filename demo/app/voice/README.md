# R4 voice/text commands (I3 module)

Turns a final utterance, in English (`en-US`, the 2026-12-04 demo language) or Korean (`ko-KR`), into at most one app action. Typed text and speech share one path. The module never touches the app: I1 wires it to Flat and Contour. Spec: `coordination/docs/validation/december-afk-research-2026-11-29/voice.md` (sha256 prefix `64a7c0c8`).

| File | Role |
|---|---|
| `lang.js` | `VOICE_LANG` (`'en-US'`, the demo setting), `FALLBACK_LANG` (`'ko-KR'`, used when no lang is passed), `resolveLang` |
| `interpret.js` | Pure interpreter: `interpretUtterance(text, context, policy)` and `interpretAnswer(text, question, context, policy)`. `policy.lang` picks the grammar. Holds the Korean grammar |
| `interpretEn.js` | English grammar (same contract), reached through `interpret.js` |
| `resolve.js` | Language-neutral resolution and safety rules shared by both grammars |
| `VoiceCommands.js` | Utterance, question and scope lifetimes; calls `execute` at most once per final utterance. `lang` option, `voice.lang`, `voice.message(reason)` |
| `localSpeech.js` | `probeLocalSpeech()` and `LocalSpeechInput`: on-device Web Speech only, in `lang` or the `VoiceCommands` instance's language |
| `messages.js` | Korean and English prompts, reason copy and voice labels: `messageFor(reason, lang)`, `questionPromptsFor(lang)`, `voiceLabelsFor(lang)` |
| `fixtures.js` | Test support: context builders, Korean and English utterance sets, fake recognizer. No app code imports it |
| `index.js` | Re-exports the public seam |

Tests: `test/app-voice.test.js`.

## Language

The language is one setting. Pass `lang: VOICE_LANG` (`'en-US'`) to `new VoiceCommands(...)`; `LocalSpeechInput` built on that instance listens in the same language, and `voice.message(reason)` / `messageFor(reason, lang)` / `voiceLabelsFor(lang)` return copy in it. With no `lang` everything stays Korean, exactly as before (all Korean tests run that way).

English grammar, in brief (`interpretEn.js`):

- Open: `open | open up | bring up | bring | pull up | put | show me | display | place | move | launch | get` + optional target (`the catalog`, `it`) + optional place (`on | onto | on top of | to | at` + `my/the/a … desk`, or `there/here`). "Open the catalog on my desk" and "Bring up the catalog on my desk" open on the desk with no question when one desk is registered.
- Back: `back`, `go back`, `take me back`, `go back one step`, `back to the previous screen`, `return to the previous screen`, `previous screen`, optionally `in the catalog`.
- Mode: `switch to flat mode`, `change to contour`, `switch back to contour mode`, `use flat mode`. Delete stays disabled.
- Case, punctuation, contractions ("don't"), articles, fillers ("um") and polite wrappers ("can you", "please", "for me") are ignored. "catalogue" reads as "catalog".
- Cancel: `cancel`, `never mind`, `forget it`, `stop`, `no`, `no, cancel that`, `don't`. "No, go back" is a correction and runs nothing.
- Negation (`not`, `don't`, `never`, `no need`), quotation (quote marks, `say`, `said`, `mean`), compounds (`and`, `then`, or two command families such as "bring the catalog back") and spatial relations other than *on* (`next to`, `under`, `behind`, …) run nothing.
- "your desk", "her desk", "their desk" name someone else's desk and fail with `place-missing`; "my", "our" and "the" desk are the user's.
- Answers to "Which desk?" / "Where should I open it?": a desk's name (`window desk`, `the window one`, `on the wall desk`), or `desk` / `my desk` when only one desk was offered.
- The thing to open must be said. "open it" asks "What should I open?" first; a verb with no object ("show up on my desk", "move over to my desk") runs nothing.
- Hesitation sounds ("um", "uh") are ignored anywhere; polite tails ("if you could", "would you?") like polite openers. Single-quoted text ('Go back!') is a quotation.

## Listen lifetimes (both languages)

- A listen belongs to the question pending when it began. If that question expires or is cleared before the final arrives, the final runs nothing and reports `expired`, even when it is a complete command. A listen begun after the question is gone is a new command.
- **A request is bound once, at the press, and dies on any later input.** `voice.claim()` records, when Speak is pressed, the scope, the question pending (or none: a new command) and the input count at that moment. `LocalSpeechInput` passes the claim to `begin({ claim })`; typed text is bound inside `begin`. Every later user input or cancel advances the input count: another Speak press, typed text, a cancel (button, `speech.cancel()`, typed or spoken), a scope change (view, mode, XR session, reference space), and a question that is created, answered, cleared or expires. One check, when the final arrives (`#admit`), runs the final only if the input count is unchanged and the bound question is still the pending, unexpired one. Otherwise the final runs nothing: `expired` when the bound question is gone, and `superseded` (silent) when later input replaced the request. `voice.claimState(claim)` lets the adapter skip opening the microphone for a press that can no longer run (`start()` resolves `{ ok: false, reason: 'cancelled' | 'expired' | 'stale' }`); safety does not depend on that early exit.

### Lifecycle table

The rule: **a Speak request is bound to the context at the press (question, scope, generation); any later input or cancel by the user voids every earlier request that has not run yet.** Each cell is *runs of the in-progress request's final / runs of a normal command from the next Speak*. `test/app-voice.test.js` reads this table and runs every cell in both languages ("lifecycle table").

States of the request in progress: `idle` no request; `pressed` Speak pressed, availability check pending; `creating` inside the recognizer constructor; `listening` recognizer started, no final yet; `deciding` the final was admitted and the executor is running when the event happens; `answering` the press was made to answer a pending question and is listening.

<!-- lifecycle:start -->
| Event | `idle` | `pressed` | `creating` | `listening` | `deciding` | `answering` |
|---|---|---|---|---|---|---|
| Cancel button, `speech.cancel()` · `cancel-button` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Typed "Cancel" · `cancel-text` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Spoken "Cancel" (another Speak) · `cancel-voice` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Typed command ("Go back") · `text-command` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Another Speak press · `new-speak` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| A question is created (typed "Open the catalog") · `question-created` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| A question is asked and answered (typed) · `question-answered` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| A question expires (frame update) · `question-expired` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| A question is cleared (unrelated typed answer) · `question-cleared` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Scope change (view replaced, reference space reset) · `scope-change` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Mode switch (typed, then the new view's scope) · `mode-switch` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| XR session ends (`speech.cancel()` + scope) · `xr-end` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Recognizer error · `asr-error` | n/a | n/a | n/a | 0 / 1 | 1 / 1 | 0 / 1 |
| Recognizer ends without a final · `asr-end` | n/a | n/a | n/a | 0 / 1 | 1 / 1 | 0 / 1 |
| Visibility lost or window blur (`speech.cancel()`) · `blur` | — / 1 | 0 / 1 | 0 / 1 | 0 / 1 | 1 / 1 | 0 / 1 |
| Voice disposed (`dispose()`) · `dispose` | — / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 1 / 0 | 0 / 0 |
<!-- lifecycle:end -->

Exceptions, with reasons:

- **`deciding` is 1.** The final was already admitted and its intent is executing when the event happens, so it has run exactly once. The event cannot undo it and never makes it run a second time; a duplicate final of the same request afterwards runs nothing.
- **`dispose` leaves the next Speak at 0.** The module is closed; Speak reports `closed`.
- **Recognizer error and end are `n/a` before a recognizer exists** (`idle`, `pressed`, `creating`): there is no recognizer to fail yet.
- **`idle` has no request in progress (—).** The column checks that the event leaves the next Speak working.
- The test presses "another Speak" (`cancel-voice`, `new-speak`) through a second `LocalSpeechInput`, so the old request is voided by the module rule alone and not by the adapter's own cancel. The app's single Speak button also cancels it in the adapter.
- Only a final segment with words can run, and only when it is the event's only segment with words. A final with no words is ignored, so unconfirmed (interim) speech next to it never runs. Two worded finals, or a worded final next to other speech, run nothing and report `segmented` ("Please say that again in one go."). This also refuses one command split into two finals ("open the catalog" + "on my desk"). The refusal stays until Quest's real segmentation is measured; joining pieces could build a command nobody said, and running only the first could run something the user already took back ("… on my desk" + "no wait cancel that").
- **Device trace (off by default).** `LocalSpeechInput` logs, per result event, `resultIndex`, the total result count and each segment's `final` flag and character count, plus start, error and end. It never logs the words. Turn it on with `?voiceTrace=1` in the page URL or `localStorage.setItem('contour.voiceTrace', '1')`. Entries go to `console.info('[voice-trace]', …)` and `speech.traceLog`, which keeps the last 200; the `trace` option takes `true` or a function instead.
- A microphone refusal thrown by `recognition.start()` (`NotAllowedError`) reports `asr-not-allowed`, the same permission message as an `onerror` refusal.
- After an unresolved or unrelated answer the question is gone; the copy asks for the whole command again.
- `voiceLabelsFor(lang).answerHint` ("Press Speak to answer.") is for XR only, where answering needs another Speak press. It is not part of the prompt, which 2D also shows.

## What I1 provides

**`getContext()`** returns a read-only snapshot built just before each final utterance. The shape is in `fixtures.roomContext`:

```js
{
  mode: app.mode,
  targets: [{ id: 'catalog', label: '카탈로그', aliases: CATALOG_ALIASES,
    depth: view.catalog.active,                 // both PackagingPanel and FlatCatalog expose `active`
    visible: view.catalog.visible,              // RoomPlanner hides it while the Dock menu is open
    busy: Boolean(view.catalog.controls.held || view.catalog.palmPush) }],
  places: r2Places,   // [{ id, kind: 'desk', label, aliases?, status }]; status 'ready' is the only placeable state
  actions: { back: true, open: r2Ready, mode: true, delete: false },  // Delete is disabled in room-planner-data.js
}
```

**`execute(intent, meta)`** must be synchronous and return `{ ok: true }` or `{ ok: false, reason }`. It re-checks the live view, the input lifetime and the R2 pose before acting:

- `{ action: 'back', target: 'catalog' }`: call the existing `view.catalog.back()` once. Success shows through the existing `back` event.
- `{ action: 'open', target: 'catalog', place }`: place and show the existing Catalog (same ID and navigation state) at R2's current-session pose. Return `ok` only when both placement and display succeed. Never place relative to the viewer.
- `{ action: 'mode', mode }`: call `app.request(mode)`. A same-mode request stays a no-op, as in the UI.

**Lifetimes.** Call `voice.setScope({ session, view, space })` when an XR session starts or ends, when `AppSession` replaces the view (`mode` event), and on a reference-space reset. That retires open utterances and pending questions.

Scope values compare by identity. Pass the `XRSession` object itself, or an explicit counter. Two different session objects are two scopes even when they serialize alike. Passing the same object again changes nothing. A listen is bound to the scope that was current when the user pressed it, so `LocalSpeechInput.start()` resolves `{ ok: false, reason: 'stale' }` and starts no recognizer if the scope changes while availability is being checked. Call `voice.update()` once per frame so an expired question disappears. Call `speech.cancel()` on XR end, when visibility is lost, and on window blur. Call `dispose()` on both objects with the app. Do not install any of this in the blind study.

**Feedback.** `voice.subscribe(fn)` emits `listening`, `interim`, `aborted`, `question`, `question-cleared` and `result` events. Show text with `voice.message(result.reason)` (or `messageFor(result.reason, lang)`) or `question.prompt`, which is already in the instance's language. The listening line and Speak button label are `voiceLabelsFor(lang).listening` / `.speak`.

**English labels.** Question options show `label` from the snapshot. Today the app sends Korean labels (`'카탈로그'`, `'내 책상'`); for English give `label: 'Catalog'` / `'My desk'` and keep the Korean names in `aliases` so both grammars still match. The English grammar matches `'catalog'` and `'desk'`, which the current aliases already contain.

## Rules the module enforces

- One intent per utterance, and only when the whole utterance fits one grammar. A substring such as "뒤로" inside "책상 뒤로 옮겨" does not count.
- Cancel, negation, quotation, compound requests, unsupported spatial relations (뒤, 옆, 아래, …) and unknown phrases run nothing.
- It asks only when the referent is ambiguous, and asks only for that slot. A desk named in the utterance is chosen directly.
- An answer can name an offered desk by its shown label ("내 책상"). When only one desk was offered, the bare noun ("책상") also chooses it. Either way the desk is re-checked against the live snapshot before anything runs. "책상" among several offered desks runs nothing.
- A target with `openable: false` is never opened. That holds when it is named, when it is implied, and when it stops being openable before an answer arrives.
- A missing, untracked, restoring, other-room, denied or invalid desk is a placement failure. It never falls back to another desk or a viewer-relative pose.
- Interim results never execute. A duplicate final for the same utterance is ignored, while an independent repeat runs again. Superseded, aborted, stale-scope and post-error finals run nothing.
- Speech input starts only when `SpeechRecognition.available({ langs: [lang], processLocally: true })` returns `'available'` and the instance keeps `processLocally === true` and `lang`. It never calls `install()`, `getUserMedia` or default (possibly remote) recognition.

## Open decision, kept comparable

`policy.unspecifiedPlace` decides what happens when no place is given ("거기 열어 줘", "카탈로그 열어 줘"):

- `'ask'` (default) always asks where.
- `'sole'` uses the only registered desk.

Choose one after headset observation. The policy applies to both languages.

## Evidence boundary

Everything above was verified only in Node, against a fake recognizer. Not verified:

- Quest Browser support for Web Speech, `processLocally`, `available()`, or the `en-US` / `ko-KR` packs
- Microphone permission behaviour
- Recognition accuracy
- Latency during immersive use

No microphone, network, language-pack download or paid call was used. Quest on-device acceptance is pending for `en-US` (demo) and `ko-KR`. The English grammar was checked only against typed strings shaped like recognizer output; real `en-US` transcripts (casing, punctuation, homophones such as "catalogue") are unverified.
