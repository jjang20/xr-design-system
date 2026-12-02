import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));

// Synthetic tracked-pointer / articulated-hand poses. No direct control state,
// probes, values, press or grab injection. Events -> InputSystem.update -> app.
function rig(kind, index = 0) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const brightness = [], app = new AppSession({ T, scene, camera, input, setBrightness: v => brightness.push(v) });
  app.setImmersive(true, camera);
  const src = input.xr[index]; src.ray.visible = true;
  src.grip.visible = kind === 'controller'; src.hand.visible = kind === 'hand';
  src.hand.joints = {};
  if (kind === 'hand') for (const name of ['index-finger-tip', 'thumb-tip']) {
    const joint = new THREE.Group(); joint.jointRadius = .008; src.hand.joints[name] = joint; src.hand.add(joint);
  }
  src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: index ? 'right' : 'left', ...(kind === 'hand' ? { hand: {} } : {}) } });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { app.prepareHead(camera); scene.updateMatrixWorld(true); camera.updateMatrixWorld(true); input.update(); app.update(1 / 60, camera); } };
  const aim = (object, point = new THREE.Vector3(0, 0, object.frontZ ?? object.t ?? 0)) => {
    scene.updateMatrixWorld(true);
    const world = object.localToWorld(point.clone());
    const origin = kind === 'controller' ? new THREE.Vector3(index ? .18 : -.18, 1.35, -.05) : camera.position.clone();
    src.ray.position.copy(origin);
    src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.clone().sub(origin).normalize());
    src.grip.position.copy(origin); src.grip.quaternion.copy(src.ray.quaternion);
    if (kind === 'hand') {
      src.hand.joints['index-finger-tip'].position.copy(origin);
      src.hand.joints['thumb-tip'].position.copy(origin).add(new THREE.Vector3(.04, 0, 0));
    }
    tick();
  };
  const edge = down => { src.ray.dispatchEvent({ type: down ? 'selectstart' : 'selectend' }); tick(); };
  const click = (obj, point) => { aim(obj, point); edge(true); edge(false); tick(100); };
  tick();
  return { app, scene, camera, input, src, tick, aim, edge, click, brightness };
}
for (const kind of ['controller', 'hand']) for (const mode of ['contour', 'flat']) test(`${mode}: ${kind}-only public XR actions, Lamp, window and Dock manipulation`, () => {
  const r = rig(kind, mode === 'flat' ? 1 : 0);
  try {
    r.click(r.app.bar.buttons[mode === 'flat' ? 1 : 0]);
    assert.equal(r.app.mode, mode); let v = r.app.view;
    r.click(v.toolbar.buttons[0]); assert.equal(v.notice, 'Place');
    r.click(v.toolbar.buttons[3]); assert.equal(v.notice, 'Place');
    r.click(v.catalog.levels.at(-1).rows[1]); assert.equal(v.catalog.levels.at(-1).item.label, 'Chairs');
    r.click(v.catalog.levels.at(-1).rows[0]); assert.equal(v.notice, 'Lounge chair selected');
    if (mode === 'flat') r.click(v.catalog.levels[0].back);
    else { const rear = v.catalog.levels.at(-2); r.click(rear.panel, new THREE.Vector3(0, rear.panel.h / 2 - v.catalog.levelLayout(rear.item).titleBand / 2, rear.panel.t)); }
    assert.equal(v.catalog.levels.length, 1);
    const slider = v.slider;
    r.aim(slider, mode === 'flat' ? new THREE.Vector3(-slider.width * .30, .019, slider.frontZ) : new THREE.Vector3(0, 0, slider.frontZ));
    r.edge(true); assert.equal(slider.grab?.id, r.src.id, 'Lamp acquired by current XR source');
    const before = slider.value;
    if (mode === 'flat') {
      assert.ok(Math.abs(before - .20) < .005, 'fresh select reaches the tall track target away from the thumb');
      assert.equal(slider.readout.text, '20%');
    }
    r.aim(slider, mode === 'flat' ? new THREE.Vector3(slider.width * .35, 0, slider.frontZ) : new THREE.Vector3(0, slider.travel * .3, slider.frontZ));
    if (mode === 'flat') {
      assert.equal(slider.fill.scale.x, slider.value);
      assert.equal(slider.readout.text, Math.round(slider.value * 100) + '%');
    }
    r.edge(false); assert.notEqual(slider.value, before, 'held ray changes Lamp without wheel'); assert.equal(r.brightness.at(-1), slider.value);
    const level = v.catalog.levels[0], move = level.surface;
    const mp = mode === 'flat' ? new THREE.Vector3() : new THREE.Vector3(-level.size.W / 2 + .003, 0, level.panel.t);
    r.aim(move, mp); r.edge(true); assert.equal(v.catalog.controls.held?.id, r.src.id, 'window move acquired');
    const position = v.catalog.position.clone(); r.aim(move, mp.clone().add(new THREE.Vector3(.025, 0, 0))); r.edge(false); assert.ok(position.distanceTo(v.catalog.position) > .005);
    r.aim(level.corners[1]); r.edge(true); assert.equal(v.catalog.controls.held?.id, r.src.id, 'window resize acquired');
    const scale = v.catalog.scale.x; r.aim(level.corners[1], new THREE.Vector3(.025, -.01, level.corners[1].frontZ ?? 0)); r.edge(false); assert.notEqual(v.catalog.scale.x, scale);
    const d = v.dock;
    for (let i = 0; i < d.icons.length; i++) {
      if (mode === 'flat') { r.click(d.appsButton); assert.equal(d.opened, true); }
      const tile = d.icons[i];
      const caption = mode === 'flat' && i % 2 ? tile.caption : null;
      r.click(tile, caption ? caption.position : tile.centre); assert.equal(v.notice, `Opened ${d.icons[i].app.label}`);
      if (mode === 'flat') assert.equal(d.opened, false);
    }
    r.aim(d.handle); r.edge(true); assert.equal(d.rail.held?.id, r.src.id, 'Dock placement acquired');
    const pose = d.position.clone(); r.aim(d.handle, new THREE.Vector3(.02, .02, 0)); r.edge(false); assert.ok(pose.distanceTo(d.position) > .005);
    const end = d.ends?.[1] ?? d.shelf;
    const ep = mode === 'flat' ? new THREE.Vector3() : (() => { const [x, z] = d.arc(d.length / 2 - d.pad / 2, 0); return new THREE.Vector3(x, d.shelfShape.heightAt(0) * d.neck * d.size, z); })();
    r.aim(end, ep); r.edge(true);
    assert.equal((d.held ?? d.grip?.held)?.id, r.src.id, 'Dock end acquired');
    const size = d.size; r.aim(end, ep.clone().add(new THREE.Vector3(.04, 0, 0))); r.edge(false); r.tick(100); assert.notEqual(d.size, size);
    r.click(r.app.bar.buttons[mode === 'flat' ? 0 : 1]); assert.notEqual(r.app.mode, mode); assert.equal(r.app.immersive, true);
    r.click(r.app.bar.buttons[2]); assert.equal(r.app.view.slider.value, .4);
  } finally { r.app.dispose(); }
});

