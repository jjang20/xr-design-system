# Room planner app

`/app/` is the ordinary Room planner entry. It offers Contour and Flat freely, without study rounds or a Finish step. `/study.html` remains the blind comparison flow; the app's named mode controls do not appear there.

## One address, future updates

From this repository:

```sh
npm run app
```

The launcher uses the Mac's `LocalHostName`, lowercased, at **HTTPS port 5210**, always with `/app/`. It reuses an already running Room planner server, starts one if the port is free, and leaves an unidentified occupied port untouched. It never silently chooses a different port. Keep the Mac hostname, network and port stable. `CONTOUR_APP_HOST` can specify a deliberate stable hostname before the first setup; changing it later changes the origin and requires a new library shortcut.

On the headset, open that printed address once in Meta Quest Browser. In Browser's menu choose **Add this page to your library**. Meta documents this as a website shortcut in the Library; it is not an APK or a Store installation. [Meta Quest release notes](https://www.meta.com/help/quest/172903867975450/).

An optional first-opening link can be constructed with `https://www.oculus.com/open_url/?url=` followed by the URL-encoded HTTPS address. This sends a website to Meta's browser; it does not bypass network or certificate requirements. [Meta Web Launch](https://developers.meta.com/vr/documentation/web/web-launch/).

The Mac and headset must be on a network where the Mac's `.local` name resolves and port 5210 is reachable. The development TLS certificate includes the detected hostname in its SAN as well as localhost. It is still **self-signed**, not automatically trusted by the headset. Certificate trust, actual mDNS reachability and the initial library addition require headset confirmation. Do not infer them from a working desktop URL. The local development server must remain running; no external deployment or offline service is provided.

The manifest fixes `id`, `start_url` and `scope` to `/app/`, with PNG icons at 192 and 512 pixels. No service worker is registered, so there is no app-owned offline cache to retain an old build. Server responses revalidate. Source changes are served by the existing development server; **Reload app** keeps the same URL and last selected mode while loading the current page. For an existing built preview:

```sh
npm run app:update
```

This refreshes `site/`, without changing the entry or starting another server. Reload the existing built preview after completion. If a browser still shows an old page, use its hard reload; do not create a new versioned entry. Vite config changes can restart the development server internally while retaining its process/port. A certificate cache is kept under `node_modules/.vite/contour-app-tls-<hostname>`; old certificate caches are not deleted by this feature.

## Mode and reset behavior

- Default mode is Contour. Only the last selected mode is stored in local storage under `contour.room-planner.mode.v1`. Denied/corrupt storage falls back to Contour and does not prevent operation. The desk place uses its own keys (below) and is written only by an explicit Set desk.
- Selecting the other mode starts a fresh Catalog, tools, Lamp at 40%, Dock size/placement, closed app drawer and empty last-action notice. Selecting the current mode keeps the room; **Reset room** explicitly resets it.
- Mode switching cancels old input/capture and disposes the retired scene. A held trigger cannot select into the replacement. No automatic mid-gesture hand/controller handoff is attempted.
- The 2D header exposes both modes, Reset, Enter XR, Reload and Controls. In immersive mode a real 3D **Contour / Flat / Reset** bar stays above the viewer; the mode controls are not a DOM overlay. Switching does not end the immersive session or change the URL. Ending XR returns to the same mode with a reset room.
- In XR, the Flat Apps bar starts lower than its 2D/study placement to avoid intercepting a low controller's ray aimed at the toolbar. User movement is not continuously corrected. The existing Flat menu remains a world-fixed 2–3–2 drawer when opened.

## Input mapping and evidence

Hand tracking is optional. Both controller sources can operate without hand joints. The browser must supply tracked poses and select events; native joint pinch is not automatically a far click. Current app checks cover the following paths through actual component hit geometry and `InputSystem.update`, with synthetic poses/events:

