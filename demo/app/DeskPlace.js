import * as THREE from 'three';

// R2 · app-only desk memory. One explicitly set place ("desk") is kept as
// a WebXR persistent anchor handle plus the Catalog pose in that anchor's
// local frame. A later session restores that handle and places the existing
// Catalog only from the anchor's tracked pose in the current reference
// space. Previous-session coordinates, ray depth and the default viewer
// placement never count as a restored desk.
export const DESK_KEY = 'contour.room-planner.place.desk.v1';
export const DESK_RETIRED_KEY = 'contour.room-planner.place.retired.v1';
export const DESK_VERSION = 1;
export const DESK_SEARCH_SLOW_MS = 10000; // Waiting UX only, never a room verdict.
export const DESK_LOCATE_TIMEOUT_MS = 5000;

const ACTIVE = new Set(['searching', 'attached', 'lost']);
const errorName = error => error?.name || (typeof error === 'string' ? error : 'Error');
const finite = values => values.every(Number.isFinite);

export function readDeskRecord(storage) {
  if (!storage) return { status: 'storage-error', error: 'StorageUnavailable' };
  let raw;
  try { raw = storage.getItem(DESK_KEY); } catch (error) { return { status: 'storage-error', error: errorName(error) }; }
  if (raw == null) return { status: 'none' };
  try {
    const r = JSON.parse(raw), p = r?.offset?.position, q = r?.offset?.quaternion;
    if (r?.version !== DESK_VERSION || r.place !== 'desk' || typeof r.handle !== 'string' || !r.handle
      || !Array.isArray(p) || p.length !== 3 || !finite(p) || !Array.isArray(q) || q.length !== 4 || !finite(q)
      || Math.abs(Math.hypot(...q) - 1) > 1e-3) return { status: 'corrupt' };
    return { status: 'ok', record: r };
  } catch { return { status: 'corrupt' }; }
}

const offsetMatrix = record => new THREE.Matrix4().compose(new THREE.Vector3(...record.offset.position),
  new THREE.Quaternion(...record.offset.quaternion).normalize(), new THREE.Vector3(1, 1, 1));
const rigid = matrix => {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  matrix.decompose(p, q, s);
  return new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
};
export function yawOf(head) {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion()));
  return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-f.x, -f.z));
}

// The marked point is the current-session input the user aligns with the
// desk: a controller's tracked grip, or a hand's pinch point (the select
// gesture closes index and thumb there).
export function deskPointOf(source) {
  if (!source?.connected) return null;
  let point = null;
  if (source.handSource) {
    const index = source.hand.joints?.['index-finger-tip'], thumb = source.hand.joints?.['thumb-tip'];
    if (source.hand.visible && index?.visible && thumb?.visible)
      point = index.getWorldPosition(new THREE.Vector3()).lerp(thumb.getWorldPosition(new THREE.Vector3()), .5);
  } else if (source.grip.visible) point = source.grip.getWorldPosition(new THREE.Vector3());
  return point && finite(point.toArray()) ? point : null;
}

const defaultTransform = (p, q) => new globalThis.XRRigidTransform({ x: p.x, y: p.y, z: p.z, w: 1 }, { x: q.x, y: q.y, z: q.z, w: q.w });

// One line each in the XR status strip (about 55 characters at most).
const TEXT = {
  idle: has => has ? 'Desk saved. Open on desk places the Catalog there.' : 'No desk set. Place the Catalog, then choose Set desk.',
  marking: 'Hold controller or pinch at the desk corner, then select.',
  saving: 'Saving desk…',
  saved: 'Desk saved. The Catalog keeps this spot.',
  searching: 'Finding your desk…',
  slow: 'Still looking. Face your desk, or choose Cancel.',
  attached: 'Catalog is on your desk.',
  lost: 'Desk not visible. The Catalog waits until it is found.',
  detached: 'Moved off the desk. The desk stays saved.',
  cancelled: 'Stopped. The Catalog is not on the desk.',
  setupStopped: 'Desk setup stopped. Nothing was saved.',
  setupStoppedKept: 'Desk setup stopped. The saved desk is kept.',
  forgotten: 'Desk forgotten.',
};
// Each stage has its own lead so the visible line names stage and error.
const FAIL = {
  support: 'Desk memory unavailable',
  busy: 'Finish desk setup first',
  record: 'No saved desk',
  restore: 'Saved desk not found',
  create: 'Desk point not set',
  locate: 'Desk point not located',
  persist: 'Desk handle not saved',
  storage: 'Desk record not stored',
  forget: 'Desk not forgotten',
};

