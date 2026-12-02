import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));

// R5 one-row QA: the same synthetic pose trajectories go through the real
// InputSystem -> AppSession path. The log is read-only; enabling it must not
// change a single event or result.
function rig({ kind = 'hand', mode = 'contour', qa = true } = {}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const data = new Map([['contour.room-planner.mode.v1', mode]]);
  const app = new AppSession({ T, scene, camera, input, setBrightness() {}, storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } });
  app.setImmersive(true, camera);
  let clock = 0;
  if (qa) { app.enableRowQA('Chairs'); app.rowQA.now = () => clock; }
  const src = input.xr[0]; src.ray.visible = true; src.grip.visible = kind === 'controller'; src.hand.visible = kind === 'hand'; src.hand.joints = {};
  if (kind === 'hand') for (const name of ['index-finger-tip', 'thumb-tip']) { const j = new THREE.Group(); j.jointRadius = .008; src.hand.joints[name] = j; src.hand.add(j); }
  src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'right', ...(kind === 'hand' ? { hand: {} } : {}) } });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { clock += 16; app.prepareHead(camera); scene.updateMatrixWorld(true); input.update(); app.update(1 / 60, camera); } };
  const row = () => app.view.catalog.levels.at(-1).rows[1];
  const path = () => (app.view.catalog.path ?? app.view.catalog.levels.map(l => l.item)).map(n => n.label).join('/');
  const selects = []; let bound = null;
  const watch = () => { const r = row(); if (r !== bound) { bound = r; r.addEventListener('select', () => selects.push(clock)); } };
  // Tip at a point in the target row's local frame (fingertip or grip).
  const tipAt = local => {
    scene.updateMatrixWorld(true); watch();
    const r = row(), world = r.localToWorld(local.clone());
    if (kind === 'hand') {
      src.hand.joints['index-finger-tip'].position.copy(world);
      src.hand.joints['thumb-tip'].position.copy(world).add(new THREE.Vector3(.05, -.03, .03));
      src.ray.position.copy(world).add(new THREE.Vector3(0, -.05, .08));
    } else { src.grip.position.copy(world); src.ray.position.copy(world); }
    tick();
  };
  const front = local => row().surfaceZ(local);
  const along = (dzs, x = 0, y = 0) => { for (const dz of dzs) { const p = new THREE.Vector3(x, y, 0); p.z = front(p) + dz; tipAt(p); } };
  const edge = down => { src.ray.dispatchEvent({ type: down ? 'selectstart' : 'selectend' }); tick(); };
  const aimFar = () => {
    scene.updateMatrixWorld(true); watch();
    const r = row(), world = r.localToWorld(new THREE.Vector3(0, 0, r.surfaceZ(new THREE.Vector3())));
    const origin = kind === 'controller' ? new THREE.Vector3(.18, 1.35, -.05) : camera.position.clone(); // as test/app-xr.test.js
    src.ray.position.copy(origin); src.grip.position.copy(origin);
    if (kind === 'hand') { src.hand.joints['index-finger-tip'].position.copy(origin); src.hand.joints['thumb-tip'].position.copy(origin).add(new THREE.Vector3(.04, 0, 0)); }
    src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.sub(origin).normalize()); src.grip.quaternion.copy(src.ray.quaternion);
    tick();
  };
  return { app, src, tick, row, path, selects, tipAt, along, edge, aimFar, qa: () => app.rowQA?.entries ?? [], watch };
}
const samples = r => r.qa().filter(e => e.event === 'sample').map(e => ({ ...e.sources[0], row: e.row, path: e.path }));
const events = r => r.qa().filter(e => e.event !== 'sample').map(e => e.event);
const PASS = [.045, .024, .014, .005, .001, -.003, .005, .015, .03, .05];

