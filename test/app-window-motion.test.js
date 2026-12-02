import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
import { MOTION_CANDIDATE } from '../demo/app/AppWindowMotion.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));

// R3 integration: synthetic tracked poses and select edges through the real
// InputSystem -> AppSession -> WindowControls path; the I2 module decides.
function rig({ kind = 'controller', mode = 'contour', push = 'off' } = {}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const data = new Map([['contour.room-planner.mode.v1', mode]]);
  let clock = 10;
  const app = new AppSession({ T, scene, camera, input, setBrightness() {}, storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } });
  app.motion.now = () => clock; app.motion.reduced = () => false;
  app.setWindowPush(push); app.setImmersive(true, camera);
  const sources = input.xr.map((src, i) => {
    src.ray.visible = true; src.grip.visible = kind === 'controller'; src.hand.visible = kind === 'hand'; src.hand.joints = {};
    if (kind === 'hand') for (const name of ['index-finger-tip', 'thumb-tip']) { const j = new THREE.Group(); src.hand.joints[name] = j; src.hand.add(j); }
    src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: i ? 'right' : 'left', ...(kind === 'hand' ? { hand: {} } : {}) } });
    return src;
  });
  const r = { app, scene, camera, input, sources, clock: () => clock };
  r.tick = (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) { clock += dt; app.prepareHead(camera); app.stepMotion(clock); scene.updateMatrixWorld(true); input.update(); app.update(dt, camera); } };
  // Aim source i at a fixed world point (not relative to a moving window).
  r.aimAt = (world, i = 0) => {
    const src = sources[i], origin = kind === 'controller' ? new THREE.Vector3(i ? .18 : -.18, 1.35, -.05) : camera.position.clone().add(new THREE.Vector3(i ? .1 : -.1, 0, 0));
    src.ray.position.copy(origin); src.grip.position.copy(origin);
    src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.clone().sub(origin).normalize()); src.grip.quaternion.copy(src.ray.quaternion);
    if (kind === 'hand') { src.hand.joints['index-finger-tip'].position.copy(origin); src.hand.joints['thumb-tip'].position.copy(origin).add(new THREE.Vector3(.04, 0, 0)); }
    r.tick();
  };
  r.edge = (down, i = 0) => { sources[i].ray.dispatchEvent({ type: down ? 'selectstart' : 'selectend' }); r.tick(); };
  r.grip = (which = 'move') => {
    scene.updateMatrixWorld(true);
    const v = app.view, level = v.catalog.levels[0];
    if (which === 'move') {
      const local = app.mode === 'flat' ? new THREE.Vector3() : new THREE.Vector3(-level.size.W / 2 + .003, 0, level.panel.t);
      return level.surface.localToWorld(local);
    }
    return level.corners[1].localToWorld(new THREE.Vector3(0, 0, level.corners[1].frontZ ?? 0));
  };
  // Drag the grip by `by` (world m) over `frames` frames, then optionally hold still, then release.
  r.drag = (by, { frames = 6, still = 0, which = 'move', release = true, i = 0 } = {}) => {
    const start = r.grip(which);
    r.aimAt(start, i); r.edge(true, i);
    for (let f = 1; f <= frames; f++) r.aimAt(start.clone().addScaledVector(by, f / frames), i);
    for (let f = 0; f < still; f++) r.aimAt(start.clone().add(by), i);
    if (release) r.edge(false, i);
    return start;
  };
  r.world = () => r.app.view.catalog.getWorldPosition(new THREE.Vector3());
  return r;
}
const kinds = ['controller', 'hand'], modes = ['contour', 'flat'];

for (const mode of modes) for (const kind of kinds) test(`${mode} ${kind}: a normal release keeps the window where it was put, next frame and later`, () => {
  const r = rig({ kind, mode });
  try {
    r.drag(new THREE.Vector3(.12, 0, 0));
    const placed = r.world();
    r.tick(); assert.ok(r.world().distanceTo(placed) < 1e-9, 'next frame');
    r.tick(120); assert.ok(r.world().distanceTo(placed) < 1e-9, 'two seconds later');
    assert.equal(r.app.motion.inertia.state, 'idle');
    assert.deepEqual(r.app.motion.log.map(e => e.type), ['grab', 'release']);
  } finally { r.app.dispose(); }
});