export class DeskPlace extends THREE.EventDispatcher {
  constructor({ storage, getView, getSources = () => [], makeTransform = defaultTransform, now = () => performance.now() }) {
    super();
    Object.assign(this, { storage, getView, getSources, makeTransform, now });
    this.epoch = 0;        // XR session owner; bumps on begin and end.
    this.token = 0;        // Placement owner; bumps on new open/cancel/reset/end.
    this.resets = 0;       // Reference-space resets (recenter) in this session.
    this.xr = null;
    this.anchors = new Map();
    this.restoring = new Map();
    this.place = { state: 'off' };
    this.reg = { state: 'idle' };
    this.holding = false;
    this.lastWorld = null;
    this.markers = [];
    this.placements = 0;   // Catalog transforms written from a tracked anchor pose.
    this.status = { state: 'off', text: '' };
  }

  get catalog() { return this.getView?.()?.catalog ?? null; }
  get available() { return !!this.xr && this.xr.support.state !== 'unsupported'; }
  get busy() { return this.reg.state !== 'idle'; }
  // What the first desk button offers: Cancel while a setup is in flight or a
  // placement is still searching or lost, independent of the last message.
  get cancellable() { return ['marking', 'creating', 'locating', 'persisting'].includes(this.reg.state) || ['searching', 'lost'].includes(this.place.state); }

  // ---- XR session lifetime -------------------------------------------------
  beginSession(session, mode) {
    this.endSession({ silent: true });
    const epoch = ++this.epoch;
    let support;
    const enabled = session?.enabledFeatures;
    if (mode !== 'immersive-ar') support = { state: 'unsupported', reason: 'NotImmersiveAR' };
    else if (enabled && !Array.from(enabled).includes('anchors')) support = { state: 'unsupported', reason: 'AnchorsNotGranted' };
    else if (typeof session?.restorePersistentAnchor !== 'function' || typeof session?.deletePersistentAnchor !== 'function')
      support = { state: 'unsupported', reason: 'PersistentAnchorsUnavailable' };
    else support = { state: enabled ? 'granted' : 'unconfirmed' }; // API present; enabledFeatures not reported.
    this.xr = { session, mode, epoch, support };
    this.resets = 0;
    if (support.state !== 'unsupported') { this.retryRetired(session, epoch); this.prepare(); }
    this.report(support.state === 'unsupported'
      ? { state: 'unsupported', stage: 'support', error: support.reason, text: `${FAIL.support}: ${support.reason}.` }
      : this.idleStatus());
    return support;
  }
  endSession({ silent = false } = {}) {
    if (!this.xr && !silent) return;
    this.epoch++; this.token++;
    this.releaseHold();
    this.place = { state: 'off' }; this.reg = { state: 'idle' };
    this.anchors.clear(); this.restoring.clear(); this.tracked = null; this.restoreErrors = new Map();
    this.markers = []; this.lastWorld = null; this.xr = null;
    if (!silent) this.report({ state: 'off', text: '' });
  }
  noteReferenceReset() {
    this.resets++;
    // A recenter needs a fresh pose in the new space before the desk counts.
    if (this.place.state === 'attached') { this.place.state = 'lost'; this.hold(); this.report({ state: 'lost', text: TEXT.lost }); }
  }