for (const mode of ['contour', 'flat']) for (const kind of ['hand', 'controller']) test(`${mode} ${kind} near: front stop and in-air select do nothing; one frontal pass selects once on the same clock`, () => {
  const r = rig({ kind, mode });
  try {
    r.watch();
    // Hand near starts 350 mm from the UI; the app's controller near rule is 25 mm to actual hit meshes.
    const stops = kind === 'hand' ? [.08, .05, .035, .02, .02, .02] : [.024, .02, .016, .012, .012, .012];
    r.along(stops);
    if (kind === 'hand') { r.edge(true); r.edge(false); } // a pinch in the air in front of the row
    const before = samples(r), near = before.filter(x => x.near);
    // A grip beyond the app's 25 mm controller near reach is a far source: no gap.
    assert.ok(before.every(x => x.near ? x.tip.region === 'front' && x.tip.gap > 0 : x.tip.region === 'far' && x.tip.gap === undefined), JSON.stringify(before.map(x => x.tip)));
    assert.ok(near.length >= 3, 'near samples in front of the row');
    const gaps = near.map(x => x.tip.gap);
    assert.ok(gaps.every((g, i) => !i || g <= gaps[i - 1] + 1e-12) && gaps.at(-1) < gaps[0], 'gap shrinks as the tip approaches');
    const zScale = Math.abs(r.row().getInputScale(new THREE.Vector3()).z), first = before.indexOf(near[0]);
    assert.ok(Math.abs(near[0].tip.gap - (stops[first] * zScale - (kind === 'hand' ? .008 : 0))) < 1e-6, 'gap is axial distance x world scale minus world radius');
    assert.equal(r.selects.length, 0); assert.equal(r.path(), 'Catalog');
    r.along(PASS); r.tick(40);
    assert.equal(r.selects.length, 1, 'one frontal pass, one select');
    assert.equal(r.path(), 'Catalog/Chairs');
    const ev = events(r);
    assert.deepEqual(ev.filter(e => e !== 'path'), ['press', 'release', 'select']);
    const at = e => r.qa().find(x => x.event === e).t;
    assert.ok(at('press') <= at('release') && at('release') <= at('select') && at('select') <= at('path'), 'events and path on one clock');
    const contact = samples(r).find(s => s.tip.region === 'contact');
    assert.ok(contact && contact.tip.gap <= 0, 'a contact sample exists before release');
    const pressed = r.qa().find(e => e.event === 'press');
    assert.equal(pressed.owner, 'xr0'); assert.equal(pressed.kind, 'poke');
  } finally { r.app.dispose(); }
});