for (const mode of modes) test(`${mode}: explicit push mode slides the same Catalog on the real clock and stops exactly`, () => {
  const r = rig({ mode, push: 'assist' });
  try {
    const before = r.world();
    r.drag(new THREE.Vector3(.15, 0, 0), { frames: 5 });
    const released = r.world();
    assert.equal(r.app.motion.inertia.state, 'sliding');
    r.tick(30);
    const mid = r.world();
    assert.ok(mid.x > released.x + .01, 'keeps travelling in the push direction');
    assert.ok(mid.clone().sub(released).normalize().x > .95, 'straight line along the displayed release velocity');
    r.tick(200);
    const rest = r.world(); r.tick(30);
    assert.ok(r.world().distanceTo(rest) < 1e-12, 'stopped; no further motion');
    const ended = r.app.motion.log.find(e => e.type === 'ended');
    assert.equal(ended.ended, 'rest');
    const c = r.app.view.catalog;
    assert.ok(c.position.distanceTo(c.parent.worldToLocal(rest.clone())) < 1e-9, 'world position written back in parent-local terms');
    const travel = rest.x - released.x, v0 = Math.min(.15 / (5 / 60), MOTION_CANDIDATE.maxSpeed);
    assert.ok(travel > 0 && travel < v0 / MOTION_CANDIDATE.rate + 1e-6, 'bounded by speed/rate');
    assert.ok(rest.x > before.x);
  } finally { r.app.dispose(); }
});

test('push mode: resize, Back/rows and a lost hold never push; a stopped hand before release pushes ~0', () => {
  const r = rig({ push: 'assist' });
  try {
    const scale = r.app.view.catalog.scale.x;
    r.drag(new THREE.Vector3(.03, -.01, 0), { which: 'resize', frames: 3 });
    assert.notEqual(r.app.view.catalog.scale.x, scale, 'resize happened');
    assert.equal(r.app.motion.inertia.state, 'idle', 'resize release is not a push');
    const rows = r.app.view.catalog.levels.at(-1).rows;
    const row = rows[1].localToWorld(new THREE.Vector3(0, 0, rows[1].t)); r.aimAt(row); r.edge(true); r.edge(false); r.tick(40);
    assert.equal(r.app.motion.log.filter(e => e.type === 'push').length, 0, 'row selection is not a window gesture');
    // Lose the ray during a fast move: loss, never a push.
    const start = r.grip(); r.aimAt(start); r.edge(true);
    for (let f = 1; f <= 4; f++) r.aimAt(start.clone().add(new THREE.Vector3(.04 * f, 0, 0)));
    const at = r.world(); r.sources[0].ray.visible = false; r.tick(3);
    assert.equal(r.app.motion.inertia.state, 'idle'); assert.ok(r.world().distanceTo(at) < 1e-9);
    assert.equal(r.app.motion.log.at(-1).type, 'lose');
    r.sources[0].ray.visible = true; r.edge(false); r.tick(5);
    // Hand stopped for a while, then released: the push is below rest speed.
    const held = r.drag(new THREE.Vector3(-.1, 0, 0), { frames: 4, still: 20 });
    const p = r.world(); r.tick(60);
    assert.ok(r.world().distanceTo(p) < 1e-9, 'no slide after a still release'); assert.ok(held);
  } finally { r.app.dispose(); }
});