  // Warm the saved desk for this session: restore its handle only. Nothing is
  // placed, hidden or reported; a later Open or voice command uses it.
  prepare() {
    const read = readDeskRecord(this.storage), list = this.xr?.session.persistentAnchors;
    if (read.status !== 'ok' || this.busy || (list && !Array.from(list).includes(read.record.handle))) return;
    this.restore(read.record.handle, { quiet: true });
  }
  // The saved desk as the voice context sees it, from this session only.
  // 'ready' only while its anchor was tracked in the latest frame.
  // `lang` only picks the label shown in a "Which desk?" question.
  voicePlaces(lang) {
    const read = readDeskRecord(this.storage);
    if (read.status === 'none' || read.status === 'storage-error') return [];
    const place = status => [{ id: 'desk', kind: 'desk', label: String(lang ?? '').toLowerCase().startsWith('en') ? 'My desk' : '내 책상', aliases: ['책상', '내 책상', '데스크', 'desk'], status }];
    if (read.status === 'corrupt') return place('invalid');
    if (!this.xr) return place('untracked');
    if (this.xr.support.state === 'unsupported') return place(this.xr.support.reason === 'AnchorsNotGranted' ? 'denied' : 'untracked');
    const handle = read.record.handle, list = this.xr.session.persistentAnchors;
    if (list && !Array.from(list).includes(handle)) return place('missing');
    const t = this.tracked;
    if (t?.handle === handle && t.epoch === this.epoch && t.frame === this.frames && t.resets === this.resets) return place('ready');
    if (this.anchors.has(handle)) return place('untracked');
    if (this.restoring.has(handle)) return place('restoring');
    // A finished restore that failed is not "restoring": report its cause.
    const failed = this.restoreErrors?.get(handle);
    if (failed) return place(failed === 'NotAllowedError' || failed === 'SecurityError' ? 'denied' : failed === 'NotFoundError' ? 'missing' : 'untracked');
    return place('untracked');
  }
  // Voice: place the existing Catalog on the saved desk now, from the pose
  // tracked in the latest frame. Returns false (changing nothing) otherwise.
  openNow() {
    if (this.voicePlaces()[0]?.status !== 'ready' || this.busy) return false;
    const read = readDeskRecord(this.storage);
    this.token++;
    this.place = { state: 'attached', token: this.token, handle: read.record.handle, offset: offsetMatrix(read.record), since: this.now(), slow: false };
    this.lastWorld = this.tracked.world.clone().multiply(this.place.offset);
    this.apply(this.lastWorld);
    this.releaseHold();
    this.report({ state: 'attached', text: TEXT.attached });
    return true;
  }

  // ---- Command seam (UI buttons, test commands, later R4 speech) -----------
  command(cmd = {}) {
    if (cmd.place !== 'desk') return { accepted: false, error: 'UnknownPlace' };
    switch (cmd.action) {
      case 'open': return cmd.target === 'catalog' ? this.open() : { accepted: false, error: 'UnknownTarget' };
      case 'register': return this.register();
      case 'forget': return this.forget();
      case 'cancel': return this.cancel('cancel');
      default: return { accepted: false, error: 'UnknownAction' };
    }
  }

  open() {
    const gate = this.gate();
    if (gate) return gate;
    const read = readDeskRecord(this.storage);
    if (read.status === 'storage-error') return this.fail('storage', read.error);
    if (read.status === 'none') return this.fail('record', 'Unregistered', 'Choose Set desk.');
    if (read.status === 'corrupt') return this.fail('record', 'CorruptRecord', 'Set desk again.');
    const handle = read.record.handle, list = this.xr.session.persistentAnchors;
    // Never substitute another handle from the list.
    if (list && !Array.from(list).includes(handle)) return this.fail('restore', 'HandleNotFound', 'Set desk again.');
    if (ACTIVE.has(this.place.state) && this.place.handle === handle) return { accepted: true, duplicate: true, state: this.place.state };
    this.token++;
    this.place = { state: 'searching', token: this.token, handle, offset: offsetMatrix(read.record), since: this.now(), slow: false };
    this.hold();
    this.restore(handle);
    this.report({ state: 'searching', text: TEXT.searching });
    return { accepted: true, state: 'searching' };
  }

  register() {
    const gate = this.gate();
    if (gate) return gate;
    this.cancel('register', { silent: true });
    this.reg = { state: 'marking', armed: new Set() };
    this.report({ state: 'marking', text: TEXT.marking });
    return { accepted: true, state: 'marking' };
  }

