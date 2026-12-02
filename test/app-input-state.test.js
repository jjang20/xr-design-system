import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));

// R6 · public XR input (synthetic tracked poses and select edges) through the
// real InputSystem -> AppSession path, counting child, parent and app results.
function rig(kind, mode) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const data = new Map([['contour.room-planner.mode.v1', mode]]);
  const app = new AppSession({ T, scene, camera, input, setBrightness() {}, storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } });
  app.setImmersive(true, camera);
  const sources = input.xr.map((src, i) => {
    src.ray.visible = true; src.grip.visible = kind === 'controller'; src.hand.visible = kind === 'hand'; src.hand.joints = {};
    if (kind === 'hand') for (const name of ['index-finger-tip', 'thumb-tip']) { const j = new THREE.Group(); j.jointRadius = .008; src.hand.joints[name] = j; src.hand.add(j); }
    src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: i ? 'right' : 'left', ...(kind === 'hand' ? { hand: {} } : {}) } });
    return src;
  });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { app.prepareHead(camera); scene.updateMatrixWorld(true); input.update(); app.update(1 / 60, camera); } };
  const aim = (object, point = new THREE.Vector3(0, 0, object.frontZ ?? object.t ?? 0), i = 0) => {
    scene.updateMatrixWorld(true);
    const src = sources[i], world = object.localToWorld(point.clone());
    const origin = kind === 'controller' ? new THREE.Vector3(i ? .18 : -.18, 1.35, -.05) : camera.position.clone().add(new THREE.Vector3(i ? .05 : -.05, 0, 0));
    src.ray.position.copy(origin); src.grip.position.copy(origin);
    src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.sub(origin).normalize()); src.grip.quaternion.copy(src.ray.quaternion);
    if (kind === 'hand') { src.hand.joints['index-finger-tip'].position.copy(origin); src.hand.joints['thumb-tip'].position.copy(origin).add(new THREE.Vector3(.04, 0, 0)); }
    tick();
  };
  const edge = (down, i = 0, after = true) => { sources[i].ray.dispatchEvent({ type: down ? 'selectstart' : 'selectend' }); if (after) tick(); };
  const click = (object, i = 0) => { aim(object, undefined, i); edge(true, i); edge(false, i); tick(30); };
  const notices = []; app.addEventListener('notice', e => { if (e.text) notices.push(e.text); });
  const count = target => { const c = { press: 0, release: 0, cancel: 0, select: 0 }; for (const t of Object.keys(c)) target.addEventListener(t, () => c[t]++); return c; };
  return { app, input, sources, tick, aim, edge, click, notices, count, scene, camera };
}

for (const mode of ['contour', 'flat']) for (const kind of ['controller', 'hand']) test(`${mode} ${kind} far · Q155: disable while held cancels once; the old release commits nothing; a fresh press commits once`, () => {
  for (const betweenFrames of [false, true]) {
    const r = rig(kind, mode);
    try {
      const v = r.app.view, place = v.toolbar.buttons[0], rotate = v.toolbar.buttons[1];
      r.click(place); assert.equal(v.notice, 'Place', 'completed A');
      const child = r.count(rotate), parent = { select: 0 }; v.toolbar.addEventListener('select', () => parent.select++);
      r.aim(rotate); r.edge(true); r.tick(2);
      assert.equal(rotate.press.pressed, true);
      rotate.disabled = true; if (!betweenFrames) r.tick(2);
      rotate.disabled = false; if (!betweenFrames) r.tick(2);
      assert.equal(child.cancel, 1, 'cancelled at once');
      r.tick(3); assert.equal(rotate.press.pressed, false, 'a held trigger does not resume');
      r.edge(false); r.tick(30);
      assert.deepEqual([child.select, parent.select], [0, 0], 'old release: no child or parent select');
      assert.equal(v.notice, 'Place', 'completed A kept; no app result');
      r.click(rotate);
      assert.deepEqual([child.press, child.select, parent.select], [2, 1, 1], 'fresh press at the same place commits once');
      assert.equal(v.notice, 'Rotate (soft)');
      assert.equal(child.cancel, 1, 'no duplicate cancel');
    } finally { r.app.dispose(); }
  }
});

