import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession, MODE_KEY } from '../demo/app/AppSession.js';
import { DESK_KEY, DESK_RETIRED_KEY, DESK_SEARCH_SLOW_MS } from '../demo/app/DeskPlace.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));

// Fake WebXR Anchors with an origin-scoped device store shared across
// sessions. Each session has its own reference-space origin in the room
// (refToRoom). Only anchor poses connect sessions; nothing else carries over.
globalThis.XRRigidTransform ??= class { constructor(position, orientation) { Object.assign(this, { position, orientation }); } };
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const named = name => Object.assign(new Error(name), { name });
const pose = (x, y, z, yaw = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
  new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));

class Device {
  constructor() { this.store = new Map(); this.n = 0; this.calls = { create: 0, persist: 0, restore: [], delete: [] }; }
}
class FakeAnchor {
  constructor(session, room) { this.session = session; this.room = room.clone(); this.anchorSpace = { anchor: this }; this.deleted = false; session.live.push(this); }
  delete() { this.deleted = true; }
  requestPersistentHandle() {
    const d = this.session.device; d.calls.persist++;
    if (d.failPersist) return Promise.reject(named(d.failPersist));
    const id = `uuid-${++d.n}`;
    d.store.set(id, this.room.clone());
    return (d.persistGate?.promise ?? Promise.resolve()).then(() => id);
  }
}
class FakeSession {
  constructor(device, refToRoom, { features = ['local-floor', 'hand-tracking', 'anchors'], api = true } = {}) {
    Object.assign(this, { device, refToRoom, enabledFeatures: features, live: [], tracking: true, restoreGate: null });
    if (!api) return;
    this.restorePersistentAnchor = uuid => {
      device.calls.restore.push(uuid);
      const finish = () => {
        if (this.restoreFail) throw named(this.restoreFail);
        const room = device.store.get(uuid);
        if (!room) throw named('NotFoundError');
        const anchor = new FakeAnchor(this, this.restoreRoom ?? room); anchor.restored = uuid; return anchor;
      };
      return this.restoreGate ? this.restoreGate.promise.then(finish) : Promise.resolve().then(finish);
    };
    this.deletePersistentAnchor = uuid => {
      device.calls.delete.push(uuid);
      if (device.failDelete) return Promise.reject(named(device.failDelete));
      device.store.delete(uuid); return Promise.resolve();
    };
  }
  get persistentAnchors() { return [...this.device.store.keys()]; }
  frame({ createAnchor = true } = {}) {
    const session = this;
    return {
      trackedAnchors: new Set(this.tracking ? this.live.filter(a => !a.deleted) : []),
      getPose(space) {
        const m = session.refToRoom.clone().invert().multiply(space.anchor.room);
        return { transform: { matrix: m.toArray() }, emulatedPosition: false };
      },
      ...(createAnchor ? { createAnchor(transform) {
        session.device.calls.create++;
        if (session.device.failCreate) return Promise.reject(named(session.device.failCreate));
        const t = new THREE.Matrix4().compose(new THREE.Vector3(transform.position.x, transform.position.y, transform.position.z),
          new THREE.Quaternion(transform.orientation.x, transform.orientation.y, transform.orientation.z, transform.orientation.w), new THREE.Vector3(1, 1, 1));
        return Promise.resolve(new FakeAnchor(session, session.refToRoom.clone().multiply(t)));
      } } : {}),
    };
  }
}
const memory = (data = new Map(), fail = {}) => ({ data, getItem: k => { if (fail.get) throw named(fail.get); return data.get(k) ?? null; },
  setItem: (k, v) => { if (fail.set?.(k)) throw named('QuotaExceededError'); data.set(k, v); }, removeItem: k => { if (fail.remove) throw named(fail.remove); data.delete(k); } });