  forget() {
    const gate = this.gate();
    if (gate) return gate;
    const read = readDeskRecord(this.storage);
    if (read.status === 'storage-error') return this.fail('storage', read.error);
    if (read.status === 'none') { this.report(this.idleStatus()); return { accepted: true, state: 'none' }; }
    this.cancel('forget', { silent: true });
    const epoch = this.epoch, session = this.xr.session;
    const handle = read.status === 'ok' ? read.record.handle : null;
    const reg = this.reg = { state: 'forgetting' };
    const list = session.persistentAnchors;
    const known = handle && (!list || Array.from(list).includes(handle));
    const removeRecord = () => {
      if (epoch !== this.epoch || this.reg !== reg) return;
      this.reg = { state: 'idle' };
      if (handle) { this.anchors.get(handle)?.delete?.(); this.anchors.delete(handle); }
      try { this.storage.removeItem(DESK_KEY); } catch (error) { this.fail('storage', errorName(error), 'Try again.'); return; }
      this.report({ state: 'forgotten', text: TEXT.forgotten });
    };
    if (!known) { removeRecord(); return { accepted: true, state: 'forgetting' }; }
    this.call(() => session.deletePersistentAnchor(handle)).then(removeRecord, error => {
      if (epoch !== this.epoch || this.reg !== reg) return;
      this.reg = { state: 'idle' };
      this.fail('forget', errorName(error), 'Kept; try again.');
    });
    this.report({ state: 'forgetting', text: 'Forgetting desk…' });
    return { accepted: true, state: 'forgetting' };
  }

  // Ends marking, an unfinished registration or any placement request.
  // A saved registration stays. An accepted Cancel of an in-flight Set desk
  // keeps the previous desk; late anchor/handle results are only cleaned up.
  // Forget cannot be undone once its delete was requested.
  cancel(reason = 'cancel', { silent = false } = {}) {
    const user = reason === 'cancel';
    if (user && this.reg.state === 'forgetting') return { accepted: false, error: 'ForgetInProgress', state: 'forgetting' };
    this.token++;
    const was = this.place.state;
    // Reset ends marking only; a user Cancel also stops an unfinished save.
    const setup = this.reg.state === 'marking' || (user && this.reg.state !== 'idle') ? this.reg.state : 'idle';
    if (setup !== 'idle') {
      this.reg.anchor?.delete?.(); // locating/persisting: release the unsaved anchor now
      this.reg = { state: 'idle' };   // any later create/persist result is stale
    }
    this.markers = [];
    this.place = { state: 'off' };
    this.lastWorld = null;
    this.releaseHold();
    if (!silent && (setup !== 'idle' || was !== 'off')) {
      const saved = readDeskRecord(this.storage).status === 'ok';
      this.report(setup !== 'idle' && setup !== 'marking' ? { state: 'cancelled', text: saved ? TEXT.setupStoppedKept : TEXT.setupStopped }
        : ACTIVE.has(was) && reason === 'cancel' ? { state: 'cancelled', text: TEXT.cancelled } : this.idleStatus());
    }
    return { accepted: true, state: 'off', ...(setup !== 'idle' ? { cancelled: setup } : {}) };
  }

  gate() {
    if (!this.xr) return this.fail('support', 'NotInXR', 'Enter XR first.');
    if (this.xr.support.state === 'unsupported') return this.fail('support', this.xr.support.reason);
    if (this.busy) return this.fail('busy', `Desk${this.reg.state[0].toUpperCase()}${this.reg.state.slice(1)}`);
    return null;
  }