test('static disabled (Q148): no press, no give, no select; enabling mid-hold gives nothing until a fresh press', () => {
  for (const mode of ['contour', 'flat']) for (const kind of ['controller', 'hand']) {
    const r = rig(kind, mode);
    try {
      const del = r.app.view.toolbar.buttons[3], c = r.count(del), parent = { select: 0 };
      r.app.view.toolbar.addEventListener('select', () => parent.select++);
      r.aim(del); r.edge(true); let deepest = 0, scaleZ = 1;
      for (let i = 0; i < 10; i++) { r.tick(); deepest = Math.max(deepest, del.press.depth); scaleZ = Math.min(scaleZ, del.body?.scale.z ?? 1); }
      assert.deepEqual([c.press, c.release, c.select, parent.select], [0, 0, 0, 0], `${mode} ${kind}`);
      assert.equal(deepest, 0); assert.equal(scaleZ, 1, 'no give');
      del.disabled = false; r.tick(3); r.edge(false); r.tick(20);
      assert.equal(c.select, 0, 'held trigger across enable: nothing');
      r.click(del); assert.equal(c.select, 1, 'fresh press after enable commits once');
    } finally { r.app.dispose(); }
  }
});

for (const mode of ['contour', 'flat']) for (const kind of ['controller', 'hand']) test(`${mode} ${kind} · PB R6 return: edges between frames keep their acquisition: availability change, moved target or empty space commit nothing`, () => {
  const r = rig(kind, mode);
  try {
    const v = r.app.view, place = v.toolbar.buttons[0], rotate = v.toolbar.buttons[1], rc = r.count(rotate), pc = r.count(place);
    // disable/enable between the two edges, no frames at all.
    r.aim(rotate); r.edge(true, 0, false); rotate.disabled = true; rotate.disabled = false; r.edge(false, 0, false); r.tick(20);
    // pressed while disabled, enabled before up.
    rotate.disabled = true; r.aim(rotate); r.edge(true, 0, false); rotate.disabled = false; r.edge(false, 0, false); r.tick(20);
    // hover Rotate, move to Place for down, back to Rotate for up (no frames).
    r.aim(rotate);
    const at = o => { r.scene.updateMatrixWorld(true); const w = o.localToWorld(new THREE.Vector3(0, 0, o.frontZ ?? o.t ?? 0)); const src = r.sources[0], origin = src.ray.position.clone(); src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), w.sub(origin).normalize()); src.ray.updateMatrixWorld(true); };
    at(place); r.edge(true, 0, false); at(rotate); r.edge(false, 0, false); r.tick(20);
    // down in empty space, up on Rotate.
    const src = r.sources[0]; src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)); src.ray.updateMatrixWorld(true);
    r.edge(true, 0, false); at(rotate); r.edge(false, 0, false); r.tick(20);
    assert.deepEqual([rc.select, pc.select], [0, 0], 'no invented target, owner or availability');
    assert.deepEqual(r.notices.filter(t => /Rotate|Place/.test(t)), []);
    // The ordinary same-target short tap still commits once.
    r.aim(rotate); r.edge(true, 0, false); r.edge(false, 0, false); r.tick(20);
    assert.equal(rc.select, 1);
  } finally { r.app.dispose(); }
});

test('PB R6 return: Q165 is a fingertip exception; a still controller grip met by the re-enabled skin does not press, a newly advancing grip does', () => {
  const r = rig('controller', 'contour');
  try {
    const rotate = r.app.view.toolbar.buttons[1], c = r.count(rotate), src = r.sources[0];
    const at = z => { r.scene.updateMatrixWorld(true); const w = rotate.localToWorld(new THREE.Vector3(0, 0, z)); src.grip.position.copy(w); src.ray.position.copy(w); src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)); r.tick(); };
    const scale = Math.abs(rotate.getInputScale(new THREE.Vector3()).z), hold = rotate.surfaceZ(new THREE.Vector3(), 0) + .0005 / scale;
    rotate.disabled = true;
    for (const dz of [.03, .015, .006]) at(hold + dz);
    for (let i = 0; i < 40; i++) at(hold);
    rotate.disabled = false;
    for (let i = 0; i < 40; i++) at(hold);
    assert.deepEqual([c.press, c.select], [0, 0], 'surface rising into a still grip: nothing');
    for (const dz of [.01, .02, .03]) at(hold + dz);   // back off in front
    for (const dz of [.012, .006, .002, -.002, -.004]) at(rotate.surfaceZ(new THREE.Vector3()) + dz);
    for (const dz of [.01, .03, .06]) at(rotate.surfaceZ(new THREE.Vector3()) + dz);
    r.tick(30);
    assert.deepEqual([c.press, c.select], [1, 1], 'a newly advancing grip presses normally');
    assert.equal(r.app.view.notice, 'Rotate (soft)');
  } finally { r.app.dispose(); }
});