function rig({ storage = memory(), mode } = {}) {
  if (mode) storage.data.set(MODE_KEY, mode);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const app = new AppSession({ T, scene, camera, input, storage, setBrightness() {} });
  const events = []; app.addEventListener('desk', e => events.push({ ...e }));
  const head = new THREE.Object3D();
  const src = input.xr[0]; src.ray.visible = src.grip.visible = true; src.hand.joints = {};
  src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'left' } });
  const r = { app, scene, input, src, head, storage, events, session: null, ref: { type: 'local-floor' }, frameOptions: {} };
  r.tick = (n = 1) => {
    for (let i = 0; i < n; i++) {
      head.updateMatrixWorld(true); app.prepareHead(head); scene.updateMatrixWorld(true);
      if (r.session) app.prepareXRFrame(r.session.frame(r.frameOptions), r.ref, head);
      scene.updateMatrixWorld(true); input.update(); app.update(1 / 60, head);
    }
  };
  // Physical head pose in the room, converted into this session's reference space.
  r.enter = (session, headRoom = pose(0, 1.6, 0), xrMode = 'immersive-ar') => {
    r.session = session;
    session.refToRoom.clone().invert().multiply(headRoom).decompose(head.position, head.quaternion, head.scale);
    head.updateMatrixWorld(true);
    app.setImmersive(true, head); // first viewer pose
    app.beginXRSession(session, xrMode);
    r.tick();
  };
  r.recenter = headRoom => {
    r.session.refToRoom.clone().invert().multiply(headRoom).decompose(head.position, head.quaternion, head.scale);
    head.updateMatrixWorld(true); app.setImmersive(true, head); r.tick();
  };
  r.leave = () => { app.endXRSession(); app.setImmersive(false); app.request('reset'); r.session = null; app.update(0, head); };
  // From the head, or from 30 cm in front of the target's face (front: true).
  r.aim = (object, point = new THREE.Vector3(0, 0, object.frontZ ?? object.t ?? 0), { front = false } = {}) => {
    scene.updateMatrixWorld(true);
    const world = object.localToWorld(point.clone());
    const origin = front ? world.clone().add(new THREE.Vector3(0, 0, 1).transformDirection(object.matrixWorld).multiplyScalar(.3))
      : head.getWorldPosition(new THREE.Vector3());
    src.ray.position.copy(origin); src.grip.position.copy(origin);
    src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.sub(origin).normalize()); src.grip.quaternion.copy(src.ray.quaternion);
    r.tick();
  };
  r.edge = down => { src.ray.dispatchEvent({ type: down ? 'selectstart' : 'selectend' }); r.tick(); };
  r.click = (object, point) => { r.aim(object, point); r.edge(true); r.edge(false); r.tick(60); };
  // Controller grip held at a world (reference-space) point, ray pointing down at the desk.
  r.holdAt = point => {
    src.grip.position.copy(point); src.ray.position.copy(point);
    src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)); src.grip.quaternion.copy(src.ray.quaternion);
    r.tick();
  };
  r.roomPoseOf = object => { scene.updateMatrixWorld(true); return r.session.refToRoom.clone().multiply(object.matrixWorld); };
  r.items = () => input.collect().items;
  return r;
}
const near = (a, b, eps = 1e-6) => {
  const pa = new THREE.Vector3(), qa = new THREE.Quaternion(), pb = new THREE.Vector3(), qb = new THREE.Quaternion(), s = new THREE.Vector3();
  a.decompose(pa, qa, s); b.decompose(pb, qb, s);
  return pa.distanceTo(pb) < eps && qa.angleTo(qb) < eps;
};
const CORNER_ROOM = new THREE.Vector3(.25, .74, -.75);
const ORIGIN_B = pose(1.2, 0, -.4, .9);

// Session A: register with the real Catalog pose and a tracked controller grip.
async function registerDesk(r, device, { refToRoom = new THREE.Matrix4() } = {}) {
  const session = new FakeSession(device, refToRoom);
  r.enter(session);
  assert.equal(r.app.deskChrome.visible, true, 'desk chrome only in an anchors-capable AR session');
  r.click(r.app.deskChrome.buttons[0]); // Set desk
  assert.equal(r.app.desk.reg.state, 'marking');
  r.holdAt(CORNER_ROOM.clone().applyMatrix4(refToRoom.clone().invert()));
  assert.ok(r.app.deskChrome.markers[0].visible, 'marker shows the tracked point that will be recorded');
  const notice = r.app.view.notice;
  r.edge(true); await flush(); r.tick(); await flush(); r.tick();
  r.edge(false);
  assert.equal(r.app.view.notice, notice, 'the confirming select did not reach room UI');
  return session;
}

