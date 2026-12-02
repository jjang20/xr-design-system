import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession, MODE_KEY } from '../demo/app/AppSession.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));
function rig(storage) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const el = new THREE.EventDispatcher();
  const xr = { isPresenting: false, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { domElement: el, xr } });
  const brightness = [], app = new AppSession({ T, scene, camera, input, storage, setBrightness: v => brightness.push(v) });
  const ptr = { id: 'app-ray', state: {} };
  const ray = (b, down) => {
    scene.updateMatrixWorld(true);
    input.rayStep(ptr, new THREE.Ray(b.localToWorld(new THREE.Vector3(0, 0, .3)), new THREE.Vector3(0, 0, -1).transformDirection(b.matrixWorld)), down, 0, input.collect().items);
    app.update(1 / 60, camera);
  };
  return { app, scene, camera, input, brightness, ray, click(b) { ray(b, false); ray(b, true); ray(b, false); } };
}
test('app modes switch repeatedly, reset state and retain only the last mode across relaunch', () => {
  const data = new Map(), storage = { getItem: key => data.get(key), setItem: (key, v) => data.set(key, v) };
  const r = rig(storage);
  try {
    assert.equal(r.app.mode, 'contour');
    for (const mode of ['flat', 'contour', 'flat', 'contour', 'flat']) {
      const old = r.app.view;
      old.slider.setValue(.8); old.catalog.position.x = 4;
      r.app.request(mode); r.app.update(0);
      assert.equal(old.disposed, true); assert.equal(r.app.view.condition, mode);
      assert.equal(r.app.view.slider.value, .4); assert.equal(r.app.view.catalog.position.x, -.02);
      assert.equal(r.app.view.notice, ''); assert.equal(r.app.view.dock.size, 1);
    }
    r.click(r.app.view.toolbar.buttons[0]); assert.equal(r.app.view.notice, 'Place');
    const same = r.app.view; r.app.request('flat'); r.app.update(0); assert.equal(r.app.view, same);
    r.app.request('reset'); r.app.update(0); assert.equal(r.app.view.notice, ''); assert.equal(same.disposed, true);
    assert.equal(data.get(MODE_KEY), 'flat'); assert.equal(data.size, 1);
  } finally { r.app.dispose(); }
  const reopened = rig(storage);
  assert.equal(reopened.app.mode, 'flat'); assert.equal(reopened.app.view.notice, ''); reopened.app.dispose();
});
test('spatial chrome public ray acquisition changes mode without ending immersive session, including an open drawer', () => {
  const r = rig();
  try {
    assert.ok(!r.input.collect().items.includes(r.app.bar.buttons[0]));
    r.app.setImmersive(true, r.camera);
    assert.ok(r.input.collect().items.includes(r.app.bar.buttons[1]));
    r.click(r.app.bar.buttons[1]); assert.equal(r.app.mode, 'flat'); assert.equal(r.app.immersive, true);
    r.click(r.app.view.dock.appsButton); assert.equal(r.app.view.dock.opened, true);
    const old = r.app.view;
    r.click(r.app.bar.buttons[0]); assert.equal(r.app.mode, 'contour'); assert.equal(old.disposed, true);
    assert.equal(old.dock.menu.parent, null); assert.equal(r.app.immersive, true);
    r.click(r.app.view.toolbar.buttons[0]); assert.equal(r.app.view.notice, 'Place');
    r.click(r.app.bar.buttons[2]); assert.equal(r.app.view.notice, '');
    r.app.setImmersive(false); assert.ok(!r.input.collect().items.includes(r.app.bar.buttons[0]));
  } finally { r.app.dispose(); }
});
test('spatial mode controls accept direct touch, while replacement blocks old held input and retires old results', () => {
  const r = rig();
  try {
    r.app.setImmersive(true, r.camera);
    const b = r.app.bar.buttons[1], items = () => r.input.collect().items;
    const source = { id: 'touch', state: {}, selecting: false };
    const touch = z => { r.scene.updateMatrixWorld(true); r.input.pokeStep(source, b.localToWorld(new THREE.Vector3(0, 0, z)), items()); r.app.update(1 / 60, r.camera); };
    touch(b.t + .02); touch(b.t - .006); touch(b.t + .02);
    assert.equal(r.app.mode, 'flat');
    const old = r.app.view; r.ray(old.toolbar.buttons[0], true); r.input.mouse.pressed = true;
    r.app.request('contour'); r.app.update(0);
    assert.equal(r.input.mouse.resetBlocked, true); assert.equal(old.disposed, true);
    old.toolbar.buttons[0].dispatchEvent({ type: 'select' }); assert.equal(r.app.view.notice, '');
  } finally { r.app.dispose(); }
});
test('denied or corrupt mode storage never prevents startup or switching', () => {
  for (const storage of [{ getItem() { throw Error('denied'); }, setItem() { throw Error('denied'); } }, { getItem: () => 'other', setItem() {} }]) {
    const r = rig(storage); try { assert.equal(r.app.mode, 'contour'); r.app.request('flat'); r.app.update(0); assert.equal(r.app.mode, 'flat'); } finally { r.app.dispose(); }
  }
});