test('regrab mid-slide stops where drawn; menu, Reset, mode switch and hide cancel at once', () => {
  const r = rig({ mode: 'flat', push: 'assist' });
  try {
    r.drag(new THREE.Vector3(.15, 0, 0), { frames: 5 }); r.tick(8);
    assert.equal(r.app.motion.inertia.state, 'sliding');
    r.aimAt(r.grip()); r.edge(true);
    const regrab = r.app.motion.log.find(e => e.type === 'grab' && e.gesture !== r.app.motion.log[0].gesture);
    assert.ok(regrab); assert.equal(r.app.motion.inertia.state, 'held');
    const caught = r.world(); r.tick(10);
    assert.ok(r.world().distanceTo(caught) < 1e-6, 'held where it was drawn; no leaked velocity, no jump');
    r.edge(false); r.tick(20);
    // Menu opening mid-slide.
    r.drag(new THREE.Vector3(.12, 0, 0), { frames: 5 }); r.tick(3);
    assert.equal(r.app.motion.inertia.state, 'sliding');
    const v = r.app.view; r.aimAt(v.dock.appsButton.localToWorld(new THREE.Vector3(0, 0, v.dock.appsButton.t ?? 0))); r.edge(true); r.edge(false); r.tick(5);
    assert.equal(v.dock.opened, true); assert.equal(r.app.motion.inertia.state, 'idle');
    r.aimAt(v.dock.closeButton.localToWorld(new THREE.Vector3(0, 0, v.dock.closeButton.t ?? 0))); r.edge(true); r.edge(false); r.tick(5);
    // Reset mid-slide: fresh room, no stale velocity.
    r.drag(new THREE.Vector3(.12, 0, 0), { frames: 5 }); r.tick(3);
    r.app.request('reset'); r.tick();
    assert.equal(r.app.motion.inertia.state, 'idle'); const fresh = r.world(); r.tick(30);
    assert.ok(r.world().distanceTo(fresh) < 1e-12);
    // Mode switch mid-slide.
    r.drag(new THREE.Vector3(.12, 0, 0), { frames: 5 }); r.tick(3);
    r.app.request('contour'); r.tick();
    assert.equal(r.app.motion.inertia.state, 'idle');
    // Hidden mid-slide (e.g. desk search hides it).
    r.drag(new THREE.Vector3(.12, 0, 0), { frames: 5 }); r.tick(3);
    r.app.view.catalog.visible = false; r.tick();
    assert.equal(r.app.motion.inertia.state, 'idle');
    const reasons = r.app.motion.log.filter(e => e.type === 'cancel').map(e => e.reason);
    for (const reason of ['menu', 'reset', 'replace', 'hide']) assert.ok(reasons.includes(reason), reason);
  } finally { r.app.dispose(); }
});

test('first contact with a known neighbour (the Toolbar) stops the slide without penetration', () => {
  const r = rig({ push: 'assist' });
  try {
    // Lift the window clear of the Toolbar (a still release: no slide), then push it down.
    r.drag(new THREE.Vector3(0, .2, 0), { frames: 8, still: 20 });
    const lifted = r.world(); r.tick(30);
    assert.ok(r.world().distanceTo(lifted) < 1e-9, 'a still release travels 0');
    const done = r.app.motion.log.length;
    r.drag(new THREE.Vector3(0, -.08, 0), { frames: 3 });
    assert.ok(r.app.motion.inertia.slide?.contact, 'the Toolbar is a known obstacle');
    r.tick(240);
    const ended = r.app.motion.log.slice(done).find(e => e.type === 'ended');
    assert.equal(ended?.ended, 'contact', JSON.stringify(r.app.motion.log));
    const v = r.app.view, toolbar = new THREE.Box3().setFromObject(v.toolbar), level = v.catalog.levels[0];
    v.catalog.updateMatrixWorld(true);
    const half = new THREE.Vector3(level.size.W / 2, level.size.H / 2, 0);
    const box = new THREE.Box3(new THREE.Vector3(-half.x, -half.y, -.01), new THREE.Vector3(half.x, half.y, .02)).applyMatrix4(v.catalog.matrixWorld);
    assert.ok(box.min.y >= toolbar.max.y - 1e-6, `stopped at the first contact, not inside (${box.min.y} vs ${toolbar.max.y})`);
    const rest = r.world(); r.tick(30); assert.ok(r.world().distanceTo(rest) < 1e-12, 'velocity dropped at contact');
  } finally { r.app.dispose(); }
});

