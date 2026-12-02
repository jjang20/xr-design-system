import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));

// R7 · the app's existing ×, title Back and Flat Back through public XR input
// (two synthetic controllers). Each fresh, valid input closes at most one
// child; departing panes and lost sources commit nothing.
function rig(mode = 'contour') {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const data = new Map([['contour.room-planner.mode.v1', mode]]);
  const app = new AppSession({ T, scene, camera, input, setBrightness() {}, storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } });
  app.setImmersive(true, camera);
  const src = input.xr.map((s, i) => {
    s.ray.visible = s.grip.visible = true; s.hand.joints = {};
    s.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: i ? 'right' : 'left' } });
    return s;
  });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { app.prepareHead(camera); scene.updateMatrixWorld(true); input.update(); app.update(1 / 60, camera); } };
  const aimWorld = (world, i = 0) => {
    const origin = new THREE.Vector3(i ? .18 : -.18, 1.35, -.05);
    src[i].ray.position.copy(origin); src[i].grip.position.copy(origin);
    src[i].ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.clone().sub(origin).normalize()); src[i].grip.quaternion.copy(src[i].ray.quaternion);
  };
  const aim = (object, point = new THREE.Vector3(0, 0, object.frontZ ?? object.t ?? 0), i = 0) => { scene.updateMatrixWorld(true); aimWorld(object.localToWorld(point.clone()), i); tick(); };
  const edge = (down, i = 0, after = true) => { src[i].ray.dispatchEvent({ type: down ? 'selectstart' : 'selectend' }); if (after) tick(); };
  const click = (object, point, i = 0) => { aim(object, point, i); edge(true, i); edge(false, i); };
  const catalog = () => app.view.catalog;
  const path = () => (catalog().path ?? catalog().levels.map(l => l.item)).map(n => n.label).join('/');
  const backs = []; const watch = () => catalog().addEventListener('back', e => backs.push(e.level ?? 'flat'));
  return { app, input, src, tick, aim, aimWorld, edge, click, catalog, path, backs, watch, scene };
}
const openRow = (r, label) => { const level = r.catalog().levels.at(-1); r.click(level.rows[level.item.items.findIndex(c => c.label === label)]); r.tick(100); };

test('Contour ×: one fresh × closes exactly one child; two sources on the same × commit once', () => {
  const r = rig();
  try {
    r.watch(); openRow(r, 'Sofas'); openRow(r, 'Modular');
    assert.equal(r.path(), 'Catalog/Sofas/Modular');
    const x = r.catalog().levels.at(-1).closeButton;
    r.aim(x, undefined, 0); r.edge(true, 0);
    r.aim(x, undefined, 1); r.edge(true, 1);
    assert.equal(x.pressOwner, 'xr0');
    r.edge(false, 1, false); r.edge(false, 0, false); r.tick(100);
    assert.equal(r.path(), 'Catalog/Sofas', 'one level, not two');
    assert.deepEqual(r.backs, [1]);
  } finally { r.app.dispose(); }
});

test('Contour ×: a lost source and a child closed by another input commit nothing; reopening works once', () => {
  const r = rig();
  try {
    r.watch(); openRow(r, 'Sofas');
    let x = r.catalog().levels.at(-1).closeButton;
    r.aim(x); r.edge(true);
    r.src[0].ray.dispatchEvent({ type: 'disconnected' }); r.tick();
    r.src[0].ray.dispatchEvent({ type: 'selectend' }); r.tick(20);
    assert.equal(r.path(), 'Catalog/Sofas', 'loss is not a close');
    r.src[0].ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'left' } }); r.tick();
    // xr0 holds ×; xr1 closes the child through the root's exposed title.
    r.aim(x); r.edge(true);
    const root = r.catalog().levels[0];
    r.click(root.panel, new THREE.Vector3(0, root.panel.h / 2 - r.catalog().levelLayout(root.item).titleBand / 2, root.panel.t), 1);
    r.tick(5); assert.equal(r.path(), 'Catalog');
    r.edge(false); r.tick(100);
    assert.equal(r.path(), 'Catalog', 'the departed child’s × release does nothing');
    assert.deepEqual(r.backs, [0]);
    openRow(r, 'Sofas'); x = r.catalog().levels.at(-1).closeButton;
    r.click(x); r.tick(100);
    assert.equal(r.path(), 'Catalog'); assert.deepEqual(r.backs, [0, 0]);
    assert.equal(r.catalog().levels[0].closeButton, undefined, 'root has no ×');
  } finally { r.app.dispose(); }
});

