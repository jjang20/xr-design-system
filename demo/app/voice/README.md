# R4 voice/text commands (I3 module)

Turns a final Korean utterance into at most one app action. Typed text and speech share one path. The module never touches the app: I1 wires it to Flat and Contour. Spec: `coordination/docs/validation/december-afk-research-2026-11-29/voice.md` (sha256 prefix `64a7c0c8`).

| File | Role |
|---|---|
| `interpret.js` | Pure interpreter: `interpretUtterance(text, context, policy)` and `interpretAnswer(text, question, context, policy)` |
| `VoiceCommands.js` | Utterance, question and scope lifetimes; calls `execute` at most once per final utterance |
| `localSpeech.js` | `probeLocalSpeech()` and `LocalSpeechInput`: on-device `ko-KR` Web Speech only |
| `messages.js` | Korean prompts and reason copy (`messageFor(reason)`) |
| `fixtures.js` | Test support: context builders, utterance sets, fake recognizer. No app code imports it |
| `index.js` | Re-exports the public seam |

Tests: `test/app-voice.test.js`.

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

**Feedback.** `voice.subscribe(fn)` emits `listening`, `interim`, `aborted`, `question`, `question-cleared` and `result` events. Show text with `messageFor(result.reason)` or `question.prompt`.

## Rules the module enforces

- One intent per utterance, and only when the whole utterance fits one grammar. A substring such as "뒤로" inside "책상 뒤로 옮겨" does not count.
- Cancel, negation, quotation, compound requests, unsupported spatial relations (뒤, 옆, 아래, …) and unknown phrases run nothing.
- It asks only when the referent is ambiguous, and asks only for that slot. A desk named in the utterance is chosen directly.
- An answer can name an offered desk by its shown label ("내 책상"). When only one desk was offered, the bare noun ("책상") also chooses it. Either way the desk is re-checked against the live snapshot before anything runs. "책상" among several offered desks runs nothing.
- A target with `openable: false` is never opened. That holds when it is named, when it is implied, and when it stops being openable before an answer arrives.
- A missing, untracked, restoring, other-room, denied or invalid desk is a placement failure. It never falls back to another desk or a viewer-relative pose.
- Interim results never execute. A duplicate final for the same utterance is ignored, while an independent repeat runs again. Superseded, aborted, stale-scope and post-error finals run nothing.
- Speech input starts only when `SpeechRecognition.available({ langs: ['ko-KR'], processLocally: true })` returns `'available'` and the instance keeps `processLocally === true`. It never calls `install()`, `getUserMedia` or default (possibly remote) recognition.

## Open decision, kept comparable

`policy.unspecifiedPlace` decides what happens when no place is given ("거기 열어 줘", "카탈로그 열어 줘"):

- `'ask'` (default) always asks where.
- `'sole'` uses the only registered desk.

Choose one after headset observation.

## Evidence boundary

Everything above was verified only in Node, against a fake recognizer. Not verified:

- Quest Browser support for Web Speech, `processLocally`, `available()`, or the `ko-KR` pack
- Microphone permission behaviour
- Recognition accuracy
- Latency during immersive use

No microphone, network, language-pack download or paid call was used. Quest `ko-KR` on-device acceptance is pending.