test('desk set in session A opens on the same physical spot in session B after origin+yaw and viewer changes', async () => {
  const device = new Device(), r = rig();
  try {
    const a = await registerDesk(r, device);
    assert.equal(r.app.desk.status.state, 'saved', JSON.stringify(r.app.desk.status));
    assert.equal(r.app.desk.place.state, 'attached', 'the Catalog now follows the new desk anchor');
    const record = JSON.parse(r.storage.data.get(DESK_KEY));
    assert.deepEqual(Object.keys(record).sort(), ['handle', 'offset', 'place', 'version'], 'no session coordinates are stored');
    assert.equal(record.place, 'desk'); assert.equal(record.version, 1); assert.ok(device.store.has(record.handle));
    const catalogRoomA = r.roomPoseOf(r.app.view.catalog), scale = r.app.view.catalog.scale.x;
    assert.ok(near(device.store.get(record.handle).clone().invert().multiply(catalogRoomA),
      new THREE.Matrix4().compose(new THREE.Vector3(...record.offset.position), new THREE.Quaternion(...record.offset.quaternion), new THREE.Vector3(1, 1, 1))),
    'offset is the Catalog pose in the anchor frame');
    assert.ok(a.live.every(x => !x.deleted));
    r.leave();

    // Session B: moved and turned origin, different standing pose. Old pose absent.
    const b = new FakeSession(device, ORIGIN_B.clone());
    b.restoreGate = deferred();
    r.enter(b, pose(.3, 1.6, .1));
    const viewer = r.app.view.catalog.matrixWorld.clone(), placements = r.app.desk.placements;
    assert.ok(!near(r.roomPoseOf(r.app.view.catalog), catalogRoomA, 1e-3), 'fresh session starts at the viewer, not on the desk');
    assert.deepEqual(r.app.command({ action: 'open', target: 'catalog', place: 'desk' }), { accepted: true, state: 'searching' });
    assert.deepEqual(r.app.command({ action: 'open', target: 'catalog', place: 'desk' }).duplicate, true);
    r.tick(3);
    assert.equal(r.app.view.catalog.visible, false, 'searching never shows the window in front');
    assert.ok(!r.items().some(i => r.app.view.catalog.levels[0].rows.includes(i)), 'no Catalog input while searching');
    assert.equal(r.app.desk.placements, placements);
    assert.ok(r.app.view.catalog.matrixWorld.equals(viewer));
    b.restoreGate.resolve(); await flush(); r.tick();
    assert.deepEqual(device.calls.restore, [record.handle], 'one restore for duplicate requests');
    assert.equal(r.app.desk.status.state, 'attached');
    assert.equal(r.app.view.catalog.visible, true);
    assert.ok(near(r.roomPoseOf(r.app.view.catalog), catalogRoomA), 'same room pose through the anchor');
    assert.ok(r.app.view.catalog.position.distanceTo(new THREE.Vector3().setFromMatrixPosition(catalogRoomA)) > .5, 'not A reference coordinates');
    assert.equal(r.app.view.catalog.scale.x, scale);

    // Only B's anchor pose changes: the Catalog follows pose x offset.
    const anchorB = b.live[0]; anchorB.room = pose(.4, .74, -.6, .3);
    r.tick();
    const offset = new THREE.Matrix4().compose(new THREE.Vector3(...record.offset.position), new THREE.Quaternion(...record.offset.quaternion), new THREE.Vector3(1, 1, 1));
    assert.ok(near(r.roomPoseOf(r.app.view.catalog), anchorB.room.clone().multiply(offset)));

    // Real input reaches the desk-placed Catalog.
    const v = r.app.view;
    r.click(v.catalog.levels.at(-1).rows[1]); assert.equal(v.catalog.levels.at(-1).item.label, 'Chairs');
  } finally { r.app.dispose(); }
});

test('refused support, missing or corrupt records, lost handles and rejected restores place nothing and take no input', async () => {
  const cases = [
    ['VR session', { mode: 'immersive-vr' }, 'support', 'NotImmersiveAR'],
    ['anchors refused', { features: ['local-floor'] }, 'support', 'AnchorsNotGranted'],
    ['API missing', { api: false }, 'support', 'PersistentAnchorsUnavailable'],
    ['no record', {}, 'record', 'Unregistered'],
    ['corrupt record', { record: '{"version":1,"place":"desk"' }, 'record', 'CorruptRecord'],
    ['storage denied', { storageFail: 'SecurityError' }, 'storage', 'SecurityError'],
    ['handle not in browser list', { record: 'stale' }, 'restore', 'HandleNotFound'],
    ['restore rejected', { record: 'ok', restoreFail: 'InvalidStateError' }, 'restore', 'InvalidStateError'],
  ];
  for (const [name, o, stage, error] of cases) {
    const device = new Device(), storage = memory(new Map(), { get: o.storageFail });
    device.store.set('uuid-other', pose(0, .7, -1));
    const good = { version: 1, place: 'desk', handle: 'uuid-desk', offset: { position: [0, .3, 0], quaternion: [0, 0, 0, 1] } };
    if (o.record === 'ok') device.store.set('uuid-desk', pose(0, .7, -.8));
    if (o.record) storage.data.set(DESK_KEY, o.record === 'ok' || o.record === 'stale' ? JSON.stringify(good) : o.record);
    const r = rig({ storage });
    try {
      const session = new FakeSession(device, ORIGIN_B.clone(), { features: o.features, api: o.api });
      if (o.restoreFail) session.restoreFail = o.restoreFail;
      r.enter(session, pose(0, 1.6, 0), o.mode);
      assert.equal(r.app.deskChrome.visible, stage !== 'support', name);
      const before = r.app.view.catalog.matrixWorld.clone(), notice = r.app.view.notice;
      const result = r.app.command({ action: 'open', target: 'catalog', place: 'desk' });
      await flush(); r.tick(3);
      const status = r.app.desk.status;
      assert.equal(status.stage, stage, name); assert.equal(status.error, error, name);
      if (stage !== 'restore' || error === 'HandleNotFound') assert.equal(result.accepted, false, name);
      assert.ok(status.text.includes(error), `${name}: error name is visible`);
      assert.equal(r.app.desk.placements, 0, name);
      assert.equal(r.app.view.catalog.visible, true, name);
      assert.ok(r.app.view.catalog.matrixWorld.equals(before), name);
      assert.ok(!device.calls.restore.includes('uuid-other'), `${name}: never another handle`);
      assert.ok(device.store.has('uuid-other') && !device.calls.delete.length, `${name}: nothing auto-deleted`);
      assert.equal(r.app.view.notice, notice);
      r.click(r.app.view.toolbar.buttons[0]); assert.equal(r.app.view.notice, 'Place', `${name}: normal app input continues`);
    } finally { r.app.dispose(); }
  }
  // Outside XR the seam reports, never throws.
  const r = rig();
  try { assert.deepEqual(r.app.command({ action: 'open', target: 'catalog', place: 'desk' }), { accepted: false, stage: 'support', error: 'NotInXR' }); }
  finally { r.app.dispose(); }
});