  // ---- Per-frame work before hit testing ------------------------------------
  // claimChrome(source) decides on this frame's poses, after chrome placement
  // and before hit testing, whether a fresh select belongs to app chrome (and
  // hands it to UI). releaseSource drops any UI probe a source fed before its
  // select became the desk's.
  frame(frame, referenceSpace, head, { claimChrome = () => false, releaseSource = () => {} } = {}) {
    if (!this.xr || !frame || !referenceSpace) return;
    this.frames = (this.frames ?? 0) + 1;
    // The saved desk's anchor pose in THIS frame, whether or not it is shown.
    const saved = readDeskRecord(this.storage), anchor = saved.status === 'ok' ? this.anchors.get(saved.record.handle) : null;
    const pose = anchor ? this.poseOf(frame, anchor, referenceSpace) : null;
    this.tracked = pose ? { handle: saved.record.handle, world: pose, frame: this.frames, resets: this.resets, epoch: this.epoch } : null;
    this.frameRegistration(frame, referenceSpace, head, claimChrome, releaseSource);
    this.framePlacement(frame, referenceSpace);
  }

  poseOf(frame, anchor, space) {
    if (!anchor) return null;
    if (frame.trackedAnchors && !frame.trackedAnchors.has(anchor)) return null;
    let pose;
    try { pose = frame.getPose(anchor.anchorSpace, space); } catch { return null; }
    if (!pose || pose.emulatedPosition) return null;
    const m = new THREE.Matrix4().fromArray(pose.transform.matrix);
    return finite(m.elements) ? rigid(m) : null;
  }

  framePlacement(frame, space) {
    const p = this.place;
    if (!ACTIVE.has(p.state)) return;
    const world = this.poseOf(frame, this.anchors.get(p.handle), space);
    if (!world) {
      if (p.state === 'attached') { p.state = 'lost'; this.hold(); this.report({ state: 'lost', text: TEXT.lost }); }
      else if (p.state === 'searching' && !p.slow && this.now() - p.since >= DESK_SEARCH_SLOW_MS) {
        p.slow = true; this.report({ state: 'searching', slow: true, text: TEXT.slow });
      }
      return;
    }
    this.lastWorld = world.multiply(p.offset);
    this.apply(this.lastWorld);
    if (p.state !== 'attached') { p.state = 'attached'; this.releaseHold(); this.report({ state: 'attached', text: TEXT.attached }); }
  }

  apply(world) {
    const catalog = this.catalog;
    if (!catalog) return;
    const parent = catalog.parent;
    parent?.updateMatrixWorld(true);
    const local = parent ? parent.matrixWorld.clone().invert().multiply(world) : world.clone();
    const s = new THREE.Vector3();
    local.decompose(catalog.position, catalog.quaternion, s); // Scale stays the window's own.
    catalog.updateMatrixWorld(true);
    this.placements++;
  }

  frameRegistration(frame, space, head, claimChrome = () => false, releaseSource = () => {}) {
    const reg = this.reg;
    if (reg.state === 'marking') {
      this.markers = [];
      for (const source of this.getSources()) {
        const point = deskPointOf(source);
        if (point) this.markers.push({ id: source.id, point });
        if (!source.selecting) { reg.armed.add(source.id); continue; }
        if (!reg.armed.delete(source.id)) continue; // only a fresh select
        if (claimChrome(source)) continue; // e.g. Cancel under the ray in this frame
        if (point) { releaseSource(source); this.confirm(source, point, frame, space, head); return; }
      }
    } else if (reg.state === 'locating') {
      if (this.resets !== reg.resets) { this.failRegistration(reg, 'locate', 'ReferenceSpaceReset', 'Set desk again.'); return; }
      const pose = this.poseOf(frame, reg.anchor, space);
      if (!pose) {
        if (this.now() - reg.since >= DESK_LOCATE_TIMEOUT_MS) this.failRegistration(reg, 'locate', 'AnchorNotTracked');
        return;
      }
      reg.offset = pose.invert().multiply(reg.snapshot);
      reg.state = 'persisting';
      this.call(() => reg.anchor.requestPersistentHandle()).then(handle => this.persisted(reg, handle),
        error => this.failRegistration(reg, 'persist', errorName(error)));
    }
  }