test('XR ray tracking loss cancels Lamp owner; held reconnection and other source cannot continue its drag', () => {
  const r = rig('controller');
  try {
    const s = r.app.view.slider; r.aim(s, new THREE.Vector3(0, 0, s.frontZ)); r.edge(true); assert.equal(s.grab?.id, 'xr0');
    r.src.ray.visible = false; r.tick(); assert.equal(s.grab, null, 'pose loss is cancellation, not a stale ray');
    const value = s.value; r.src.ray.visible = true; r.aim(s, new THREE.Vector3(0, 0, s.frontZ + .02)); assert.equal(s.grab, null); assert.equal(s.value, value);
    r.edge(false); r.aim(s, new THREE.Vector3(0, 0, s.frontZ)); r.edge(true); assert.equal(s.grab?.id, 'xr0');
    r.src.ray.dispatchEvent({ type: 'disconnected' }); r.tick(); assert.equal(s.grab, null);
  } finally { r.app.dispose(); }
});

for (const kind of ['controller', 'hand']) test(`${kind} direct contact and near grab survive app-only ray arbitration`, () => {
  const r = rig(kind);
  try {
    const contact = (object, local) => {
      r.scene.updateMatrixWorld(true);
      const point = object.localToWorld(local.clone());
      if (kind === 'controller') r.src.grip.position.copy(point);
      else {
        r.src.hand.joints['index-finger-tip'].position.copy(point);
        r.src.hand.joints['thumb-tip'].position.copy(point).add(new THREE.Vector3(.04, 0, 0));
      }
      r.tick(3);
    };
    const touch = b => { for (const dz of [.045, .024, .014, .005, .001, -.003, .005, .015, .03, .05]) contact(b, new THREE.Vector3(0, 0, b.t + dz)); };
    for (const mode of ['flat', 'contour']) {
      touch(r.app.bar.buttons[mode === 'flat' ? 1 : 0]); assert.equal(r.app.mode, mode);
      touch(r.app.view.toolbar.buttons[0]); assert.equal(r.app.view.notice, 'Place');
      if (mode === 'flat') {
        const s = r.app.view.slider;
        const trackPoint = (x, dz) => new THREE.Vector3(x * s.width, .018, s.frontZ + dz);
        for (const dz of [.035, .024, .015, .009, .004, -.002]) contact(s, trackPoint(-.25, dz));
        assert.equal(s.grab?.id, r.src.id, 'near contact acquires the track outside the old target');
        contact(s, trackPoint(.25, -.002));
        assert.ok(Math.abs(s.value - .75) < .005);
        assert.equal(r.brightness.at(-1), s.value);
        contact(s, trackPoint(.25, .05));
        assert.equal(s.grab, null, 'retreat ends direct contact');
      }
      const l = r.app.view.catalog.levels[0], h = l.surface;
      const p = mode === 'flat' ? new THREE.Vector3(0, 0, .003) : new THREE.Vector3(-l.size.W / 2 + .002, 0, l.panel.t + .003);
      contact(h, p); r.edge(true); assert.equal(r.app.view.catalog.controls.held?.id, r.src.id);
      const before = r.app.view.catalog.position.clone(); contact(h, p.clone().add(new THREE.Vector3(.025, 0, 0)));
      r.edge(false); assert.ok(r.app.view.catalog.position.distanceTo(before) > .005);
    }
  } finally { r.app.dispose(); }
});