test('replacing a desk keeps the previous one on create, persist or storage failure and retires it only after success', async () => {
  const device = new Device(), data = new Map(), fail = { set: () => false }, r = rig({ storage: memory(data, fail) });
  try {
    await registerDesk(r, device);
    const first = JSON.parse(data.get(DESK_KEY)).handle;
    r.leave();
    for (const [what, arrange, stage, error] of [
      ['create', () => { device.failCreate = 'NotAllowedError'; }, 'create', 'NotAllowedError'],
      ['persist', () => { device.failPersist = 'QuotaExceededError'; }, 'persist', 'QuotaExceededError'],
      ['storage', () => { fail.set = k => k === DESK_KEY; }, 'storage', 'QuotaExceededError'],
      ['no createAnchor', () => { r.frameOptions = { createAnchor: false }; }, 'create', 'NotSupportedError'],
    ]) {
      device.failCreate = device.failPersist = null; fail.set = () => false; r.frameOptions = {};
      arrange();
      const s = await registerDesk(r, device);
      assert.equal(r.app.desk.status.stage, stage, what); assert.equal(r.app.desk.status.error, error, what);
      assert.equal(JSON.parse(data.get(DESK_KEY)).handle, first, `${what}: previous registration kept`);
      assert.ok(device.store.has(first));
      assert.ok(s.live.filter(a => !a.restored).every(a => a.deleted), `${what}: new anchor cleaned up`);
      assert.ok(s.live.filter(a => a.restored === first).every(a => !a.deleted), `${what}: the saved desk's restored anchor stays`);
      if (what === 'storage') assert.deepEqual([...device.store.keys()], [first], 'new unused handle deleted');
      assert.equal(r.app.desk.reg.state, 'idle');
      r.leave();
    }
    device.failCreate = device.failPersist = null; fail.set = () => false; r.frameOptions = {};
    device.failDelete = 'InvalidStateError';
    await registerDesk(r, device);
    const second = JSON.parse(data.get(DESK_KEY)).handle;
    assert.notEqual(second, first); assert.equal(r.app.desk.status.state, 'saved');
    await flush();
    assert.deepEqual(JSON.parse(data.get(DESK_RETIRED_KEY)), [first], 'failed old-handle delete is retried later');
    r.leave(); device.failDelete = null;
    r.enter(new FakeSession(device, ORIGIN_B.clone())); await flush();
    assert.ok(!device.store.has(first) && device.store.has(second)); assert.equal(data.has(DESK_RETIRED_KEY), false);
  } finally { r.app.dispose(); }
});