test('Contour: parent rows covered by a departing child are not acquired until it has gone', () => {
  const r = rig();
  try {
    openRow(r, 'Sofas');
    const child = r.catalog().levels.at(-1), root = r.catalog().levels[0];
    r.click(child.closeButton); r.tick(2);
    assert.equal(r.path(), 'Catalog'); assert.ok(r.catalog().closing.includes(child), 'child still departing');
    // A parent row that the departing child still covers.
    r.scene.updateMatrixWorld(true);
    const covered = root.rows.find(row => {
      const p = row.localToWorld(new THREE.Vector3(0, 0, row.t)); const local = child.group.worldToLocal(p.clone());
      return Math.abs(local.x) < child.size.W / 2 && Math.abs(local.y) < child.size.H / 2;
    });
    assert.ok(covered, 'fixture: a covered parent row exists');
    const opened = [];
    r.catalog().addEventListener('open', e => opened.push(e.item.label));
    r.click(covered); r.tick(2);
    assert.deepEqual(opened, [], 'no acquisition through the departing pane');
    r.tick(150);
    assert.equal(r.catalog().closing.length, 0);
    r.click(covered); r.tick(100);
    assert.equal(opened.length, 1, 'acquired once the pane has gone');
  } finally { r.app.dispose(); }
});

test('Flat Back: each fresh Back goes up one page; root has no Back', () => {
  const r = rig('flat');
  try {
    r.watch(); openRow(r, 'Sofas'); openRow(r, 'Modular');
    assert.equal(r.path(), 'Catalog/Sofas/Modular');
    r.click(r.catalog().levels[0].back); r.tick(5);
    assert.equal(r.path(), 'Catalog/Sofas');
    const back = r.catalog().levels[0].back;
    r.aim(back); r.edge(true); r.edge(false, 0, false); r.edge(true, 0, false); r.edge(false); r.tick(10);
    assert.equal(r.path(), 'Catalog', 'repeated edges on one Back page: one page per committed Back');
    assert.equal(r.catalog().levels[0].back, null, 'root has no Back');
    assert.equal(r.backs.length, 2);
  } finally { r.app.dispose(); }
});

// The same lifecycle wiring main.js uses (xrLifecycle.js), on a fake session.
import { watchSessionVisibility, PoseGuard } from '../demo/app/xrLifecycle.js';
for (const mode of ['contour', 'flat']) test(`${mode} · PB R7 return: hidden→visible or one null pose cancels a held close/Back; its old release does nothing; the first fresh press works once`, () => {
  for (const loss of ['hidden', 'pose', 'normal', 'disconnect']) {
    const r = rig(mode);
    try {
      const session = new THREE.EventDispatcher(); session.visibilityState = 'visible';
      watchSessionVisibility(session, r.app); const guard = new PoseGuard(r.app);
      r.watch(); openRow(r, 'Sofas');
      const front = r.catalog().levels.at(-1), target = mode === 'contour' ? front.closeButton : front.back;
      let cancels = 0; target.addEventListener('cancel', () => cancels++);
      r.aim(target); r.edge(true);
      assert.equal(target.press.pressed, true);
      if (loss === 'hidden') { session.visibilityState = 'hidden'; session.dispatchEvent({ type: 'visibilitychange' }); session.visibilityState = 'visible'; session.dispatchEvent({ type: 'visibilitychange' }); }
      if (loss === 'pose') { guard.frame({}, null); guard.frame({}, null); guard.frame({}, {}); }
      if (loss === 'disconnect') { r.src[0].ray.dispatchEvent({ type: 'disconnected' }); r.tick(); r.src[0].ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'left' } }); }
      r.tick(2); r.edge(false); r.tick(100);
      if (loss === 'normal') { assert.equal(r.path(), 'Catalog', 'normal release closes one'); continue; }
      assert.equal(r.path(), 'Catalog/Sofas', `${loss}: the old release does nothing`);
      assert.equal(target.press.pressed, false); assert.ok(cancels >= (loss === 'disconnect' ? 0 : 1), `${loss}: cancelled (${cancels})`);
      r.click(target); r.tick(100);
      assert.equal(r.path(), 'Catalog', `${loss}: first fresh press closes once`);
      assert.equal(r.backs.length, 1);
    } finally { r.app.dispose(); }
  }
});