test('second controller cannot steal a held Lamp; disconnect and source-kind replacement do not commit stale Button input', () => {
  const r = rig('controller');
  try {
    const s = r.app.view.slider; r.aim(s, new THREE.Vector3(0, 0, s.frontZ)); r.edge(true);
    const other = r.input.xr[1]; other.hand.visible = false; other.ray.visible = other.grip.visible = true;
    other.ray.position.copy(r.src.ray.position); other.grip.position.copy(other.ray.position); other.ray.quaternion.copy(r.src.ray.quaternion);
    other.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', hand: null } });
    other.ray.dispatchEvent({ type: 'selectstart' }); r.tick(); assert.equal(s.grab?.id, 'xr0'); assert.equal(other.resetBlocked, true);
    r.edge(false); r.tick(); assert.equal(s.grab, null); // other held trigger is not a new acquisition
    other.ray.dispatchEvent({ type: 'selectend' }); r.tick();
    const b = r.app.view.toolbar.buttons[0]; r.aim(b); r.edge(true); assert.equal(b.press.pressed, true);
    r.src.ray.dispatchEvent({ type: 'disconnected' }); r.tick(); assert.equal(r.app.view.notice, '');
    r.src.hand.visible = true; r.src.grip.visible = false;
    r.src.hand.joints = { 'index-finger-tip': new THREE.Group(), 'thumb-tip': new THREE.Group() };
    for (const joint of Object.values(r.src.hand.joints)) { joint.position.copy(r.camera.position); r.src.hand.add(joint); }
    r.src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', hand: {} } }); r.tick();
    r.edge(false); assert.equal(r.app.view.notice, ''); assert.equal(b.press.pressed, false);
  } finally { r.app.dispose(); }
});