test('null -> tracked -> lost -> reacquired, recenter and manual move keep the registration and never ghost-place', async () => {
  const device = new Device(), r = rig();
  try {
    await registerDesk(r, device); r.leave();
    let clock = 0; r.app.desk.now = () => clock;
    const b = new FakeSession(device, ORIGIN_B.clone()); b.tracking = false;
    r.enter(b, pose(.3, 1.6, .1));
    r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); await flush(); r.tick(2);
    assert.equal(r.app.desk.status.state, 'searching'); assert.equal(r.app.view.catalog.visible, false);
    clock = DESK_SEARCH_SLOW_MS; r.tick();
    assert.equal(r.app.desk.status.slow, true); assert.equal(r.app.desk.place.state, 'searching', 'a timeout is UX, not a failure');
    b.tracking = true; r.tick();
    assert.equal(r.app.desk.status.state, 'attached'); const placed = r.roomPoseOf(r.app.view.catalog);
    b.tracking = false; r.tick();
    assert.equal(r.app.desk.status.state, 'lost'); assert.equal(r.app.view.catalog.visible, false);
    assert.ok(!r.items().some(i => i.parent && r.app.view.catalog.levels[0].group === i.parent), 'no input to an unconfirmed desk window');
    assert.ok(r.storage.data.has(DESK_KEY));
    b.tracking = true; r.tick(); assert.equal(r.app.desk.status.state, 'attached'); assert.ok(near(r.roomPoseOf(r.app.view.catalog), placed));

    // Recenter: reference space moves; first-pose placement runs again.
    r.app.noteReferenceReset(); b.refToRoom = pose(-.5, 0, .7, -1.1);
    assert.equal(r.app.view.catalog.visible, false);
    r.recenter(pose(.3, 1.6, .1)); // main.js reset path: setImmersive at the next pose
    assert.equal(r.app.desk.status.state, 'attached'); assert.ok(near(r.roomPoseOf(r.app.view.catalog), placed));

    // Manual move detaches; later anchor refinement does not pull it back.
    const v = r.app.view, level = v.catalog.levels[0], handle = level.surface, at = new THREE.Vector3(-level.size.W / 2 + .003, 0, level.panel.t);
    r.aim(handle, at, { front: true }); r.edge(true); assert.ok(v.catalog.controls.held, 'window move acquired at the desk');
    r.aim(handle, at.clone().add(new THREE.Vector3(.05, 0, 0)), { front: true }); r.edge(false);
    assert.equal(r.app.desk.status.state, 'detached');
    const moved = v.catalog.position.clone(); b.live[0].room = pose(1, .7, -1); r.tick(5);
    assert.ok(v.catalog.position.equals(moved)); assert.ok(r.storage.data.has(DESK_KEY));
    r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); r.tick(2);
    assert.equal(r.app.desk.status.state, 'attached', 'asking again re-attaches');
    assert.equal(device.calls.restore.length, 1, 'restored anchor reused in the same session');
  } finally { r.app.dispose(); }
});

test('late restore after session end, cancel or new request is discarded', async () => {
  const device = new Device(), r = rig();
  try {
    await registerDesk(r, device); r.leave();
    const b = new FakeSession(device, ORIGIN_B.clone()); b.restoreGate = deferred();
    r.enter(b);
    const placements = r.app.desk.placements;
    r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); r.tick();
    r.leave();
    assert.equal(r.app.view.catalog.visible, true, 'ending XR releases a searching Catalog');
    b.restoreGate.resolve(); await flush();
    assert.equal(r.app.desk.anchors.size, 0); assert.ok(b.live.every(a => a.deleted), 'late anchor released');
    assert.equal(r.app.desk.placements, placements);

    const c = new FakeSession(device, pose(.2, 0, .2, 2)); c.restoreGate = deferred();
    r.enter(c);
    r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); r.tick();
    r.app.command({ action: 'cancel', place: 'desk' }); r.tick();
    assert.equal(r.app.desk.status.state, 'cancelled'); assert.equal(r.app.view.catalog.visible, true);
    const before = r.app.view.catalog.matrixWorld.clone();
    c.restoreGate.resolve(); await flush(); r.tick(3);
    assert.equal(r.app.desk.placements, placements); assert.ok(r.app.view.catalog.matrixWorld.equals(before));
    assert.equal(device.calls.restore.length, 2, 'a new session restores once again');

    // Late persist after the session ended: no record write, handle cleaned.
    r.leave();
    const d = new FakeSession(device, new THREE.Matrix4()); device.persistGate = deferred();
    const recordBefore = r.storage.data.get(DESK_KEY);
    r.enter(d);
    r.click(r.app.deskChrome.buttons[0]); r.holdAt(new THREE.Vector3(0, .7, -.6));
    r.edge(true); await flush(); r.tick(); await flush(); r.edge(false);
    assert.equal(r.app.desk.reg.state, 'persisting');
    r.leave(); device.persistGate.resolve(); await flush();
    assert.equal(r.storage.data.get(DESK_KEY), recordBefore);
    assert.deepEqual(JSON.parse(r.storage.data.get(DESK_RETIRED_KEY)), [`uuid-${device.n}`], 'orphan handle queued for cleanup');
  } finally { r.app.dispose(); }
});

