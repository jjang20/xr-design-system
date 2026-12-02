// R7 · XR lifecycle wiring used by main.js (and exercised as-is by tests).
// Losing the session's visibility or the viewer pose suspends input once per
// transition: in-progress presses and captures are cancelled without a
// release, held selects must be released before they can press again, and
// the Flat drawer closes as before. Open Catalog paths and results stay; the
// room is not reset. Consecutive null poses do not re-suspend.
// Returns a stop function: call it when that session ends. The session's
// own starting visibility is applied at once (a session may begin blurred).
export function watchSessionVisibility(session, app) {
  let hidden = false;
  const onChange = () => {
    if ((session.visibilityState ?? 'visible') === 'visible') { if (hidden) { hidden = false; app.resumeInput('hidden'); } return; }
    app.view?.dock.close?.();
    if (!hidden) { hidden = true; app.suspendInput('hidden'); } // visible-blurred counts as hidden
  };
  session.addEventListener('visibilitychange', onChange);
  onChange();
  return () => { session.removeEventListener('visibilitychange', onChange); if (hidden) { hidden = false; app.resumeInput('hidden'); } };
}

export class PoseGuard {
  constructor(app) { this.app = app; this.lost = false; }
  // A new or ended XR session starts with no pose loss of its own.
  reset() { if (this.lost) { this.lost = false; this.app.resumeInput('pose'); } }
  // Call once per animation frame with the XRFrame (or null) and its viewer pose.
  frame(frame, pose) {
    if (frame && !pose) {
      this.app.view?.dock.close?.();
      if (!this.lost) { this.lost = true; this.app.suspendInput('pose'); }
    } else if (pose && this.lost) { this.lost = false; this.app.resumeInput('pose'); }
  }
}