for (const kind of ['controller', 'hand']) test(`Contour child close: ${kind} returns exactly one Catalog pane per fresh input`, () => {
  const r = rig(kind);
  try {
    const catalog = r.app.view.catalog, root = catalog.levels[0];
    const parked = catalog.position.clone(), notices = [];
    catalog.addEventListener('back', e => notices.push(e.level));
    assert.ok(!root.closeButton);
    const eligible = () => r.input.collect().items.filter(b => b.name === 'Close current pane');
    const advance = (row, title) => {
      r.click(catalog.levels.at(-1).rows[row]);
      const front = catalog.levels.at(-1);
      assert.equal(front.item.label, title);
      assert.ok(front.closeButton, 'the front child needs a close control');
      assert.deepEqual(eligible().map(b => b.uuid), [front.closeButton.uuid]);
      return front;
    };
    const sofas = advance(0, 'Sofas'), modular = advance(1, 'Modular');
    const ottoman = advance(1, 'Ottoman');
    assert.equal(sofas.closeButton.visible, false);
    assert.equal(modular.closeButton.visible, false);
    if (kind === 'controller') {
      r.aim(ottoman.closeButton); r.edge(true);
      assert.equal(ottoman.closeButton.press.pressed, true);
      r.src.ray.visible = false; r.tick(); r.edge(false);
      assert.equal(ottoman.closeButton.press.pressed, false);
      assert.deepEqual(notices, [], 'lost controller cannot dismiss the child');
      r.src.ray.visible = true;
    }
    for (const [departing, parent] of [[ottoman, modular], [modular, sofas], [sofas, root]]) {
      const button = departing.closeButton, startScale = departing.cur.sx;
      if (kind === 'controller') {
        r.aim(button); r.edge(true); r.tick(4);
        assert.equal(button.pressOwner, r.src.id);
        assert.equal(catalog.levels.at(-1), departing);
        r.edge(false);
      } else {
        const touch = dz => {
          r.scene.updateMatrixWorld(true);
          const p = button.localToWorld(new THREE.Vector3(0, 0, button.frontZ + dz));
          r.src.hand.joints['index-finger-tip'].position.copy(p);
          r.src.hand.joints['thumb-tip'].position.copy(p).x += .06;
          r.tick();
        };
        for (const dz of [.06, .035, .02, .01, .003, -.001]) touch(dz);
        assert.equal(button.pressOwner, r.src.id); // The index keeps the hand source ID.
        assert.equal(button.pressKind, 'poke');
        assert.equal(catalog.levels.at(-1), departing);
        for (const dz of [.006, .018, .035, .08]) touch(dz);
      }
      assert.equal(catalog.levels.at(-1), parent);
      assert.equal(departing.closeButton.visible, false);
      assert.ok(!eligible().includes(button));
      assert.ok(departing.pushExit.z < 0, 'depth exit, not a return into the source row');
      assert.ok(Math.abs(departing.pushExit.sx - startScale) < 1e-9, 'no collapse into the source row');
      assert.ok(departing.pushParents.some(p => p.level === parent));
      r.tick(100);
      assert.equal(catalog.levels.at(-1), parent, 'no second pop during recovery');
      assert.ok(catalog.position.equals(parked));
    }
    assert.deepEqual(notices, [2, 1, 0]);
    assert.deepEqual(eligible(), []);
  } finally { r.app.dispose(); }
});

test('a fresh press on the returning parent × keeps its acquired frame while the pane moves', () => {
  const r = rig('controller');
  try {
    const c = r.app.view.catalog;
    r.click(c.levels[0].rows[0]);
    const sofas = c.levels.at(-1);
    r.click(sofas.rows[1]);
    r.aim(c.levels.at(-1).closeButton); r.edge(true); r.edge(false);
    assert.equal(c.levels.at(-1).group.uuid, sofas.group.uuid);
    assert.equal(c.settled, false);
    r.aim(sofas.closeButton); r.edge(true);
    assert.equal(sofas.closeButton.press.pressed, true);
    r.tick(75); // Same world ray; the parent returns to the front under the held trigger.
    assert.equal(sofas.closeButton.press.pressed, true, 'pane animation alone cannot cancel the acquired press');
    r.edge(false); assert.equal(c.levels.length, 1);
  } finally { r.app.dispose(); }
});