test('Q165: a re-enabled surface rising into a fingertip held in front is a new press; enable alone, a separated hand or a finger still inside is not', () => {
  const run = (gapMm, { insideAtDisable = false } = {}) => {
    const r = rig('hand', 'contour');
    try {
      const rotate = r.app.view.toolbar.buttons[1], c = r.count(rotate), src = r.sources[0];
      const at = z => { r.scene.updateMatrixWorld(true); const w = rotate.localToWorld(new THREE.Vector3(0, 0, z)); src.hand.joints['index-finger-tip'].position.copy(w); src.hand.joints['thumb-tip'].position.copy(w).add(new THREE.Vector3(.12, 0, 0)); r.tick(); };
      const scale = Math.abs(rotate.getInputScale(new THREE.Vector3()).z), radius = .008 / scale;
      if (insideAtDisable) { for (const dz of [.04, .02, .008, .002]) at(rotate.surfaceZ(new THREE.Vector3()) + radius + dz); for (const dz of [-.001, -.003]) at(rotate.surfaceZ(new THREE.Vector3()) + radius + dz); assert.equal(rotate.press.pressed, true); }
      rotate.disabled = true;
      const restZ = rotate.surfaceZ(new THREE.Vector3(), 0);   // flat skin while disabled (no inflation)
      const hold = restZ + radius + gapMm / 1000 / scale;
      if (!insideAtDisable) for (const dz of [.04, .02, .01]) at(hold + dz);
      for (let i = 0; i < 40; i++) at(insideAtDisable ? rotate.surfaceZ(new THREE.Vector3()) + radius - .003 : hold);
      const before = c.press;
      rotate.disabled = false;
      for (let i = 0; i < 40; i++) at(insideAtDisable ? rotate.surfaceZ(new THREE.Vector3(), 0) + radius - .003 : hold);
      const pressed = c.press - before;
      for (const dz of [.004, .01, .03, .06]) at(hold + dz);
      r.tick(30);
      return { pressed, select: c.select, notice: r.app.view.notice, lift: rotate.lift };
    } finally { r.app.dispose(); }
  };
  const rising = run(.5);
  assert.equal(rising.pressed, 1, `the rising skin (lift ${rising.lift}) meets a still fingertip: one new press`);
  assert.equal(rising.select, 1); assert.equal(rising.notice, 'Rotate (soft)');
  const separated = run(25);
  assert.deepEqual([separated.pressed, separated.select], [0, 0], 'a separated hand: nothing');
  const inside = run(0, { insideAtDisable: true });
  assert.deepEqual([inside.pressed, inside.select], [0, 0], 'the old attempt does not resume for a finger still inside');
});

for (const mode of ['contour', 'flat']) for (const kind of ['controller', 'hand']) test(`${mode} ${kind} far: both edges between two frames commit once, on the target and owner of that moment`, () => {
  const r = rig(kind, mode);
  try {
    r.app.enableRowQA('Chairs');
    const v = r.app.view, place = v.toolbar.buttons[0], c = r.count(place);
    r.aim(place); r.edge(true, 0, false); r.edge(false, 0, false); r.tick(30);
    assert.deepEqual([c.press, c.release, c.select], [1, 1, 1]); assert.deepEqual(r.notices, ['Place']);
    // A normal held press is unchanged.
    r.click(place); assert.equal(c.select, 2);
    // Catalog row via the R5 log: press, release, select and the path on one clock.
    const row = v.catalog.levels.at(-1).rows[1];
    r.aim(row); r.edge(true, 0, false); r.edge(false, 0, false); r.tick(40);
    const ev = r.app.rowQA.summary().map(e => e.event);
    assert.deepEqual(ev.filter(e => e !== 'path'), ['press', 'release', 'select']);
    assert.ok(ev.includes('path'));
    assert.deepEqual(r.app.rowQA.summary().filter(e => e.event !== 'path').map(e => e.kind), ['ray', 'ray', 'ray'], 'the R5 log shows a far (ray) tap, not a near poke');
    // Reset, loss, hidden target or replacement between the two edges: nothing.
    const after = r.notices.length;
    r.aim(v.toolbar.buttons[0]); r.edge(true, 0, false); r.app.request('reset'); r.tick(); r.edge(false, 0, false); r.tick(20);
    const w = r.app.view, p2 = w.toolbar.buttons[0];
    r.aim(p2); r.edge(true, 0, false); r.sources[0].ray.visible = false; r.edge(false, 0, false); r.tick(5); r.sources[0].ray.visible = true; r.tick(5);
    r.aim(p2); r.edge(true, 0, false); w.toolbar.visible = false; r.edge(false, 0, false); w.toolbar.visible = true; r.tick(10);
    assert.deepEqual(r.notices.slice(after).filter(t => t === 'Place'), [], 'no result from interrupted edges');
  } finally { r.app.dispose(); }
});