test('a late end of an older hold never releases the new holder; a broken current end lets the next hand acquire', () => {
  const r = rig({ push: 'assist' });
  try {
    r.drag(new THREE.Vector3(.05, 0, 0), { frames: 3, still: 10 });
    const first = r.app.motion.log.find(e => e.type === 'grab').gesture;
    r.tick(60);
    r.drag(new THREE.Vector3(.05, 0, 0), { frames: 3, release: false });
    const second = r.app.motion.held.gesture;
    assert.notEqual(second, first);
    const late = r.app.motion.end({ gesture: first, reason: 'release', time: r.clock() });
    assert.ok(late.refused, 'late end refused');
    assert.equal(r.app.motion.inertia.holder?.gesture, second); assert.ok(r.app.view.catalog.controls.held);
    // Broken clock at the current release: refused as invalid, cleared as a loss.
    const now = r.app.motion.now; r.app.motion.now = () => NaN;
    r.edge(false);
    r.app.motion.now = now;
    assert.equal(r.app.motion.inertia.holder, null);
    assert.ok(r.app.motion.log.some(e => e.type === 'lose' && e.reason === 'refused-end'));
    // The other hand acquires at once.
    r.aimAt(r.grip(), 1); r.edge(true, 1);
    assert.equal(r.app.motion.inertia.state, 'held');
    assert.equal(r.app.motion.log.at(-1).refused, null);
    r.edge(false, 1);
  } finally { r.app.dispose(); }
});

for (const mode of modes) test(`${mode} · PB return 1: release and owner loss in the same frame stop the window in either order; another source's loss does not`, () => {
  for (const order of ['end-then-loss', 'loss-then-end', 'other-source']) {
    const r = rig({ mode, push: 'assist' });
    try {
      r.drag(new THREE.Vector3(.14, 0, 0), { frames: 6, release: false });
      const shown = r.world(), [a, b] = r.sources;
      if (order === 'end-then-loss') { a.ray.dispatchEvent({ type: 'selectend' }); a.ray.dispatchEvent({ type: 'disconnected' }); }
      if (order === 'loss-then-end') { a.ray.dispatchEvent({ type: 'disconnected' }); a.ray.dispatchEvent({ type: 'selectend' }); }
      if (order === 'other-source') { a.ray.dispatchEvent({ type: 'selectend' }); b.ray.dispatchEvent({ type: 'disconnected' }); }
      r.tick(6);
      const moved = r.world().distanceTo(shown), types = r.app.motion.log.map(e => e.type);
      if (order === 'other-source') { assert.ok(moved > .01, `owner push kept (${moved})`); assert.ok(types.includes('push')); }
      else { assert.ok(moved < 1e-9, `${order}: stopped at the last shown point (${moved})`); assert.ok(!types.includes('push'), JSON.stringify(types)); assert.equal(types.at(-1), 'lose'); }
    } finally { r.app.dispose(); }
  }
});

for (const mode of modes) test(`${mode} · PB return 2: a second hand pressing the sliding grip between frames acquires it where it was last drawn`, () => {
  for (const dt of [1 / 90, .12]) {
    const r = rig({ mode, push: 'assist' });
    try {
      r.drag(new THREE.Vector3(.15, 0, 0), { frames: 5 }); r.tick(1);
      assert.equal(r.app.motion.inertia.state, 'sliding');
      const shown = r.world(), grip = r.grip(), b = r.sources[1];
      const origin = new THREE.Vector3(.18, 1.35, -.05);
      b.ray.position.copy(origin); b.grip.position.copy(origin);
      b.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), grip.clone().sub(origin).normalize()); b.grip.quaternion.copy(b.ray.quaternion);
      r.scene.updateMatrixWorld(true);
      b.ray.dispatchEvent({ type: 'selectstart' });
      r.tick(1, dt);
      assert.equal(r.app.view.catalog.controls.held?.id, 'xr1', `dt ${dt}: acquired`);
      assert.ok(r.world().distanceTo(shown) < 1e-6, `dt ${dt}: no step before the grab (${r.world().distanceTo(shown)})`);
      assert.equal(r.app.motion.inertia.state, 'held');
      b.ray.dispatchEvent({ type: 'selectend' }); r.tick(2);
    } finally { r.app.dispose(); }
  }
  // Pressing empty space does not stop a slide.
  const r = rig({ mode, push: 'assist' });
  try {
    r.drag(new THREE.Vector3(.15, 0, 0), { frames: 5 }); r.tick(1);
    const b = r.sources[1]; b.ray.position.set(.18, 1.35, -.05); b.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0));
    r.scene.updateMatrixWorld(true); b.ray.dispatchEvent({ type: 'selectstart' }); r.tick(2);
    assert.equal(r.app.motion.inertia.state, 'sliding');
  } finally { r.app.dispose(); }
});

