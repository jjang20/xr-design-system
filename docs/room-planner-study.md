# Room planner comparison study

Open `/study.html` on the local Vite server. The facilitator can choose **Random order**, **Flat first** or **Contour first**. Random order chooses the first condition once and presents the other second. Each round contains the whole Room planner, one interface at a time. The original `/` entry remains available.

The participant sees only Room planner, the round number, input guidance and action results. Interview questions and condition names are absent from the participant view. The facilitator's collapsed controls provide **Reset this round**, **Next round / Finish both rounds**, and **End session**. A reset recreates the condition, cancels old input, clears the notice, restores Catalog and transforms, restores the seven-app Dock and resets Lamp to 40%. No participant responses or telemetry are recorded.

## Shared content and results

| Part | Both conditions | Flat presentation |
| --- | --- | --- |
| Room | Original HDR, positions, camera and initial brightness | Same background |
| Catalog | Same four categories, nested data, leaf notices, maximum navigation depth, window move and uniform resize | Single page, explicit Back; idle rows share the panel color. White-stroke lower move grip and two corner grips retain transparent, full-size hit areas |
| Tools | Place, Rotate, Lock, disabled Delete; same action notices | Flat bar and buttons |
| Lamp | Starts at .4, changes the actual photographed-room brightness | Wide horizontal track, sun thumb, continuous fill and live percentage |
| Dock | Same seven apps and `Opened …` results; lower placement control; end controls resize the app layout and bar | Lower control bar with Apps; a spatial 2–3–2 honeycomb drawer with names, Close and selection-to-close; white-stroke placement/size grips |

`demo/room-planner-data.js` is also consumed by the original entry, so its tool/app content is shared. Catalog data and `catalogLevelLayout()` are shared. These remain demo actions, not furniture manipulation or launching external applications. Existing 3D app objects remain placeholders.

The original Catalog's layered Back / supported palm Push and the flat Catalog's same-pane Back are different navigation affordances. Flat grips do not copy Contour's glass deformation, magnification or overscroll springs. Flat Dock resizing uses the same existing size limits and scales the bar and drawer, with direct flat feedback. Apps opens at the current viewer pose and remains fixed in space. While open, Catalog/tools/Lamp are temporarily hidden and their input is cancelled; their content and values return on close. Hidden drawer targets are detached and disabled, and an invisible input shield blocks clicks through empty menu areas. A neutral layer dims the background behind the drawer, including the transparent frame used for alpha-blend passthrough. Opening and closing it preserves the Lamp setting. The initial drawer position leaves a visible gap above the bar; arbitrary user placement/size changes are not continuously auto-corrected. The entry does not adopt new global design-system rules.

## Input and setup

```sh
npm ci
npm run dev
# Open the printed local URL, then /study.html
```

For a secure network entry, use the existing `npm run dev:headset -- --host 0.0.0.0 --port <free-port> --strictPort`. Development certificate trust, network reachability and browser WebXR support remain separate prerequisites.

- **Mouse:** point/click actions. Drag the visible flat grips, original Contour edges/corners, and Dock controls. Drag empty space or use left/right arrow keys to look around. The Flat Apps bar is visible in the initial view. The Contour Dock retains its original lower location; look down to find it. Original Lamp supports wheel/depth drag. Press any point on the Flat Lamp track and drag horizontally.
- **XR:** the same `InputSystem`, local-floor session entry, optional hand tracking and near/far arbitration are used. Direct contact, semantic select and supported near pinch grips remain distinct. Native joint pinch is not promoted into universal far selection. The original ZSlider is reused unchanged.
- **Facilitator in XR:** leave the immersive view to access the launcher controls; returning to the page resets the current round. Round changes use a fresh instance. Recenter placement is computed from original local poses, not cumulatively from the previous reset. No in-headset DOM overlay or remote facilitator synchronization is implemented.
- **Access:** launcher controls have native keyboard focus, 44px minimum height and readable labels. The 3D canvas retains the original pointer/XR interaction model; it is not a keyboard/screen-reader equivalent for all scene controls.

MR retains the original Lamp behavior: it changes the virtual backdrop/glass lighting, not physical room lighting or headset system brightness. Physical Quest/controller/hand behavior, MR readability and comfort have not been established by desktop tests.

## Verification

`test/study.test.js` exercises public ray actions, both orders, Catalog navigation, inactive Delete, initial values, reset/retired results, idempotent viewer placement, all seven Flat Dock results and end-grip sizing/loss, hidden menu input exclusion, world-fixed menu placement, close/reset, matching idle colors and white-stroke grips. Node tests use the repository's existing graphics/text doubles; they are not rendered or device evidence.

```sh
npm test
npm run build
STUDY_URL=https://localhost:<port>/study.html node scripts/verify-study.mjs
```

The browser check launches its own Chrome, uses real mouse acquisition, inspects actual state and screenshots, checks both orders, Catalog/Back, Lamp/background, window move/resize, Dock/app/placement/size, Apps/Close/all-seven selections, matching root and subpage pixel colors, white-stroke acquisition/drag, reset, completion, the original entry, console errors and the mobile launcher. It closes its own browser and leaves the explicitly supplied server running. It does not enter XR. A finite CDP browser-frame recording of Apps → drawer → selection is encoded with the already-installed ffmpeg when run by the verification script.

### Visual and motion review

| Before | After | Why |
| --- | --- | --- |
| Seven app tiles always visible on a shelf | Discoverable Apps bar and a spatial 2–3–2 menu | Implements the requested drawer while preserving all seven results |
| Idle rows were lighter than their Catalog panel | Identical actual idle pixel tone; only the hovered/pressed row changes | Avoids an always-hovered appearance |
| Filled handle pads changed color on hover/grab | White strokes at all states with invisible full-size hit geometry | Preserves acquisition and manipulation without visible fill |
| Initial drawer overlapped the Apps bar | A small fixed upward offset at opening | Gives the default pose a visible gap; no continuous auto-repositioning |
| Repeated XR placement could reuse an already transformed pose | Rebuild placement from saved original poses | Avoids cumulative recenter displacement |
| End screen claimed both rounds finished even after early End | Neutral session-ended copy | Reflects either completion path accurately |

The [Flat design references](room-planner-app.md#flat-design-references) link each redesigned control to its visual source. Actual desktop screenshots were inspected for Catalog type hierarchy, flat versus glass distinction, tool spacing, disabled contrast, Dock labels/handles and launcher layout. Existing springs remain in the Contour condition; Flat adds no transition choreography. Reduced-motion behavior comes from the existing components. No claim of physical-device visual or motion validation is made.