  confirm(source, point, frame, space, head) {
    source.resetBlocked = true; // This held select belongs to the desk, not to UI.
    this.markers = [];
    const catalog = this.catalog;
    if (!catalog) { this.reg = { state: 'idle' }; this.fail('create', 'NoCatalog'); return; }
    catalog.updateMatrixWorld(true);
    const snapshot = rigid(catalog.matrixWorld);
    const rotation = yawOf(head);
    if (typeof frame.createAnchor !== 'function') { this.reg = { state: 'idle' }; this.fail('create', 'NotSupportedError'); return; }
    const reg = this.reg = { state: 'creating', epoch: this.epoch, token: this.token, resets: this.resets, snapshot };
    this.report({ state: 'saving', text: TEXT.saving });
    this.call(() => frame.createAnchor(this.makeTransform(point, rotation), space)).then(anchor => {
      if (this.stale(reg)) { anchor?.delete?.(); return; }
      if (!anchor?.anchorSpace) { this.failRegistration(reg, 'create', 'NoAnchor'); return; }
      Object.assign(reg, { state: 'locating', anchor, since: this.now() });
    }, error => this.failRegistration(reg, 'create', errorName(error)));
  }

  persisted(reg, handle) {
    const session = this.xr?.session;
    if (this.stale(reg)) {
      reg.anchor?.delete?.();
      if (typeof handle === 'string' && reg.epoch === this.epoch) this.call(() => session.deletePersistentAnchor(handle)).catch(() => this.addRetired(handle));
      else if (typeof handle === 'string') this.addRetired(handle);
      return;
    }
    if (typeof handle !== 'string' || !handle) { this.failRegistration(reg, 'persist', 'NoHandle'); return; }
    const previous = readDeskRecord(this.storage);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    reg.offset.decompose(p, q, s);
    const record = { version: DESK_VERSION, place: 'desk', handle, offset: { position: p.toArray(), quaternion: q.normalize().toArray() } };
    try {
      if (!this.storage) throw Object.assign(new Error('No storage'), { name: 'StorageUnavailable' });
      this.storage.setItem(DESK_KEY, JSON.stringify(record));
    } catch (error) {
      // Keep the previous registration; clean up only the new, unused handle.
      this.call(() => session.deletePersistentAnchor(handle)).catch(() => this.addRetired(handle));
      this.failRegistration(reg, 'storage', errorName(error), previous.status === 'ok' ? 'Previous desk kept.' : '');
      return;
    }
    this.reg = { state: 'idle' };
    this.anchors.set(handle, reg.anchor);
    if (previous.status === 'ok' && previous.record.handle !== handle) {
      const old = previous.record.handle;
      this.anchors.get(old)?.delete?.(); this.anchors.delete(old);
      this.call(() => session.deletePersistentAnchor(old)).catch(() => this.addRetired(old));
    }
    if (reg.token === this.token) {
      this.place = { state: 'attached', token: this.token, handle, offset: reg.offset.clone(), since: this.now() };
      this.lastWorld = reg.snapshot.clone();
    }
    this.report({ state: 'saved', text: TEXT.saved });
  }

  failRegistration(reg, stage, error, hint = '') {
    reg.anchor?.delete?.();
    if (this.stale(reg)) return;
    this.reg = { state: 'idle' };
    this.fail(stage, error, hint);
  }
  stale(reg) { return reg.epoch !== this.epoch || this.reg !== reg; }

  // ---- Restore and holds -----------------------------------------------------
  restore(handle, { quiet = false } = {}) {
    if (this.anchors.has(handle) || this.restoring.has(handle)) return; // one request per handle and session
    const epoch = this.epoch, session = this.xr.session;
    this.restoreErrors?.delete(handle); // a retry (e.g. Open on desk) starts fresh
    const request = this.call(() => session.restorePersistentAnchor(handle));
    this.restoring.set(handle, request);
    request.then(anchor => {
      if (epoch !== this.epoch) { anchor?.delete?.(); return; } // ended session or replaced owner
      this.restoring.delete(handle);
      if (!anchor?.anchorSpace) { this.restoreFailed(handle, 'NoAnchor'); return; }
      this.anchors.set(handle, anchor);
    }, error => {
      if (epoch !== this.epoch) return;
      this.restoring.delete(handle);
      (this.restoreErrors ??= new Map()).set(handle, errorName(error));
      this.restoreFailed(handle, errorName(error));
    });
  }
  restoreFailed(handle, error) {
    if (this.place.handle !== handle || !ACTIVE.has(this.place.state)) return;
    this.place = { state: 'off' }; this.token++;
    this.releaseHold();
    this.fail('restore', error, 'Catalog not moved.');
  }