test('PB R7 return: hidden closes the Flat drawer as before; consecutive null poses suspend once', () => {
  const r = rig('flat');
  try {
    const session = new THREE.EventDispatcher(); session.visibilityState = 'visible';
    watchSessionVisibility(session, r.app); const guard = new PoseGuard(r.app);
    let suspends = 0; r.app.addEventListener('suspend', () => suspends++);
    const d = r.app.view.dock; r.tick(); d.open(); assert.equal(d.opened, true);
    session.visibilityState = 'hidden'; session.dispatchEvent({ type: 'visibilitychange' });
    assert.equal(d.opened, false); assert.equal(suspends, 1);
    for (let i = 0; i < 5; i++) guard.frame({}, null);
    assert.equal(suspends, 2, 'one suspend for a run of null poses');
    guard.frame({}, {}); guard.frame({}, null); assert.equal(suspends, 3);
    assert.equal(r.path(), 'Catalog', 'no room reset');
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) test(`${mode} · PB R7 return 2: a select begun during an interruption commits nothing after it ends; each reason ends on its own; the first fresh press after works`, () => {
  for (const cause of ['hidden', 'blurred', 'pose', 'both']) {
    const r = rig(mode);
    try {
      const session = new THREE.EventDispatcher(); session.visibilityState = 'visible';
      watchSessionVisibility(session, r.app); const guard = new PoseGuard(r.app);
      r.watch(); openRow(r, 'Sofas');
      const front = r.catalog().levels.at(-1), target = mode === 'contour' ? front.closeButton : front.back;
      r.aim(target); r.tick();
      const hide = state => { session.visibilityState = state; session.dispatchEvent({ type: 'visibilitychange' }); };
      const frame = pose => { guard.frame({}, pose ? {} : null); r.tick(); };
      const poseOk = cause !== 'pose' && cause !== 'both';
      if (cause === 'hidden' || cause === 'both') hide('hidden');
      if (cause === 'blurred') hide('visible-blurred');
      for (let i = 0; i < 3; i++) frame(poseOk);
      r.src[0].ray.dispatchEvent({ type: 'selectstart' }); frame(poseOk);
      if (cause === 'both') { frame(true); assert.equal(r.app.suspended, true, 'the pose coming back does not lift the hidden suspension'); r.src[0].ray.dispatchEvent({ type: 'selectend' }); frame(true); r.src[0].ray.dispatchEvent({ type: 'selectstart' }); frame(true); }
      if (cause !== 'pose') hide('visible');
      frame(true);
      assert.equal(r.app.suspended, false);
      r.src[0].ray.dispatchEvent({ type: 'selectend' }); r.tick(100);
      assert.equal(r.path(), 'Catalog/Sofas', `${cause}: a select begun while interrupted commits nothing`);
      r.click(target); r.tick(100);
      assert.equal(r.path(), 'Catalog', `${cause}: the first fresh press after closes once`); assert.equal(r.backs.length, 1);
    } finally { r.app.dispose(); }
  }
});

test('PB R7 return: suspension belongs to one XR session; ending it clears its reasons and listener; a session that starts blurred is suspended at once', () => {
  for (const mode of ['contour', 'flat']) for (const ending of ['hidden', 'hidden+pose', 'pose', 'blurred-start']) {
    const r = rig(mode);
    try {
      const session = new THREE.EventDispatcher(); session.visibilityState = ending === 'blurred-start' ? 'visible-blurred' : 'visible';
      const guard = new PoseGuard(r.app);
      let stop = watchSessionVisibility(session, r.app); guard.reset();
      if (ending === 'blurred-start') { assert.equal(r.app.suspended, true, 'blurred from the start'); openRow(r, 'Sofas'); assert.equal(r.path(), 'Catalog', 'no click while blurred'); session.visibilityState = 'visible'; session.dispatchEvent({ type: 'visibilitychange' }); openRow(r, 'Sofas'); assert.equal(r.path(), 'Catalog/Sofas'); stop(); continue; }
      if (ending.includes('hidden')) { session.visibilityState = 'hidden'; session.dispatchEvent({ type: 'visibilitychange' }); }
      if (ending.includes('pose')) guard.frame({}, null);
      assert.equal(r.app.suspended, true);
      // Session ends (main.js order): stop watching, reset the guard, end the XR session.
      stop(); guard.reset(); r.app.endXRSession(); r.app.setImmersive(false); r.app.request('reset'); r.tick();
      assert.equal(r.app.suspended, false, `${ending}: nothing leaks after the session`);
      session.dispatchEvent({ type: 'visibilitychange' }); assert.equal(r.app.suspended, false, 'the ended session no longer reaches the app');
      // Next session, visible, valid pose: input works at once.
      r.app.setImmersive(true, r.camera); const next = new THREE.EventDispatcher(); next.visibilityState = 'visible';
      stop = watchSessionVisibility(next, r.app); guard.reset(); guard.frame({}, {});
      openRow(r, 'Sofas'); assert.equal(r.path(), 'Catalog/Sofas', `${ending}: next session opens Sofas`);
      stop();
    } finally { r.app.dispose(); }
  }
});