| Task in both modes | Controller-only | Hand-only | Evidence / limits |
| --- | --- | --- | --- |
| Mode / Reset / return to other mode | Aim + trigger press/release at the spatial bar | Direct finger touch; or far browser select | Synthetic left/right source slots, repeat switching; rendered bar clicked in desktop GL. Physical headset unknown |
| Catalog category / leaf / Back | Aim and trigger Flat Back, the Contour ×, or an exposed parent header | Touch the × or use far select. Palm push also dismisses a Contour child | The × appears only on the front child and returns one level. Its parent keeps its content and placement |
| Toolbar / disabled Delete | Aim + trigger, or near tracked grip contact | Near finger touch or far select | Place executes, disabled Delete remains inert |
| Flat Lamp | Aim anywhere on the capsule, press the trigger and drag horizontally, or touch the track with the tracked grip | Direct touch or supported pinch on the track; far select and drag | The rail fill, sun handle, percent and room brightness follow the continuous value. A release ends the drag |
| Contour Lamp | Aim at knob, hold trigger and drag vertically (up increases) | Far select uses same vertical mapping; near push/semantic pinch keeps original depth gesture | App-only front-plane mapping fixes the original horizontal-plane degeneracy at the default viewpoint. Geometry, detents and near behavior remain original |
| Window move / size | Aim at edge/lower grip or corner, hold trigger and drag | Same far select; near direct contact + select/pinch on supported grips | Public capture, pose/size changes, release; near grab checked in both modes |
| Dock placement / size | Aim at lower handle/end, hold trigger and drag | Same far select; existing near pinch support | Public owner and pose/size assertions in both modes |
| Seven Dock apps / Flat drawer | Trigger on Apps, app or Close | Far select or existing direct touch | All seven existing notices checked; selection closes Flat drawer; hidden targets excluded |
| Loss / competing sources | Missing ray cancels; held reacquisition blocked until release; another controller cannot steal | Source-kind replacement cancels old attempt; hand near arbitration remains unchanged | Synthetic loss/replacement and owner checks, not physical tracking quality |

The app-local controller near rule measures the tracked grip against **actual hit meshes** using the existing 25mm handle reach, rather than the full Dock/component bounding box. A distant unrelated Dock must not hide an aimed ray. A captured ray retains that mode through release. Actual close grip contact still takes the near path. Shared `InputSystem`, original demo and blind study are unchanged.

Hand far selection remains subject to the existing near/far band: when close to the UI, use direct touch/pinch; at a distance, use the browser's supported hand select gesture. Native pinch opt-ins remain component-specific. The checks do not establish every angle, simultaneous two-hand manipulation, physical two-controller tracking, comfort, performance or Quest compatibility. Apps still produce demo notices, not external application launches.

## Desk place (R2, app only)

Research basis: `coordination/docs/validation/december-afk-research-2026-11-29/place.md`. The app remembers one explicitly set place, `desk`, as a WebXR persistent anchor. A later AR session opens the existing Catalog there only after the browser tracks that anchor. Previous-session coordinates, ray depth and the default viewer placement are never reported as a restored desk.

- **Session.** Only `immersive-ar` adds `anchors` to `optionalFeatures`; VR and 2D requests are unchanged. A refused or missing feature still opens the normal session. The desk row appears under the mode bar only when the session's `enabledFeatures` includes `anchors` (or, if not reported, the persistent-anchor methods exist).
- **Set desk.** Place the Catalog first. Choose **Set desk**, then hold a controller or pinch at the desk corner and press select. The marked point is the tracked controller grip or the hand's index–thumb pinch point, shown by a ring marker (prototype visual). While marking, a select aimed at the mode bar or desk row stays UI input (Cancel works); other selects confirm and never reach room UI. The app calls `createAnchor` on the active frame, waits for a tracked pose, requests a persistent handle, then writes `contour.room-planner.place.desk.v1` = `{ version: 1, place: 'desk', handle, offset: { position, quaternion } }`. The offset is the Catalog pose in the anchor frame. **Desk saved** appears only after both the handle and the record succeed. If any step fails, the previous record is kept and only the new unused handle is deleted. A replaced old handle is deleted after success; if that delete fails, its handle goes to `contour.room-planner.place.retired.v1` and is retried at the next anchors session.
- **Open on desk.** The same request comes from the 3D button, a test command, and later speech: `app.command({ action: 'open', target: 'catalog', place: 'desk' })` (also `window.roomApp.command`). The app restores only the saved handle, once per handle per session, and never another handle from the list. While searching or while tracking is lost, the Catalog is hidden and takes no input. Mode switches, Flat menu close and first-pose/recenter placement keep it hidden. In each frame with `trackedAnchors` and a non-emulated `getPose`, the Catalog is placed at anchor pose × offset before hit testing. Its own scale and input surfaces follow. After 10 s the status says it is still looking; that is waiting UX, not a failure.
- **Cancel.** The first desk button becomes **Cancel** while marking, saving, searching or lost. A select that hits the mode bar or desk row in the current frame is UI input, even if the ray moved there in that frame. An accepted Cancel during saving (`{ accepted: true, cancelled: 'creating' | 'locating' | 'persisting' }`) keeps the previous desk; a late anchor or handle is deleted (or queued for retirement), never recorded. Forget cannot be cancelled once its delete is requested and returns `{ accepted: false, error: 'ForgetInProgress' }`. Reset room ends marking and any placement, but does not abort a save already in flight; that save then records without moving the reset Catalog.
- **Ending a desk placement.** Moving the Catalog by hand detaches it from the desk but keeps the registration; **Open on desk** re-attaches it. **Reset room** clears the placement and keeps the desk. **Forget desk** deletes the persistent anchor, then the record; a failure at either step is reported and can be retried. Ending XR, cancelling or a newer request discards late restore/persist results; a late handle is deleted or queued for retirement.
- **Failures.** Each failure reports a stage and the browser's error name, e.g. `Saved desk not found: HandleNotFound.` Cases: not AR, anchors not granted, API missing, no record, corrupt record, storage denied, handle missing from `persistentAnchors`, restore/create/persist rejection, no tracked pose within 5 s of creation, recenter during setup, and storage write failure. None of them moves the Catalog, and none deletes other anchors or repeats a permission request.