test('mode switch, Flat menu close and first pose never reveal a held Catalog; Reset clears placement but keeps the desk', async () => {
  const device = new Device(), r = rig({ mode: 'flat' });
  try {
    assert.equal(r.app.mode, 'flat', 'mode-only storage starts normally');
    assert.equal(r.storage.data.has(DESK_KEY), false);
    await registerDesk(r, device); r.leave();
    const b = new FakeSession(device, ORIGIN_B.clone()); b.restoreGate = deferred();
    r.enter(b, pose(.3, 1.6, .1));
    r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); r.tick();
    const d = r.app.view.dock;
    r.click(d.appsButton); assert.equal(d.opened, true);
    r.click(d.closeButton); assert.equal(d.opened, false);
    assert.equal(r.app.view.catalog.visible, false, 'menu close keeps the held Catalog hidden');
    const old = r.app.view;
    r.click(r.app.bar.buttons[0]); assert.equal(r.app.mode, 'contour'); assert.equal(old.disposed, true);
    assert.equal(r.app.view.catalog.visible, false, 'replacement Catalog stays held');
    r.app.setImmersive(true, r.head); r.tick(); // first-pose / recenter placement
    assert.equal(r.app.view.catalog.visible, false);
    b.restoreGate.resolve(); await flush(); r.tick();
    assert.equal(r.app.desk.status.state, 'attached'); assert.equal(r.app.view.catalog.visible, true);
    // Mode switch while attached: the replacement opens on the desk, not in front.
    const desk = r.roomPoseOf(r.app.view.catalog);
    r.click(r.app.bar.buttons[1]); assert.equal(r.app.mode, 'flat');
    assert.ok(near(r.roomPoseOf(r.app.view.catalog), desk));
    r.click(r.app.bar.buttons[2]); // Reset
    assert.equal(r.app.desk.place.state, 'off'); assert.equal(r.app.view.catalog.visible, true);
    assert.equal(r.app.view.slider.value, .4); assert.equal(r.app.view.notice, '');
    assert.ok(!near(r.roomPoseOf(r.app.view.catalog), desk, 1e-3), 'fresh room at the viewer');
    assert.ok(r.storage.data.has(DESK_KEY), 'Reset is not Forget');
    r.click(r.app.deskChrome.buttons[2]); await flush(); r.tick();
    assert.equal(r.app.desk.status.state, 'forgotten'); assert.equal(r.storage.data.has(DESK_KEY), false);
    assert.equal(device.store.size, 0);
  } finally { r.app.dispose(); }
});

test('marking: chrome selects stay chrome, hands mark the pinch point, forget failure is retryable', async () => {
  const device = new Device(), data = new Map(), fail = {}, r = rig({ storage: memory(data, fail) });
  try {
    const a = new FakeSession(device, new THREE.Matrix4());
    r.enter(a);
    r.click(r.app.deskChrome.buttons[0]); assert.equal(r.app.desk.reg.state, 'marking');
    assert.equal(r.app.deskChrome.cancelMode, true);
    r.click(r.app.deskChrome.buttons[0]); // ray select on Cancel
    assert.equal(r.app.desk.reg.state, 'idle'); assert.equal(device.calls.create, 0);
    // Hand: the pinch midpoint is the marked point, not the ray.
    const s = r.src;
    s.ray.dispatchEvent({ type: 'disconnected' }); s.grip.visible = false; s.hand.visible = true;
    for (const name of ['index-finger-tip', 'thumb-tip']) { const j = new THREE.Group(); j.jointRadius = .008; s.hand.joints[name] = j; s.hand.add(j); }
    s.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'left', hand: {} } });
    r.app.command({ action: 'register', place: 'desk' }); r.tick();
    s.hand.joints['index-finger-tip'].position.set(.2, .75, -.7); s.hand.joints['thumb-tip'].position.set(.24, .75, -.7);
    s.ray.position.set(.22, .75, -.7); s.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0));
    r.tick(); r.edge(true); await flush(); r.tick(); await flush(); r.edge(false);
    assert.equal(r.app.desk.status.state, 'saved');
    const handle = JSON.parse(data.get(DESK_KEY)).handle;
    assert.ok(new THREE.Vector3().setFromMatrixPosition(device.store.get(handle)).distanceTo(new THREE.Vector3(.22, .75, -.7)) < 1e-9);
    device.failDelete = 'InvalidStateError';
    r.app.command({ action: 'forget', place: 'desk' }); await flush();
    assert.equal(r.app.desk.status.stage, 'forget'); assert.ok(data.has(DESK_KEY) && device.store.has(handle), 'kept for retry');
    device.failDelete = null; fail.remove = 'SecurityError';
    r.app.command({ action: 'forget', place: 'desk' }); await flush();
    assert.equal(r.app.desk.status.stage, 'storage'); assert.ok(!device.store.has(handle) && data.has(DESK_KEY));
    fail.remove = null;
    r.app.command({ action: 'forget', place: 'desk' }); await flush();
    assert.equal(r.app.desk.status.state, 'forgotten'); assert.ok(!data.has(DESK_KEY));
    assert.equal(device.calls.delete.length, 2, 'a handle already gone is not deleted again');
  } finally { r.app.dispose(); }
});