test('both edges between frames on a button another source holds: only the owner commits', () => {
  const r = rig('controller', 'contour');
  try {
    const place = r.app.view.toolbar.buttons[0], c = r.count(place);
    r.aim(place, undefined, 0); r.edge(true, 0); r.tick(2);
    assert.equal(place.pressOwner, 'xr0');
    r.aim(place, undefined, 1); r.edge(true, 1, false); r.edge(false, 1, false); r.tick(5);
    assert.equal(place.pressOwner, 'xr0'); assert.equal(c.select, 0);
    r.edge(false, 0); r.tick(20);
    assert.deepEqual([c.press, c.select], [1, 1], 'owner only');
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) for (const kind of ['controller', 'hand']) test(`${mode} ${kind} · PB R6 return: another source's tap between frames does not sample a press the first source never validly acquired`, () => {
  for (const variant of ['moved', 'availability', 'empty', 'control']) {
    const r = rig(kind, mode);
    try {
      const v = r.app.view, [place, rotate, lock] = v.toolbar.buttons, rc = r.count(rotate), lc = r.count(lock);
      r.aim(variant === 'control' ? rotate : rotate, undefined, 0); r.aim(lock, undefined, 1); r.tick();
      const turn = (i, o) => { r.scene.updateMatrixWorld(true); const src = r.sources[i], w = o ? o.localToWorld(new THREE.Vector3(0, 0, o.frontZ ?? o.t ?? 0)) : src.ray.position.clone().add(new THREE.Vector3(0, 1, 0)); src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), w.sub(src.ray.position).normalize()); src.ray.updateMatrixWorld(true); };
      if (variant === 'moved') { turn(0, place); r.edge(true, 0, false); turn(0, rotate); }
      if (variant === 'availability') { r.edge(true, 0, false); rotate.disabled = true; rotate.disabled = false; }
      if (variant === 'empty') { turn(0, null); r.edge(true, 0, false); turn(0, rotate); }
      if (variant === 'control') r.edge(true, 0, false);
      r.edge(true, 1, false); r.edge(false, 1, false); r.edge(false, 0, false); r.tick(20);
      assert.equal(lc.select, 1, `${variant}: the other source's tap commits`);
      assert.equal(rc.select, variant === 'control' ? 1 : 0, `${variant}: Rotate`);
    } finally { r.app.dispose(); }
  }
});