test('side exit while pressed, approach from behind and tracking loss produce no select', () => {
  const r = rig({ kind: 'hand' });
  try {
    const row = r.row();
    // Behind: the tip comes up to the row from beyond its back.
    r.along([-.05, -.035, -.025, -.02], 0, 0); r.tick();
    assert.ok(samples(r).some(s => s.tip.region === 'behind'), 'behind is distinguished from contact');
    r.along([.08]); r.tick(5);
    assert.equal(r.selects.length, 0);
    // Press, then slide out sideways past the touch floor, then retreat.
    r.along([.045, .024, .014, .005, .001, -.003]);
    assert.equal(row.press.pressed, true);
    for (const x of [row.w * .3, row.w * .55, row.w * .8]) r.along([-.003], x);
    assert.ok(samples(r).some(s => s.tip.region === 'outside'));
    r.along([.03, .06], row.w * .8); r.tick(20);
    assert.equal(r.selects.length, 0, 'leaving sideways is not a select'); assert.equal(r.path(), 'Catalog');
    // Press, lose the hand, regain it at the same depth: no new press, no select.
    r.along([.045, .024, .014, .005, .001, -.003]);
    assert.equal(row.press.pressed, true);
    r.src.hand.visible = false; r.tick(3);
    assert.ok(samples(r).slice(-3).every(s => s.joint === 'lost' && s.tip.region === 'lost'));
    r.src.hand.visible = true; r.along([-.003, -.003, .005, .03, .06]); r.tick(20);
    assert.equal(r.selects.length, 0, 'tracking loss cancels'); assert.equal(r.path(), 'Catalog');
    assert.ok(events(r).includes('cancel'));
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) for (const kind of ['hand', 'controller']) test(`${mode} ${kind} far: ray hit, owner and select are logged without a gap`, () => {
  const r = rig({ kind, mode });
  try {
    r.aimFar(); r.tick(2);
    const hover = samples(r).at(-1);
    assert.equal(hover.near, false); assert.equal(hover.tip.region, 'far'); assert.equal(hover.tip.gap, undefined);
    assert.equal(hover.ray.hit, true); assert.equal(hover.probe?.kind, 'ray');
    r.edge(true);
    const held = samples(r).at(-1);
    assert.equal(held.probe.pressed, true);
    r.edge(false); r.tick(40);
    assert.equal(r.selects.length, 1); assert.equal(r.path(), 'Catalog/Chairs');
    const press = r.qa().find(e => e.event === 'press'); assert.equal(press.owner, 'xr0'); assert.equal(press.kind, 'ray');
  } finally { r.app.dispose(); }
});

test('enabling the log changes no event or result for the same trajectory', () => {
  const run = qa => {
    const r = rig({ kind: 'hand', qa }), seen = [];
    try {
      r.watch(); for (const t of ['press', 'release', 'select', 'cancel']) r.row().addEventListener(t, () => seen.push(t));
      r.along([.08, .03, .02]); r.along(PASS); r.tick(40);
      r.along([.045, .024, .014, .005, .001, -.003], 0, 0);
      return { seen, path: r.path(), notice: r.app.view.notice, selects: r.selects.length };
    } finally { r.app.dispose(); }
  };
  assert.deepEqual(run(true), run(false));
  const r = rig({ kind: 'hand', qa: false });
  try { assert.equal(r.app.rowQA, undefined, 'off by default'); } finally { r.app.dispose(); }
});

test('PB return 1: a far ray crossing a hidden (Flat menu open) row is a geometry hit, not a row hit; closing restores the routed probe', () => {
  for (const kind of ['hand', 'controller']) {
    const r = rig({ kind, mode: 'flat' });
    try {
      r.aimFar(); r.tick(2);
      assert.equal(samples(r).at(-1).ray.hit, true); assert.equal(samples(r).at(-1).ray.routed, true);
      r.app.view.dock.open(); r.tick(3);
      const hidden = r.qa().filter(e => e.event === 'sample').at(-1);
      assert.equal(hidden.row.visible, false); assert.equal(hidden.row.eligible, false);
      assert.equal(hidden.sources[0].probes.length, 0);
      assert.deepEqual(hidden.sources[0].ray, { hit: false, geometryHit: true, eligible: false }, kind);
      r.app.view.dock.close(); r.tick(3);
      const back = r.qa().filter(e => e.event === 'sample').at(-1);
      assert.equal(back.row.eligible, true); assert.equal(back.sources[0].ray.hit, true); assert.equal(back.sources[0].probes[0].kind, 'ray');
    } finally { r.app.dispose(); }
  }
});

test('PB return 2: a thumb-only press is logged on its own joint with the input radius; the index is reported lost, not as the contact', () => {
  for (const mode of ['contour', 'flat']) {
    const r = rig({ kind: 'hand', mode });
    try {
      const src = r.src, index = src.hand.joints['index-finger-tip'], thumb = src.hand.joints['thumb-tip'];
      delete index.jointRadius; delete thumb.jointRadius; index.visible = false;
      r.watch(); const row = r.row();
      for (const dz of [.06, .03, .014, .008, .004, .001, -.006, .005, .03, .065]) {
        r.app.scene?.updateMatrixWorld?.(true); row.updateMatrixWorld(true);
        const w = row.localToWorld(new THREE.Vector3(0, 0, row.surfaceZ(new THREE.Vector3()) + dz));
        thumb.position.copy(w); src.ray.position.copy(w).add(new THREE.Vector3(0, -.05, .08)); r.tick();
      }
      r.tick(40);
      assert.equal(r.selects.length, 1, mode); assert.equal(r.path(), 'Catalog/Chairs');
      const thumbs = samples(r).flatMap(x => x.probes.filter(p => p.joint === 'thumb-tip' && p.kind === 'poke'));
      assert.ok(thumbs.length >= 6, `thumb probes logged (${thumbs.length})`);
      assert.ok(thumbs.every(p => p.radius === .008 && p.radiusSource === 'input' && Number.isFinite(p.display.gap)), 'actual input radius, not 0');
      assert.ok(samples(r).filter(x => x.probes.length).every(x => x.index.valid === false), 'index validity kept separate');
      const press = r.qa().find(e => e.event === 'press'); assert.equal(press.owner, 'xr0:thumb-tip');
    } finally { r.app.dispose(); }
  }
});

test('PB return 3: while a receded parent keeps its acquired input frame, the display gap uses the current row frame and the capture gap is logged apart', () => {
  const r = rig({ kind: 'hand', mode: 'contour' });
  try {
    r.watch(); const row = r.row();
    r.along([.045, .024, .014, .005, .001, -.003]);
    assert.equal(row.press.pressed, true);
    const c = r.app.view.catalog, level = c.levels.at(-1);
    c.open(level.item.items[0], level.rows[0]);
    const tip = r.src.hand.joints['index-finger-tip'].position.clone();
    for (let i = 0; i < 18; i++) { r.src.hand.joints['index-finger-tip'].position.copy(tip); r.tick(); }
    const s = samples(r).at(-1), p = s.probes.find(x => x.joint === 'index-finger-tip');
    assert.equal(s.row.captureFrame, true, 'the row retains its acquired frame');
    assert.ok(p && p.capture && p.display, 'both frames logged');
    assert.ok(Math.abs(p.display.gap - p.capture.gap) > .005, `display ${p.display.gap} vs capture ${p.capture.gap}`);
    // The held capture frame still reads the fingertip as pressed in (about -14.5 mm);
    // the row as drawn has receded, so the same tip is well in front of it.
    assert.ok(Math.abs(p.capture.gap + .0145) < .001, `capture gap ${p.capture.gap}`);
    assert.ok(p.display.gap > .02, `display gap ${p.display.gap}`);
  } finally { r.app.dispose(); }
});

test('PB R5 cleanup: a disposed recorder no longer listens to the XR source', () => {
  const r = rig({ kind: 'controller' });
  const qa = r.app.rowQA, src = r.src;
  src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'right' } });
  assert.equal(qa.handedness.get('xr0'), 'right');
  r.app.dispose();
  src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'left' } });
  assert.equal(qa.handedness.get('xr0'), 'right', 'no update after dispose');
});