test('PB return 1: a select that arrives as the ray moves onto Cancel is Cancel in that frame, never a desk confirm', async () => {
  const device = new Device(), r = rig();
  try {
    r.enter(new FakeSession(device, new THREE.Matrix4()));
    for (const target of ['cancel', 'marker']) {
      r.click(r.app.deskChrome.buttons[0]); assert.equal(r.app.desk.reg.state, 'marking');
      r.holdAt(new THREE.Vector3(.2, .74, -.7));
      if (target === 'cancel') {
        // Same frame as selectstart: only the ray pose moves onto Cancel.
        const b = r.app.deskChrome.buttons[0]; r.scene.updateMatrixWorld(true);
        const world = b.localToWorld(new THREE.Vector3(0, 0, b.t)), origin = r.head.getWorldPosition(new THREE.Vector3());
        r.src.ray.position.copy(origin); r.src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.sub(origin).normalize());
        assert.equal(r.app.chromeAim(r.src), true);
      }
      r.edge(true); await flush(); r.tick(); await flush(); r.edge(false); r.tick(5); await flush();
      if (target === 'cancel') {
        assert.equal(device.calls.create, 0, 'no anchor from a Cancel hit');
        assert.equal(r.app.desk.reg.state, 'idle'); assert.equal(r.storage.data.has(DESK_KEY), false);
        assert.notEqual(r.app.desk.status.state, 'saved');
      } else {
        assert.equal(device.calls.create, 1, 'explicit marker confirm still creates once');
        assert.equal(r.app.desk.status.state, 'saved');
      }
    }
  } finally { r.app.dispose(); }
});

test('PB return 2: an accepted Cancel while the handle is pending keeps the saved desk and cleans only the late handle', async () => {
  const device = new Device(), r = rig();
  try {
    await registerDesk(r, device);
    const first = JSON.parse(r.storage.data.get(DESK_KEY));
    device.persistGate = deferred();
    r.click(r.app.deskChrome.buttons[0]); r.holdAt(new THREE.Vector3(-.1, .74, -.6));
    r.edge(true); await flush(); r.tick(); await flush(); r.edge(false);
    assert.equal(r.app.desk.reg.state, 'persisting');
    assert.equal(r.app.deskChrome.cancelMode, true, 'Cancel is offered while saving');
    const result = r.app.command({ action: 'cancel', place: 'desk' });
    assert.deepEqual(result, { accepted: true, state: 'off', cancelled: 'persisting' });
    assert.equal(r.app.desk.status.state, 'cancelled');
    device.persistGate.resolve(); await flush(); r.tick(3);
    assert.deepEqual(JSON.parse(r.storage.data.get(DESK_KEY)), first, 'previous desk kept');
    assert.ok(device.store.has(first.handle), 'old handle not deleted');
    assert.deepEqual([...device.store.keys()], [first.handle], 'late new handle deleted');
    assert.notEqual(r.app.desk.status.state, 'saved');
    // Existing desk still restores.
    r.leave(); r.enter(new FakeSession(device, ORIGIN_B.clone()));
    r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); await flush(); r.tick();
    assert.equal(r.app.desk.status.state, 'attached');
    // Forget in flight cannot be cancelled and says so.
    device.persistGate = null;
    const slow = deferred(); const del = r.session.deletePersistentAnchor; r.session.deletePersistentAnchor = h => slow.promise.then(() => del(h));
    r.app.command({ action: 'forget', place: 'desk' });
    assert.deepEqual(r.app.command({ action: 'cancel', place: 'desk' }), { accepted: false, error: 'ForgetInProgress', state: 'forgetting' });
    slow.resolve(); await flush(); assert.equal(r.app.desk.status.state, 'forgotten');
  } finally { r.app.dispose(); }
});