for (const mode of modes) test(`${mode} · PB return 3: a Toolbar exactly touching the Catalog's lower face stops a push into it; moving away still slides`, () => {
  for (const direction of ['into', 'away']) {
    const r = rig({ mode, push: 'assist' });
    try {
      // Held after a downward (into) or upward (away) move; the release velocity carries that direction.
      r.drag(new THREE.Vector3(0, direction === 'into' ? -.064 : .064, 0), { frames: 5, release: false });
      // Align only the Toolbar's y so its top meets the swept window box's bottom exactly.
      const v = r.app.view, c = v.catalog, level = c.levels[0];
      c.updateMatrixWorld(true);
      const box = new THREE.Box3();
      for (const l of c.levels) { const z = l.group?.position.z ?? 0; box.expandByPoint(new THREE.Vector3(-l.size.W / 2, -l.size.H / 2, z - .01)).expandByPoint(new THREE.Vector3(l.size.W / 2, l.size.H / 2, z + .02)); }
      box.applyMatrix4(c.matrixWorld);
      const tb = new THREE.Box3().setFromObject(v.toolbar);
      v.toolbar.position.y += box.min.y - tb.max.y; v.toolbar.updateMatrixWorld(true);
      assert.ok(Math.abs(new THREE.Box3().setFromObject(v.toolbar).max.y - box.min.y) < 1e-9, 'touching, zero gap');
      const shown = r.world(); r.edge(false); r.tick(12);
      if (direction === 'into') {
        assert.ok(r.world().y >= shown.y - 1e-6, `no travel through the Toolbar (${(shown.y - r.world().y) * 1000} mm)`);
        assert.equal(r.app.motion.inertia.state, 'idle');
        assert.equal(r.app.motion.log.find(e => e.type === 'ended')?.ended, 'contact');
      } else assert.ok(r.world().y > shown.y + .005, 'moving away from the touching Toolbar is allowed');
    } finally { r.app.dispose(); }
  }
});

for (const mode of modes) test(`${mode} · PB R3 return: a mouse release pushes in assist and stays in off; a blur before the frame is a loss`, () => {
  for (const [push, after, expect] of [['off', null, 'stay'], ['assist', null, 'slide'], ['assist', 'blur', 'stay']]) {
    const r = rig({ mode, push });
    try {
      // The real desktop mouse path: InputSystem's own mouse ray from the camera.
      r.app.input.renderer.xr.isPresenting = false;
      const m = r.app.input.mouse, camera = r.app.camera; camera.updateMatrixWorld(true);
      const point = w => { const n = w.clone().project(camera); m.ndc.set(n.x, n.y); m.inside = true; };
      const start = r.grip();
      point(start); r.tick(); m.pressed = true; r.tick();
      for (let f = 1; f <= 5; f++) { point(start.clone().add(new THREE.Vector3(.025 * f, 0, 0))); r.tick(); }
      m.pressed = false; r.tick();
      if (after === 'blur') r.app.motion.noteLoss('mouse');
      m.inside = false;
      const at = r.world(); r.tick(20);
      const moved = r.world().distanceTo(at), grabs = r.app.motion.log.filter(e => e.type === 'grab' && e.gesture.startsWith('mouse#'));
      assert.equal(grabs.length, 1, `${push}: the mouse held the move grip`);
      if (expect === 'stay') assert.ok(moved < 1e-9, `${push}${after ? ' + ' + after : ''}: stays (${moved})`);
      else { assert.ok(moved > .01, `${push}: mouse push slides (${moved})`); assert.ok(r.app.motion.log.some(e => e.type === 'push' && e.gesture.startsWith('mouse#'))); }
    } finally { r.app.dispose(); }
  }
});

for (const mode of modes) test(`${mode} · PB R3 return: a far-ray owner whose ray is lost right after selectend (grip still visible) does not push`, () => {
  const r = rig({ mode, push: 'assist' });
  try {
    r.drag(new THREE.Vector3(.14, 0, 0), { frames: 6, release: false });
    const at = r.world(), a = r.sources[0];
    a.ray.dispatchEvent({ type: 'selectend' }); a.ray.visible = false; // grip visible, still connected
    r.tick(6);
    assert.ok(r.world().distanceTo(at) < 1e-9); assert.ok(!r.app.motion.log.some(e => e.type === 'push'));
  } finally { r.app.dispose(); }
});