Evidence and limits: `test/app-desk.test.js` uses fake XRSession/XRFrame objects with a shared origin-scoped handle store. Two sessions have different reference origins and yaw and a different viewer pose; session B restores without any session-A coordinates. The tests cover real Catalog input at the desk pose and window drag detach, plus failure, loss, stale and Reset paths. Synthetic desktop captures are in `coordination/docs/validation/room-planner-desk-2026-11-29/browser/`. Not yet established: the real Quest Browser anchors permission and behaviour, persistence across browser close or device reboot, physical position/heading error, and the comfort of the marking gesture. These need the headset procedure in `place.md`.

## Phone pointer (R1, prototype)

Research basis: `coordination/docs/validation/december-afk-research-2026-11-29/phone.md`. A phone on the same network can aim and tap in the app through the app's own server. No external service is used.

- **Pairing.** **Pair phone** in the 2D header opens a room on the same-origin WebSocket path `/phone-relay` (`scripts/phone-relay.mjs`, attached to the Vite dev and preview servers). The Quest page shows a 4-digit one-time code (2 minutes); in XR the mode bar caption shows `PHONE CODE ####` / `PHONE CONNECTED`. The phone opens `/phone/` on the same origin and enters the code. The relay checks Origin = Host, role and protocol version. It allows 5 attempts per phone socket and per code. One phone sends per room; a new code and phone replace the old socket with a new epoch. Closing the phone page makes the Quest cancel and request a new code.
- **Aim.** The Quest owns the ray: origin at the current viewer, base direction = viewer forward at pairing/recenter. The phone sends cumulative trackpad offset (pad short-side units, right/up) and, if enabled, its gyro turn/tilt since its own Recenter (`demo/phone/orientation.js`: Z-X'-Y'' quaternion, screen angle, remote or upright grip, 359°→0° wrap). Touch gain is 0.8 rad per pad short side; it, the 10 px / 350 ms tap limits and simultaneous touch+rotation are experimental values for device comparison. Rotation asks permission inside the tap (iOS `requestPermission`) and reports refusal, errors and missing samples separately; touch always works. Hiding the page or rotating the screen suspends rotation until Recenter.
- **Taps and safety.** Only a short, still, single-finger contact is a tap; it is sent as ordered `down`/`up` edges carrying the aim from when the finger landed. A drag only moves the white cursor. The Quest accepts a packet only with the current epoch, an increasing seq and a nonce it issued itself within 1.5 s on its own clock. A stall that releases old taps later drops them, as do replays, other epochs and an `up` without its `down`. Edges are applied in order through `InputSystem.rayStep`, with `HierarchyInput.primeRay` as approach, the same hit meshes and capture, and a component update between edges, so a same-frame down/up is one tap. A phone press never starts on a target another source owns, and controller/hand presses cannot take a phone-owned press (existing app ownership rule). Lease expiry, phone cancel, pose loss (no camera fallback), mode switch, Reset, Flat menu, XR start/end and reference-space reset cancel the phone without a release. Scene-level cancels start a new **view generation**, which the Quest sends with its next challenge, at once. Each phone contact carries the generation current when the finger landed. A contact from an earlier generation (held across a Reset, or a tap delivered late after one) never commits, and the first fresh tap afterwards commits once without any extra neutral gesture. A phone Recenter cancels a press but starts no new generation.

Evidence: `test/app-phone.test.js` covers the relay over real local sockets, gyro math, touch-only and rotation aims in both modes, late/stale/foreign/cancelled taps, non-stealing, pose loss, mode switch and an end-to-end real-socket tap. `scripts/verify-phone.mjs` runs separate isolated Chrome contexts against the served app: pairing, reused-code refusal, drag-without-transition, one tap = one row, and phone close. Not established: actual phones and the Quest on a LAN (mDNS, client isolation, self-signed certificate trust on both devices, `isSecureContext`), real sensor samples and drift, comfort, sensitivity and the preferred combination of touch and rotation.

## Voice and text commands (R4 wiring)

I3's module `demo/app/voice/` (PB-accepted: interpret `b4384bca`, VoiceCommands `604e49c1`, localSpeech `7c4065a2`, index `5489fdd4`) is used unchanged and wired by `demo/app/AppVoice.js`. Typed commands (2D header field) and **Speak** (2D header and a 3D button beside the mode bar) reach the same path. Speak uses on-device recognition only and reports when it is unavailable; there is no remote fallback. The blind study has none of this.

**Language.** The app runs in `VOICE_LANG` from `demo/app/voice/lang.js`, currently `en-US` for the 12/4 demo. `AppSession` passes it to `AppVoice` (option `voiceLang` overrides it, e.g. `'ko-KR'`). The command grammar, the recognizer language, every status and question line, the Speak label and the labels a question shows (`Catalog`, `My desk`) follow that one setting. The Korean grammar and copy remain in the module as a regression path. The 2D header copy (input `lang`, label, example, Speak text and title, Controls help) comes from `demo/app/voiceCopy.js` and follows the same setting. Catalog names are per language: Korean keeps the original list, English adds only `furniture catalog`.

- **Back** (“Go back”, “Back to the previous screen”). The current, visible, idle Catalog's own `back()` runs once, one level, on the same Catalog. At root, while it is held, or while the Flat menu hides it, nothing runs and the module's reason is shown.
- **Open on the desk** (“Open the catalog on my desk”, “Bring up the catalog on my desk”).
  - The live place id is `desk`, from the saved R2 record.
  - At XR start the saved handle is restored without placing anything. The desk is `ready` only while its anchor was tracked in this session's latest frame. Only then is the same Catalog placed at anchor pose × offset and shown, and only that counts as success.
  - Otherwise (`untracked`, `restoring`, `missing`, `denied`, `invalid`) nothing moves or hides, and no search starts.
  - A search that has only been started (`accepted`/`searching`) is never reported as a success. There is no viewer-relative fallback.
- **Mode.** “Switch to flat/contour mode” calls `app.request(mode)`.
- **Questions.** When a command needs one more detail (e.g. “Where should I open it?”), the question waits for one answer. In XR the status line under Speak shows the question with a quieter second line, “Press Speak to answer.” (module `answerHint`), because answering needs another Speak press. In 2D the status reads “… Type your answer or press Speak.” because the header field also answers. The hint leaves with the question (answer, Speak pressed, expiry or a view change).
- **Lifetimes.** A request begun before any app change never runs after it. One seam, `AppSession.interruptInput(reason)`, voids pointer and hand presses, the phone, window motion and voice together, and every transition goes through it: Flat Dock menu open/close, mode switch and Reset (voice reported last, after the fresh view's empty notice), immersive on/off, XR end, reference-space reset, session hidden/shown and viewer pose lost/back. XR start goes through the voice session scope. Desk events (registration, cancel, forget, placement, loss) and Catalog page moves (open/back) report a change as well. Each frame `AppVoice.observe()` compares what voice acts on (view, Catalog, page path, shown, held or pushed) and counts any change no event reported. Each utterance also remembers that state and the change count, and the executor rejects it as `stale` if either differs. Desk tracking (ready/untracked) is not a change: it can flicker per frame, and Open re-checks it when it runs. Speech is cancelled on XR end, on a hidden session and on window blur. A Speak still starting never reports over newer typed input.

Evidence: `test/app-voice-wiring.test.js` (Node, real AppSession) covers:
- Back once in both modes, plus root, busy and hidden;
- two phrasings opening on the tracked desk in both modes, at the exact desk pose, placed once;
- five not-ready cases leaving the window untouched;
- stale utterances after a mode switch or recenter, the mode command, and the no-recognizer report;
- the English setting end to end (recognizer `en-US` with `processLocally`, Speak label, status lines, question labels) and one Korean regression path with `voiceLang: 'ko-KR'`;
- a final “go back” from a capture begun on the root page running nothing after the Catalog moved to Sofas (row select, direct page change, there and back; both modes), then a fresh Speak running once;
- per-language Catalog names and the 2D voice copy in both languages;
- the answer hint for a waiting question in XR and 2D, in both languages, and its removal when the question ends;
- every transition above while listening, one way and round trip, in Flat and Contour and both languages: the earlier request runs 0 times and a new Speak runs once on its first try; and a Speak still starting never covering a newer typed question.

Not verified: Quest Browser Web Speech, `processLocally`, an on-device `en-US` pack, microphone permission, recognition accuracy and latency, and how the English status line wraps on the Quest display. In the desktop render the 3D status line (0.20 m wide, 8.5 mm type) wraps most failure lines onto two lines and the longest onto three.

## Catalog window push (R3 wiring, comparison mode)

The I2 module `src/core/WindowInertia.js` (accepted by PB, SHA-256 `a8b08f56…`) is wired app-only by `demo/app/AppWindowMotion.js`. The shared `WindowControls` and the module are unchanged.

- **Holds.** Each hold of the Catalog's move or resize grip (Flat and Contour, any source including the phone pointer) is one gesture with its own id; `grab` is called on the same monotonic clock (seconds) as every later call.
- **How a hold ends.** The owning probe still present and not holding is a **release**. The owning probe gone is a **loss** (`lose`). A hold cleared outside the update (menu, desk hold, blur) also counts as a loss.
- **Release vs push.** By default (`off`) every release keeps the window exactly where it was put. Only the explicit comparison mode `/app/?push=assist` (`app.setWindowPush('assist')`) turns a **move** release into `push({ intent: 'push' })`. There is no implicit flick threshold. Resize, rows, Back and other targets never push.
- **Push velocity.** It comes from the window's own displayed world positions over the last 0.1 s (least squares). A hand that stopped before release pushes about 0.
- **Refused ends.** If the module refuses the current holder's own end as invalid or stale, the app clears it with `lose` for that gesture, so the next hand can acquire. A late end of an older gesture is refused and never releases the new holder.
- **Each frame.** Before hit testing, `stepMotion` advances the slide on the real clock and writes the displayed world position back as the Catalog's parent-local position.
- **Stops.** A regrab stops the slide where it was drawn. Menu, view replacement, Reset, XR start/end, reference reset, a hidden Catalog and a desk placement cancel at once.
- **Obstacles.** Only the room's Toolbar and Lamp boxes are known obstacles, and any already overlapping at push are ignored. There are no walls or room data, so a slide is not bounded by real walls.
- **Q191.** The manual move is untouched; there are no walls to slide along.
- **Candidates, not decisions.** `rate 4 s⁻¹`, `restSpeed 0.02 m/s`, `maxSpeed 2 m/s`, no slide under reduced motion, the 0.1 s window, and the assist mode itself are engineering candidates for the device/UX comparison in `inertia.md`.

Evidence: `test/app-window-motion.test.js` covers, through real input in both modes:
- release stays (next frame and 2 s, hand and controller);
- explicit push slides along the release velocity, stops at rest and is written back parent-local;
- no push from resize, rows, loss or a still release;
- regrab holds where drawn; menu, Reset, mode switch and hide cancel;
- first contact with the Toolbar stops without penetration;
- a late older end is refused, and a broken current end lets the other hand acquire.

## Catalog navigation regressions (R7)

Research basis: `coordination/docs/validation/december-afk-research-2026-11-29/navigation.md`. The current app's ×, exposed title Back and Flat Back stay as they are. Q125 Picker and Q126 child-only rail are separate comparisons and are not built here.

`test/app-navigation.test.js` (public controller input) confirms:
- one fresh × closes exactly one child, and two sources on the same × commit once (owner only);
- a source lost while holding × closes nothing;
- the × release of a child already closed through the root's title Back does nothing, reopening works once, and root has no ×;
- Flat Back goes up one page per committed Back, and root has no Back.

One defect was confirmed and fixed app-only: in Contour, a parent row still covered by a departing child (after ×) could be acquired through that fading pane. `installClosingOcclusion` (`demo/app/AppInputPolicy.js`) applies the R05 comparison's `rowCoveredByClosing` rule to the app Catalog. Covered rows take no new acquisition until the pane has gone; exposed titles and rows already held keep their claim. The shared `PackagingPanel` is unchanged.

## Input state fixes (R6)

Research basis: `coordination/docs/validation/december-afk-research-2026-11-29/input.md`.

- **Q155 / Q164 (shared `Button`).** `button.disabled = value` is now an explicit availability change. If it happens during a press, the pending attempt is cancelled at once (one `cancel`), even when disable and enable land between two frames. The owner's later release commits nothing: no child or parent select, no app result, and an already completed result stays. A press that began while disabled also never commits after re-enable.
- **Q165.** Either direction re-arms the press at the visible surface. A held trigger or a finger still inside cannot resume. A skin that rises on re-enable into a fingertip held just in front is a new physical contact: one press, and one commit on its valid release. A separated hand and enable alone give nothing.
- **Static disabled (Q148).** A disabled Button has no hover, press, glow or give, and never selects. This follows the Q148 decision (`coordination/docs/foundations/JIH-616/q147-q148-decision-acceptance.json`); the older legacy expectation in `test/token-consumers.test.js` was updated to it, with an enabled control. Q164 physical behaviour after an explicit re-enable and the Q165 fingertip path are unchanged.
- **Q165 is fingertip-only.** After re-enable, a controller grip (a radius-0 poke) starts a press only while it is itself moving in. A skin rising into a still grip is not a press; a grip that newly advances presses normally.
- **Short far tap (app only, `installShortFarTap` in `demo/app/AppInputPolicy.js`).** When a source's `selectstart` and `selectend` both arrive between two frames, the acquisition is fixed at `selectstart`: the frontmost target at that pose, that target's availability epoch, and the app view. On `selectend` one pressed sample is taken only if the same target is still frontmost, enabled and unchanged in availability, and the view was not replaced. The result is one commit. A release pose never invents a target, owner, view or availability: a disable/enable in between, a down on another target or on empty space, a reset, a loss, a hidden target or another owner gives nothing. No lost joint sample is estimated.
- **Not changed.** No global threshold or target size was changed.

Evidence: `test/app-input-state.test.js` covers:
- Q155 in Contour and Flat, hand and controller far, with and without frames between disable and enable: cancel 1, old release 0, previous result kept, fresh press 1;
- static disabled and enable mid-press;
- Q165 rising skin 1, separated hand 0, finger still inside 0;
- the short far tap on the Toolbar and on a Catalog row, where the R5 log shows a `ray` press/release/select and the path change;
- interrupted edges, and owner-only commit when another source holds the button.

## One-row contact QA (R5, local only)

Research basis: `coordination/docs/validation/december-afk-research-2026-11-29/contact.md`. `/app/?qa=row` (or `?qa=row:Chairs`) keeps an in-memory log of one Catalog row in `window.roomApp.session.rowQA` (`demo/app/RowContactQA.js`). It is off by default. It is not telemetry and is never sent anywhere, and it does not change any cue, size, opacity, threshold, handle or hint. It only reads: no probes, no hit meshes, no visuals.

Each update, before components consume this frame's probes, the log records:
- per connected hand or controller: near/far, joint validity, the probe the row actually received (kind, id, pressed, captured, pinch);
- for near sources: the tip in row-local coordinates and the **signed axial gap** `(tipLocal.z − row.surfaceZ(tipLocal)) × |rowWorldScale.z| − radiusWorld` (m), with region front / contact / behind (past the row's thickness) / outside (beyond the touch floor) / lost;
- for far sources: no gap, but the actual ray hit on the row;
- the row's hover, press and owner state.

The row's own `press`, `release`, `select` and `cancel` events and every Catalog path change (Flat: its page path) go on the same monotonic clock. The gap is the row's front/back axis, not the shortest distance; `faceDistance` and the frozen press plane are not used as stand-ins.

`test/app-row-qa.test.js` replays synthetic pose trajectories through the real input path. Covered in Contour and Flat, for hand and controller: front stop and in-air pinch (0 selects, gap shrinking and equal to axial × scale − radius), one frontal pass (press → release → select → path, once), and far hover and select with ray hit and owner. Covered for a hand: approach from behind, sideways exit while pressed and tracking loss (0 selects, cancel). The same trajectory gives identical events and results with the log on or off. Not covered: optics, depth perception, occlusion of the real hand, and what a participant believed; those stay with the HMD observation in `contact.md`.

## Verification and visual review

`test/app.test.js` covers mode lifecycle, storage, direct touch and spatial chrome. `test/app-xr.test.js` uses tracked-pointer/controller poses with no joints and articulated-hand poses with browser select events, routed through the public input/session update. `scripts/verify-app.mjs` checks the served build's modes, Lamp manipulation, reload, manifest/icons, screenshots and mobile header. Its explicitly synthetic immersive pose is separate from Node XR input evidence and physical WebXR. `scripts/verify-study.mjs` retains the original two-order regression.

| Before | After | Why |
| --- | --- | --- |
| Study launcher required rounds | Separate named-mode app header and 3D bar | Free exploration without exposing names in blind study |
| Repeated link navigation | Stable manifest and `/app/`, existing server reuse | Library shortcut stays valid across local updates |
| Whole-Dock controller near suppression | Actual hit-mesh contact routing, app only | Resting controller can aim at a distant control |
| Flat Apps bar intercepted low controller rays | Lower XR initial bar, unchanged 2D/study layout | Preserve real occlusion while clearing the normal toolbar sightline |
| Contour ray Lamp could be stationary | Front-plane vertical drag in the app | Controller and far hand can change value without a mouse wheel |

The new header has keyboard-operable named controls, visible focus, 44px targets and `aria-pressed` mode state. It introduces no animated mode transition or reduced-motion exception. The underlying spatial scene is not claimed to have full screen-reader or keyboard equivalents.

## Flat design references

| Surface | Observed reference | Room planner implementation |
| --- | --- | --- |
| Apps | Meta’s Navigator shows individual rounded-square app artwork, attached white names and the room between staggered rows. The active Library mark is a multicolored grid on a light disc. [April rollout image](https://uploads-us-west-2.insided.com/atmeta-en/attachment/8a8cb7e8e8388849.png) · [Meta developer example](https://developers.meta.com/vr/blog/build-faster-earn-more-new-tools-pre-launch-pricing-distribution-quest/) | Seven original illustrations form a 2–3–2 drawer. Each image and name share one target. A single neutral layer dims the background across both eye views while the drawer is open. The menu artwork and controls retain their brightness. Close or selection removes the layer and preserves the Lamp setting. An invisible hit surface protects the space between apps. |
| Lamp | The system brightness control uses a pill, a light filled rail, and a sun inside the thumb. Meta’s slider supports changing a continuous value throughout a drag. [Quest tutorial, 01:10](https://storage.ghost.io/c/2a/2f/2a2f38f0-4b71-407a-9c7e-18a9e2541980/content/media/2025/05/Horizon-OS-Navigator-tutorial.mp4#t=69,72) · [Meta slider guidance](https://developers.meta.com/vr/design/sliders/) | Press anywhere across the enlarged track to set the Lamp, then drag. The hit area is 46 mm tall in this unscaled fixture, up from 32 mm. Whole percentages are display precision. The underlying value and photographed-room brightness are continuous. |
| Catalog and toolbar | Meta separates window manipulation from content, and distinguishes normal, hovered, pressed and disabled buttons. [Windows](https://developers.meta.com/vr/design/windows/) · [Button states](https://developers.meta.com/vr/design/buttons_specs/) | Catalog uses a title, path, Back and single-surface rows. Only the targeted row changes tone. White grip strokes retain their wider hit areas. Place is the primary action; Rotate and Lock produce their original notices. Delete stays disabled. |

The 2–3–2 layout, room controls and demo action results belong to this comparison. Use the named app for free switching and the [comparison study](room-planner-study.md) for facilitator-controlled rounds.