test('PB return 3: during a pending save Open and Forget are disabled, the first button stays Cancel and cancels; the saved desk is kept', async () => {
  const device = new Device(), r = rig();
  try {
    await registerDesk(r, device);
    const first = JSON.parse(r.storage.data.get(DESK_KEY));
    device.persistGate = deferred();
    r.click(r.app.deskChrome.buttons[0]); r.holdAt(new THREE.Vector3(-.1, .74, -.6));
    r.edge(true); await flush(); r.tick(); await flush(); r.edge(false);
    assert.equal(r.app.desk.reg.state, 'persisting');
    const [cancel, open, forget] = r.app.deskChrome.buttons;
    assert.equal(cancel.name, 'Cancel desk'); assert.equal(open.disabled, true); assert.equal(forget.disabled, true);
    r.click(open); r.click(forget); await flush();
    assert.equal(r.app.desk.reg.state, 'persisting'); assert.notEqual(r.app.desk.status.stage, 'busy', 'disabled, not refused');
    assert.equal(cancel.name, 'Cancel desk', 'still offers Cancel');
    r.click(cancel); await flush();
    assert.equal(r.app.desk.reg.state, 'idle'); assert.equal(r.app.desk.status.state, 'cancelled');
    assert.equal(open.disabled, false); assert.equal(cancel.name, 'Set desk');
    device.persistGate.resolve(); await flush(); r.tick(3);
    assert.deepEqual(JSON.parse(r.storage.data.get(DESK_KEY)), first);
    assert.deepEqual([...device.store.keys()], [first.handle], 'late handle deleted, original kept');
  } finally { r.app.dispose(); }
});

test('PB R4 return 1: during Set desk marking, a select aimed at Speak stays Speak and never confirms the desk', async () => {
  const device = new Device(), r = rig();
  try {
    await registerDesk(r, device);
    const first = JSON.parse(r.storage.data.get(DESK_KEY)).handle, creates = device.calls.create;
    let listens = 0; r.app.voice.listen = () => { listens++; return Promise.resolve({ ok: false, reason: 'no-recognizer' }); };
    r.click(r.app.deskChrome.buttons[0]); assert.equal(r.app.desk.reg.state, 'marking');
    r.click(r.app.voiceChrome.button); await flush(); r.tick(3);
    assert.equal(listens, 1, 'Speak ran'); assert.equal(device.calls.create, creates, 'no anchor');
    assert.equal(r.app.desk.reg.state, 'marking'); assert.equal(JSON.parse(r.storage.data.get(DESK_KEY)).handle, first);
    // The ordinary marker confirm still sets the desk.
    r.holdAt(new THREE.Vector3(.1, .74, -.7)); r.edge(true); await flush(); r.tick(); await flush(); r.edge(false);
    assert.equal(device.calls.create, creates + 1); assert.equal(r.app.desk.status.state, 'saved');
  } finally { r.app.dispose(); }
});

test('PB R4 return 1b: a Speak press already held by a near grip or fingertip keeps its select; the desk does not take it', async () => {
  for (const kind of ['controller', 'hand']) {
    const device = new Device(), r = rig();
    try {
      await registerDesk(r, device);
      const first = JSON.parse(r.storage.data.get(DESK_KEY)).handle, creates = device.calls.create;
      let listens = 0; r.app.voice.listen = () => { listens++; return Promise.resolve({ ok: false, reason: 'no-recognizer' }); };
      r.click(r.app.deskChrome.buttons[0]); assert.equal(r.app.desk.reg.state, 'marking');
      const src = r.src, b = r.app.voiceChrome.button;
      if (kind === 'hand') { src.grip.visible = false; src.hand.visible = true; for (const n of ['index-finger-tip', 'thumb-tip']) { const j = new THREE.Group(); j.jointRadius = .008; src.hand.joints[n] = j; src.hand.add(j); } src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', hand: {} } }); }
      const tip = z => { r.scene.updateMatrixWorld(true); const w = b.localToWorld(new THREE.Vector3(0, 0, z)); if (kind === 'hand') { src.hand.joints['index-finger-tip'].position.copy(w); src.hand.joints['thumb-tip'].position.copy(w).add(new THREE.Vector3(.12, 0, 0)); } else src.grip.position.copy(w); src.ray.position.copy(w).add(new THREE.Vector3(0, -.3, .2)); src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)); r.tick(); };
      for (const dz of [.05, .03, .02, .012, .006, .002, -.002, -.004]) tip(b.t + dz);
      assert.equal(b.press.pressed, true, `${kind}: Speak pressed by the near ${kind}`);
      r.edge(true); await flush(); r.tick(2); await flush();
      r.edge(false);
      for (const dz of [.002, .01, .03, .06]) tip(b.t + dz); r.tick(5); await flush();
      assert.equal(device.calls.create, creates, `${kind}: no desk anchor`); assert.equal(listens, 1, `${kind}: Speak ran once`);
      assert.equal(JSON.parse(r.storage.data.get(DESK_KEY)).handle, first);
    } finally { r.app.dispose(); }
  }
});