for (const mode of modes) test(`${mode} · PB R3 return: two presses on the sliding grip in one frame leave the engine with the real owner; release frees it and a new push works`, () => {
  const r = rig({ mode, push: 'assist' });
  try {
    r.drag(new THREE.Vector3(.15, 0, 0), { frames: 5 }); r.tick(1);
    assert.equal(r.app.motion.inertia.state, 'sliding');
    const grip = r.grip();
    for (const [i, s] of r.sources.entries()) { const o = new THREE.Vector3(i ? .18 : -.18, 1.35, -.05); s.ray.position.copy(o); s.grip.position.copy(o); s.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), grip.clone().sub(o).normalize()); }
    r.scene.updateMatrixWorld(true);
    r.sources[1].ray.dispatchEvent({ type: 'selectstart' }); r.sources[0].ray.dispatchEvent({ type: 'selectstart' });
    r.tick(1, .12);
    const owner = r.app.view.catalog.controls.held?.id;
    assert.ok(owner, 'one owner');
    assert.equal(r.app.motion.inertia.holder?.gesture, r.app.motion.held?.gesture, 'engine holder = the WindowControls owner');
    assert.ok(r.app.motion.held.gesture.startsWith(owner + '#'));
    for (const s of r.sources) s.ray.dispatchEvent({ type: 'selectend' });
    r.tick(5);
    assert.equal(r.app.motion.inertia.holder, null, 'released');
    r.drag(new THREE.Vector3(.12, 0, 0), { frames: 5 });
    assert.equal(r.app.motion.inertia.state, 'sliding', 'a new push works');
  } finally { r.app.dispose(); }
});

test('PB R3 cleanup: after app.dispose the motion no longer hears the XR sources', () => {
  const r = rig({ push: 'assist' });
  const motion = r.app.motion, a = r.sources[0];
  r.app.dispose();
  a.ray.dispatchEvent({ type: 'disconnected' });
  assert.equal(motion.lost.has('xr0'), false);
});

for (const mode of modes) test(`${mode} · PB R3 return: a mouse pointercancel or lost capture mid-drag is a loss (no push); the capture lost after a normal up keeps the push`, () => {
  for (const [event, expect] of [['lostpointercapture', 'stay'], ['pointercancel', 'stay'], ['up+lostpointercapture', 'slide']]) {
    const r = rig({ mode, push: 'assist' });
    try {
      r.app.input.renderer.xr.isPresenting = false;
      const m = r.app.input.mouse, camera = r.app.camera, el = r.app.input.renderer.domElement; camera.updateMatrixWorld(true);
      const point = w => { const n = w.clone().project(camera); m.ndc.set(n.x, n.y); m.inside = true; };
      const start = r.grip();
      point(start); r.tick(); m.pressed = true; r.tick();
      for (let f = 1; f <= 5; f++) { point(start.clone().add(new THREE.Vector3(-.025 * f, 0, 0))); r.tick(); }
      if (event === 'up+lostpointercapture') { m.pressed = false; el.dispatchEvent({ type: 'lostpointercapture', pointerId: 1 }); }
      else el.dispatchEvent({ type: event, pointerId: 1 });
      const at = r.world(); r.tick(20);
      const moved = r.world().distanceTo(at);
      if (expect === 'stay') { assert.ok(moved < 1e-9, `${event}: no push (${moved})`); assert.ok(!r.app.motion.log.some(e => e.type === 'push')); }
      else assert.ok(moved > .01, `${event}: normal release push kept (${moved})`);
      // A fresh drag afterwards works normally.
      m.inside = false; r.tick(2);
      const s2 = r.grip(); point(s2); r.tick(); m.pressed = true; r.tick();
      for (let f = 1; f <= 5; f++) { point(s2.clone().add(new THREE.Vector3(.025 * f, 0, 0))); r.tick(); }
      m.pressed = false; r.tick(); r.tick(); // the push settles at the next frame boundary
      assert.equal(r.app.motion.inertia.state, 'sliding', `${event}: fresh drag pushes`);
    } finally { r.app.dispose(); }
  }
});