  hold() {
    const catalog = this.catalog;
    this.holding = true;
    if (!catalog) return;
    catalog.resetInteraction?.();
    catalog.traverse(o => { if (o.isInteractable) { o.probes = []; o.grab = null; o.press?.update(0, null, false); o.clearHoverFeedback?.(); } });
    catalog.visible = false;
  }
  releaseHold() {
    if (!this.holding) return;
    this.holding = false;
    const view = this.getView?.();
    if (view?.catalog) view.catalog.visible = !view.dock?.opened;
  }

  // Called after the view's own update (Dock menu close re-shows the Catalog)
  // and after a mode replacement, so a held Catalog never renders in front.
  afterUpdate() {
    const catalog = this.catalog;
    if (!catalog) return;
    if (this.holding) catalog.visible = false;
    const held = catalog.controls?.held;
    if (this.place.state === 'attached' && held?.moved && !held.resize) {
      this.place.state = 'detached';
      this.report({ state: 'detached', text: TEXT.detached });
    }
  }
  bindView() {
    if (this.holding) this.hold();
    else if (this.place.state === 'attached' && this.lastWorld) this.apply(this.lastWorld);
    else if (this.place.state === 'detached') this.place = { state: 'off' }; // fresh Catalog
  }
  // Between frames, a select during marking may prime UI only when the ray
  // already rests on app chrome; the next frame re-checks ownership.
  guardSelects(isChromeAim, isChromeOwned = () => false) {
    for (const source of this.getSources()) {
      const guard = this.reg.state === 'marking' && !isChromeAim(source) && !isChromeOwned(source);
      if (guard) source.resetBlocked = true;
      source.deskGuarded = guard;
    }
  }

  // ---- Helpers ---------------------------------------------------------------
  retryRetired(session, epoch) {
    let list;
    try { list = JSON.parse(this.storage?.getItem(DESK_RETIRED_KEY) ?? '[]'); } catch { return; }
    if (!Array.isArray(list) || !list.length) return;
    const known = session.persistentAnchors ? new Set(Array.from(session.persistentAnchors)) : null;
    for (const handle of list) {
      if (typeof handle !== 'string') { this.dropRetired(handle); continue; }
      if (known && !known.has(handle)) { this.dropRetired(handle); continue; }
      this.call(() => session.deletePersistentAnchor(handle)).then(() => { if (epoch === this.epoch) this.dropRetired(handle); }, () => {});
    }
  }
  addRetired(handle) { this.editRetired(list => list.includes(handle) ? list : [...list, handle]); }
  dropRetired(handle) { this.editRetired(list => list.filter(h => h !== handle)); }
  editRetired(change) {
    try {
      const list = JSON.parse(this.storage?.getItem(DESK_RETIRED_KEY) ?? '[]');
      const next = change(Array.isArray(list) ? list : []);
      if (next.length) this.storage.setItem(DESK_RETIRED_KEY, JSON.stringify(next));
      else this.storage.removeItem?.(DESK_RETIRED_KEY);
    } catch { /* Retired cleanup is best effort. */ }
  }
  call(fn) { try { return Promise.resolve(fn()); } catch (error) { return Promise.reject(error); } }
  idleStatus() {
    const has = readDeskRecord(this.storage).status === 'ok';
    return { state: 'idle', registered: has, text: TEXT.idle(has) };
  }
  fail(stage, error, hint = '') {
    const text = `${FAIL[stage] ?? 'Desk failed'}: ${error}.${hint ? ' ' + hint : ''}`;
    this.report({ state: 'failed', stage, error, hint, text });
    return { accepted: false, stage, error };
  }
  report(status) { this.status = status; this.dispatchEvent({ type: 'desk', ...status }); }
}