test('PB R6 return: after re-enable a still fingertip presses only on real contact with the risen skin; a moving one approaches normally', () => {
  const run = (gapMm, { approach = false } = {}) => {
    const r = rig('hand', 'contour');
    try {
      const rotate = r.app.view.toolbar.buttons[1], c = r.count(rotate), src = r.sources[0];
      let minGap = Infinity, gapAtPress = null;
      rotate.addEventListener('press', () => { gapAtPress = lastGap; });
      let lastGap = null;
      const scale = Math.abs(rotate.getInputScale(new THREE.Vector3()).z), radius = .008 / scale;
      const at = z => { r.scene.updateMatrixWorld(true); const w = rotate.localToWorld(new THREE.Vector3(0, 0, z)); src.hand.joints['index-finger-tip'].position.copy(w); src.hand.joints['thumb-tip'].position.copy(w).add(new THREE.Vector3(.12, 0, 0)); r.tick(); lastGap = (z - rotate.surfaceZ(new THREE.Vector3())) * scale - .008; minGap = Math.min(minGap, lastGap); };
      rotate.disabled = true;
      const hold = rotate.surfaceZ(new THREE.Vector3(), 0) + radius + gapMm / 1000 / scale;
      for (const dz of [.04, .02]) at(hold + dz);
      for (let i = 0; i < 40; i++) at(hold);
      rotate.disabled = false;
      for (let i = 0; i < 45; i++) at(hold);
      if (approach) for (const dz of [.004, .002, 0, -.002, -.004]) at(rotate.surfaceZ(new THREE.Vector3()) + radius + dz);
      const pressed = c.press;
      for (const dz of [.01, .03, .06]) at(hold + dz); r.tick(30);
      return { pressed, select: c.select, gapAtPress, minGap };
    } finally { r.app.dispose(); }
  };
  for (const gap of [11, 13]) { const x = run(gap); assert.equal(x.pressed, 0, `${gap} mm, still: no press before contact (min gap ${(x.minGap * 1000).toFixed(2)} mm)`); assert.equal(x.select, 0); }
  for (const gap of [.5, 5]) { const x = run(gap); assert.equal(x.pressed, 1, `${gap} mm: the risen skin meets the fingertip`); assert.ok(x.gapAtPress <= 1e-9, `pressed at real contact (${x.gapAtPress})`); assert.equal(x.select, 1); }
  assert.equal(run(25).pressed, 0, '25 mm: nothing');
  const moving = run(25, { approach: true }); assert.equal(moving.pressed, 1, 'a new approach after re-enable presses normally'); assert.equal(moving.select, 1);
});

test('PB R6 return: after re-enable a slow fresh approach presses at 30, 60 and 120 Hz; still fingertip and grip rules hold', () => {
  for (const kind of ['hand', 'controller']) for (const hz of [30, 60, 120]) for (const disabledFirst of [true, false]) {
    const r = rig(kind, 'contour');
    try {
      const rotate = r.app.view.toolbar.buttons[1], c = r.count(rotate), src = r.sources[0];
      const scale = Math.abs(rotate.getInputScale(new THREE.Vector3()).z), radius = kind === 'hand' ? .008 / scale : 0;
      const at = z => { r.scene.updateMatrixWorld(true); const w = rotate.localToWorld(new THREE.Vector3(0, 0, z)); if (kind === 'hand') { src.hand.joints['index-finger-tip'].position.copy(w); src.hand.joints['thumb-tip'].position.copy(w).add(new THREE.Vector3(.12, 0, 0)); } else { src.grip.position.copy(w); src.ray.position.copy(w).add(new THREE.Vector3(0, -.3, .2)); src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)); } r.tick(); };
      const rest = rotate.surfaceZ(new THREE.Vector3(), 0) + radius;
      if (disabledFirst) { rotate.disabled = true; for (let i = 0; i < 40; i++) at(rest + .032 / scale); rotate.disabled = false; }
      for (let i = 0; i < 10; i++) at(rest + .032 / scale);
      const step = .024 / hz;
      for (let d = .032; d > -.008; d -= step) at(rest + d / scale);
      for (let d = -.008; d < .04; d += step * 2) at(rest + d / scale);
      r.tick(30);
      assert.deepEqual([c.press, c.select], [1, 1], `${kind} ${hz} Hz ${disabledFirst ? 'after re-enable' : 'enabled'}`);
    } finally { r.app.dispose(); }
  }
});

for (const mode of ['contour', 'flat']) for (const kind of ['controller', 'hand']) test(`${mode} ${kind} · PB R6 return: a far down whose ray is already lost acquires nothing when the ray returns`, () => {
  const r = rig(kind, mode);
  try {
    const rotate = r.app.view.toolbar.buttons[1], c = r.count(rotate), src = r.sources[1];
    r.aim(rotate, undefined, 1); r.tick(2);
    src.ray.visible = false; src.ray.dispatchEvent({ type: 'selectstart' }); src.ray.visible = true; r.tick(2);
    src.ray.dispatchEvent({ type: 'selectend' }); r.tick(20);
    assert.deepEqual([c.press, c.select], [0, 0], 'lost-at-down: nothing');
    r.click(rotate, 1); assert.equal(c.select, 1, 'next fresh tap: 1');
  } finally { r.app.dispose(); }
});
