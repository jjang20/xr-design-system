import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
import { PHONE_ID, TOUCH_GAIN } from '../demo/app/PhonePointer.js';
import { PhoneClient } from '../demo/phone/client.js';
import { GyroAim, quaternionFromOrientation } from '../demo/phone/orientation.js';
import { LEASE_MS, JOIN_ATTEMPTS } from '../demo/phone/protocol.js';
import { createPhoneRelay } from '../scripts/phone-relay.mjs';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const deg = Math.PI / 180;

// ---- Relay over real local sockets ------------------------------------------
async function relayServer(opts) {
  const relay = createPhoneRelay(opts), server = http.createServer();
  server.on('upgrade', (req, socket, head) => { if (!relay.handleUpgrade(req, socket, head)) socket.destroy(); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `127.0.0.1:${server.address().port}`;
  const open = (role, origin = `http://${base}`) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}/phone-relay?role=${role}&v=1`, { headers: { origin } });
    ws.inbox = []; ws.onmessage = e => ws.inbox.push(JSON.parse(e.data));
    ws.onopen = () => resolve(ws); ws.onerror = () => reject(new Error('refused'));
  });
  const next = async (ws, t) => { for (let i = 0; i < 100; i++) { const at = ws.inbox.findIndex(m => !t || m.t === t); if (at >= 0) return ws.inbox.splice(at, 1)[0]; await flush(1); await new Promise(r => setTimeout(r, 5)); } throw new Error(`no ${t}`); };
  return { relay, server, open, next, close: () => { relay.close(); server.closeAllConnections?.(); server.close(); } };
}

test('relay: one-time short codes, attempt limits, expiry, origin, isolated rooms and a new epoch per phone', async () => {
  let clock = 0;
  const r = await relayServer({ now: () => clock });
  try {
    await assert.rejects(r.open('quest', 'http://evil.example'), 'cross-origin upgrade refused');
    const questA = await r.open('quest'), questB = await r.open('quest');
    const roomA = await r.next(questA, 'room'), roomB = await r.next(questB, 'room');
    assert.match(roomA.code, /^\d{4}$/); assert.notEqual(roomA.code, roomB.code);
    const phone1 = await r.open('phone');
    const wrong = String((Number(roomA.code) + 1) % 10000).padStart(4, '0') === roomB.code ? '0000' : String((Number(roomA.code) + 1) % 10000).padStart(4, '0');
    phone1.send(JSON.stringify({ t: 'join', v: 1, code: wrong }));
    assert.equal((await r.next(phone1, 'error')).error, 'UnknownCode');
    phone1.send(JSON.stringify({ t: 'join', v: 1, code: roomA.code }));
    assert.deepEqual(await r.next(phone1, 'paired'), { t: 'paired', epoch: 1 });
    assert.deepEqual(await r.next(questA, 'paired'), { t: 'paired', epoch: 1 });
    // Phone packets reach only their room, only with the current epoch.
    const packet = (epoch, seq) => JSON.stringify({ t: 'hb', epoch, seq, ch: 'n1' });
    phone1.send(packet(1, 1)); phone1.send(packet(0, 2));
    assert.deepEqual(await r.next(questA, 'hb'), { t: 'hb', epoch: 1, seq: 1, ch: 'n1' });
    await flush(); assert.equal(questA.inbox.filter(m => m.t === 'hb').length, 0, 'wrong epoch filtered');
    assert.equal(questB.inbox.filter(m => m.t === 'hb').length, 0, 'other room isolated');
    // The used code cannot be joined again.
    const phone2 = await r.open('phone');
    phone2.send(JSON.stringify({ t: 'join', v: 1, code: roomA.code }));
    assert.equal((await r.next(phone2, 'error')).error, 'UnknownCode');
    // A new code replaces the phone with a new epoch; the old socket ends.
    questA.send(JSON.stringify({ t: 'newcode' }));
    const again = await r.next(questA, 'room');
    phone2.send(JSON.stringify({ t: 'join', v: 1, code: again.code }));
    assert.equal((await r.next(phone2, 'paired')).epoch, 2);
    assert.equal((await r.next(phone1, 'ended')).reason, 'replaced');
    phone1.send(packet(1, 5)); await flush();
    assert.equal(questA.inbox.filter(m => m.t === 'hb').length, 0, 'replaced phone is silent');
    // Expiry and per-socket attempt limit.
    clock += 121000;
    const phone3 = await r.open('phone');
    phone3.send(JSON.stringify({ t: 'join', v: 1, code: roomB.code }));
    assert.equal((await r.next(phone3, 'error')).error, 'ExpiredCode');
    for (let i = 1; i < JOIN_ATTEMPTS; i++) { phone3.send(JSON.stringify({ t: 'join', v: 1, code: '9999' })); await r.next(phone3, 'error'); }
    phone3.send(JSON.stringify({ t: 'join', v: 1, code: '9999' }));
    assert.equal((await r.next(phone3, 'error')).error, 'TooManyAttempts');
    for (const ws of [questA, questB, phone1, phone2, phone3]) ws.close();
  } finally { r.close(); }
});

test('gyro aim: right/up signs, 359 to 0 degrees, landscape screen and upright grip', () => {
  const g = new GyroAim(), at = (a, b, c, s = 0) => g.sample(quaternionFromOrientation(a, b, c), s).map(x => x / deg);
  const close = (got, want) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6, `${got} vs ${want}`));
  at(10, 0, 0); close(at(340, 0, 0), [30, 0]);                 // alpha decreases when turning right
  g.reset(); at(359, 0, 0); close(at(1, 0, 0), [-2, 0]);       // no 358-degree jump
  g.reset(); at(0, 10, 0); close(at(0, 30, 0), [0, 20]);       // top edge up
  g.reset(); at(0, 0, 0, 90); close(at(340, 0, 0, 90), [20, 0]); close(at(0, 0, -20, 90), [0, 20]);
  g.reset(); at(0, 90, 0); close(at(340, 90, 0), [20, 0]);     // upright: the back points
  assert.equal(quaternionFromOrientation(null, 0, 0), null, 'null sensor values are not a sample');
});

// ---- App integration: real PhoneClient packets -> PhonePointer -> app -------
function rig({ mode } = {}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const data = new Map(mode ? [['contour.room-planner.mode.v1', mode]] : []);
  const brightness = [], app = new AppSession({ T, scene, camera, input, setBrightness: v => brightness.push(v), storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } });
  app.setImmersive(true, camera);
  let clock = 1000, nonce = 0, epoch = 0;
  const pointer = app.phone; pointer.now = () => clock; pointer.nonce = () => `n${++nonce}`;
  const delayed = [];
  const r = { app, scene, camera, input, pointer, brightness, live: true, hold: false, delayed };
  const phone = r.phone = new PhoneClient({ now: () => clock, send: m => {
    if (m.t === 'join') return;
    const text = JSON.stringify(m);
    if (r.hold) delayed.push(text); else pointer.message(text); // relay forwards same-epoch packets
  } });
  pointer.createSocket = () => ({ readyState: 1, close() {}, send: text => { const m = JSON.parse(text); if (m.t === 'ch') phone.message({ ...m, epoch }); } });
  pointer.pair('ws://test');
  pointer.message(JSON.stringify({ t: 'room', code: '1234', expiresIn: 120000, epoch: 0 }));
  r.pairPhone = () => { epoch++; const m = { t: 'paired', epoch }; pointer.message(JSON.stringify(m)); phone.message(m); r.tick(2); };
  r.tick = (n = 1, dt = 16) => {
    for (let i = 0; i < n; i++) {
      clock += dt; scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
      app.prepareHead(camera); input.update(); app.stepPhone(camera, r.live, clock); app.update(dt / 1000, camera);
    }
  };
  r.advance = ms => { clock += ms; };
  phone.setPad(300, 500);
  // Touch offset (pad px) that aims the phone ray at a world point.
  r.aimTouch = (object, point = new THREE.Vector3(0, 0, object.frontZ ?? object.t ?? 0)) => {
    scene.updateMatrixWorld(true);
    const d = object.localToWorld(point.clone()).sub(camera.getWorldPosition(new THREE.Vector3())).normalize();
    const right = -Math.atan2(-d.x, -d.z) - (phone.gyroAim?.[0] ?? 0) + 0, up = Math.asin(d.y) - (phone.gyroAim?.[1] ?? 0);
    const want = [right / TOUCH_GAIN, up / TOUCH_GAIN];
    return [(want[0] - phone.touch[0]) * 300, -(want[1] - phone.touch[1]) * 300];
  };
  // Real gestures: a drag (moves, never a tap) and a short still tap.
  r.dragTo = object => {
    const [dx, dy] = r.aimTouch(object), steps = 6;
    phone.pointerDown(1, 150, 250); r.tick();
    phone.pointerMove(1, 190, 250); r.tick(); // always beyond the tap slop: a drag, never a tap
    for (let i = 1; i <= steps; i++) { phone.pointerMove(1, 190 + (dx - 40) * i / steps, 250 + dy * i / steps); r.tick(); }
    phone.pointerUp(1, 150 + dx, 250 + dy); r.tick();
  };
  r.tap = (frames = 1) => { phone.pointerDown(2, 100, 100); phone.pointerUp(2, 101, 100); r.tick(typeof frames === 'number' ? frames : frames.frames ?? 1); };
  return r;
}
const notices = view => { const list = []; view.addEventListener('notice', e => list.push(e.text)); return list; };

for (const mode of ['contour', 'flat']) test(`${mode}: touch-only relative aim + tap opens one Catalog row; moving alone does nothing`, () => {
  const r = rig({ mode });
  try {
    r.pairPhone();
    const v = r.app.view, rows = v.catalog.levels.at(-1).rows, said = notices(v);
    r.dragTo(rows[1]);
    assert.equal(v.catalog.levels.at(-1).item.label, 'Catalog', 'a drag that ends on a row is not a tap');
    assert.equal(r.pointer.hit(r.pointer.rayFor(r.camera, r.pointer.aim))?.item, rows[1], 'cursor rests on the row');
    r.tap(); r.tick(40);
    assert.equal(v.catalog.levels.at(-1).item.label, 'Chairs');
    assert.deepEqual(said.filter(t => t.startsWith('Opened')), ['Opened Chairs'], 'one tap, one transition');
    assert.equal(r.pointer.counts.taps, 1);
    // Same-frame down/up and a second fresh tap on a leaf.
    const leaf = v.catalog.levels.at(-1).rows[0]; r.tick(40);
    r.dragTo(leaf); r.tap(); r.tick(10);
    assert.equal(v.notice, 'Lounge chair selected');
    assert.equal(r.pointer.counts.taps, 2);
  } finally { r.app.dispose(); }
});

test('synthetic gyro aims right/up from a recenter; refused rotation falls back to touch; recenter returns to straight ahead', () => {
  const r = rig();
  try {
    r.pairPhone();
    const v = r.app.view, toolbar = v.toolbar.buttons[0];
    // Rotation refused: client stays touch-only and still completes the task.
    assert.equal(r.phone.gyroOn, false);
    r.dragTo(toolbar); r.tap(); r.tick(10); assert.equal(v.notice, 'Place');
    // Rotation on: recenter at the current pose, then turn toward the Lamp.
    r.phone.setGyro(true); r.phone.orientation(0, 10, 0); r.phone.recenter(); r.tick(2);
    const ray = () => r.pointer.rayFor(r.camera, r.pointer.aim).direction;
    assert.ok(ray().angleTo(new THREE.Vector3(0, 0, -1).applyQuaternion(r.camera.quaternion)) < 1e-6, 'recenter = viewer forward');
    r.phone.orientation(350, 15, 0); r.tick();
    const d = ray(); assert.ok(d.x > 0 && d.y > Math.sin(-0.001), 'turned right, tilted up');
    assert.ok(Math.abs(Math.atan2(d.x, -d.z) - 10 * deg) < 1e-6);
    // Screen rotation suspends rotation until a new recenter; touch remains.
    r.phone.suspend(); r.phone.orientation(300, 15, 0); r.tick();
    assert.equal(r.pointer.aim.gyro, null);
    r.phone.recenter(); r.tick(); assert.deepEqual(r.pointer.aim.gyro, [0, 0]);
  } finally { r.app.dispose(); }
});

test('late, stale, duplicate, foreign-epoch and cancelled taps run nothing; the next fresh tap runs once', () => {
  const r = rig();
  try {
    r.pairPhone();
    const v = r.app.view, place = v.toolbar.buttons[0];
    r.dragTo(place);
    // Network stall: packets queue past the lease, then arrive in order.
    r.hold = true; r.tap(); r.advance(LEASE_MS + 300); r.tick(3);
    r.hold = false; for (const text of r.delayed.splice(0)) r.pointer.message(text); r.tick(5);
    assert.equal(v.notice, '', 'old tap after the lease is dropped');
    assert.ok(r.pointer.counts.dropped.stale >= 2);
    // Fresh challenge resumes the link; replayed and foreign packets are void.
    r.tick(30); r.phone.state(false); r.tick();
    const replay = JSON.stringify({ t: 'down', epoch: r.pointer.epoch, seq: 1, ch: 'n1', g: 1, vg: r.pointer.gen, touch: [0, 0], gyro: null });
    r.pointer.message(replay); r.pointer.message(JSON.stringify({ t: 'up', epoch: r.pointer.epoch + 1, seq: 9999, ch: [...r.pointer.issued.keys()].at(-1), g: 1, vg: r.pointer.gen, touch: [0, 0], gyro: null }));
    r.tick(3); assert.equal(v.notice, ''); assert.ok(r.pointer.counts.dropped.order >= 1 && r.pointer.counts.dropped.epoch >= 1);
    // An up without its down, and a cancelled press, select nothing.
    r.phone.packet('up', { g: 77, ...r.phone.aim() }); r.tick(2); assert.equal(v.notice, '');
    r.phone.packet('down', { g: 78, ...r.phone.aim() }); r.tick();
    assert.equal(place.press.pressed, true); assert.equal(place.pressOwner, PHONE_ID);
    r.phone.packet('cancel', { g: 78, ...r.phone.aim() }); r.phone.packet('up', { g: 78, ...r.phone.aim() }); r.tick(10);
    assert.equal(v.notice, '', 'cancel is not a release');
    // A press held while the phone goes silent expires on the Quest clock.
    r.phone.state(false); r.tick();
    r.phone.packet('down', { g: 79, ...r.phone.aim() }); r.tick(); assert.equal(place.press.pressed, true);
    r.hold = true; r.tick(Math.ceil(LEASE_MS / 16) + 3); r.hold = false; r.delayed.length = 0;
    assert.equal(place.press.pressed, false); assert.equal(v.notice, ''); assert.ok(r.pointer.counts.cancels.lease >= 1);
    // Next fresh, neutral-armed tap: exactly once.
    r.tick(30); r.phone.state(false); r.tick(); r.tap(); r.tick(10);
    assert.equal(v.notice, 'Place');
  } finally { r.app.dispose(); }
});

test('phone never takes a controller-held Lamp, and a controller cannot take a phone press; pose loss and mode switch cancel', () => {
  const r = rig();
  try {
    r.pairPhone();
    const src = r.input.xr[0]; src.ray.visible = src.grip.visible = true;
    src.ray.dispatchEvent({ type: 'connected', data: { targetRayMode: 'tracked-pointer', handedness: 'left' } });
    const lamp = r.app.view.slider;
    const aimController = (object, point) => {
      r.scene.updateMatrixWorld(true);
      const world = object.localToWorld(point.clone()), origin = new THREE.Vector3(-.18, 1.35, -.05);
      src.ray.position.copy(origin); src.grip.position.copy(origin);
      src.ray.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), world.sub(origin).normalize()); r.tick();
    };
    aimController(lamp, new THREE.Vector3(0, 0, lamp.frontZ));
    src.ray.dispatchEvent({ type: 'selectstart' }); r.tick();
    assert.equal(lamp.grab?.id, 'xr0');
    const value = lamp.value;
    r.dragTo(lamp); r.tap(); r.tick(5);
    assert.equal(lamp.grab?.id, 'xr0', 'phone tap does not steal'); assert.equal(lamp.value, value);
    assert.ok(r.pointer.counts.cancels.owned >= 1);
    src.ray.dispatchEvent({ type: 'selectend' }); r.tick(5);
    // Phone holds a toolbar press; the controller's fresh select there is not a steal.
    const b = r.app.view.toolbar.buttons[0];
    r.dragTo(b); r.phone.state(false); r.tick();
    r.phone.packet('down', { g: 50, ...r.phone.aim() }); r.tick();
    assert.equal(b.pressOwner, PHONE_ID);
    aimController(b, new THREE.Vector3(0, 0, b.t)); src.ray.dispatchEvent({ type: 'selectstart' }); r.tick(3);
    assert.equal(b.pressOwner, PHONE_ID); assert.equal(r.app.view.notice, '');
    src.ray.dispatchEvent({ type: 'selectend' }); r.tick();
    // XR pose loss while held: cancel, no select, no camera fallback aiming.
    r.live = false; r.tick(3);
    assert.equal(b.press.pressed, false); assert.equal(r.app.view.notice, ''); assert.equal(r.pointer.cursor.visible, false);
    r.live = true; r.phone.packet('up', { g: 50, ...r.phone.aim() }); r.tick(5); assert.equal(r.app.view.notice, '');
    // Mode switch cancels a held phone press; the old view gets nothing.
    r.phone.state(false); r.tick(); r.phone.packet('down', { g: 51, ...r.phone.aim() }); r.tick();
    const old = r.app.view; r.app.request('flat'); r.tick();
    r.phone.packet('up', { g: 51, ...r.phone.aim() }); r.tick(3);
    assert.equal(old.disposed, true); assert.equal(r.app.view.notice, '');
    assert.ok(r.pointer.counts.cancels.replace >= 1);
  } finally { r.app.dispose(); }
});

test('end to end over the real relay socket: PhoneClient and PhonePointer pair by code and select one row', async () => {
  const relay = await relayServer();
  const r = rig();
  try {
    const base = relay.server.address().port, origin = `http://127.0.0.1:${base}`;
    r.pointer.createSocket = url => new WebSocket(url, { headers: { origin } });
    r.pointer.pair(`ws://127.0.0.1:${base}/phone-relay?role=quest&v=1`);
    for (let i = 0; i < 50 && r.pointer.status.state !== 'code'; i++) await new Promise(res => setTimeout(res, 10));
    const code = r.pointer.status.code; assert.match(code, /^\d{4}$/);
    const ws = new WebSocket(`ws://127.0.0.1:${base}/phone-relay?role=phone&v=1`, { headers: { origin } });
    const phone = r.phone = new PhoneClient({ now: () => r.pointer.now(), send: m => ws.readyState === 1 && ws.send(JSON.stringify(m)) });
    phone.setPad(300, 500);
    ws.onmessage = e => phone.message(JSON.parse(e.data));
    await new Promise(res => { ws.onopen = res; });
    phone.join(code);
    const pump = async (n = 1) => { for (let i = 0; i < n; i++) { r.tick(); await new Promise(res => setTimeout(res, 4)); } };
    for (let i = 0; i < 50 && !(r.pointer.paired && phone.nonce); i++) await pump();
    assert.equal(r.pointer.status.state, 'paired'); assert.equal(phone.epoch, 1);
    await pump(3);
    const v = r.app.view, row = v.catalog.levels.at(-1).rows[2];
    const [dx, dy] = r.aimTouch(row);
    phone.pointerDown(1, 150, 250); await pump();
    for (let i = 1; i <= 5; i++) { phone.pointerMove(1, 150 + dx * i / 5, 250 + dy * i / 5); await pump(); }
    phone.pointerUp(1, 150 + dx, 250 + dy); await pump(3);
    phone.pointerDown(2, 80, 80); phone.pointerUp(2, 80, 80); await pump(40);
    assert.equal(v.catalog.levels.at(-1).item.label, 'Tables');
    ws.close();
  } finally { r.app.dispose(); relay.close(); }
});

for (const mode of ['contour', 'flat']) test(`${mode} · PB return: after Reset, pose loss or a phone recenter the first fresh tap commits once; a contact from before a Reset never does`, () => {
  const r = rig({ mode });
  try {
    r.pairPhone();
    const opened = () => r.app.view.catalog.levels.at(-1).item?.label ?? r.app.view.catalog.path?.at(-1)?.label;
    const chairs = () => r.app.view.catalog.levels.at(-1).rows[1];
    // 1) idle → Reset → first fresh tap.
    r.dragTo(chairs()); r.app.request('reset'); r.tick(2);
    r.dragTo(chairs()); r.tap(); r.tick(13);
    assert.equal(opened(), 'Chairs', 'first fresh tap after Reset'); assert.equal(r.pointer.counts.taps, 1);
    // Pose loss for one tick, then back: first fresh tap.
    r.app.request('reset'); r.tick(2); r.dragTo(chairs());
    r.live = false; r.tick(); r.live = true; r.tick();
    r.tap(); r.tick(13); assert.equal(opened(), 'Chairs', 'first fresh tap after pose loss'); assert.equal(r.pointer.counts.taps, 2);
    // Phone recenter, then the first fresh tap (aimed again).
    r.app.request('reset'); r.tick(2); r.phone.recenter(); r.tick(); r.dragTo(chairs());
    r.tap(); r.tick(13); assert.equal(opened(), 'Chairs', 'first fresh tap after recenter'); assert.equal(r.pointer.counts.taps, 3);
    // A finger that was down across a Reset: its release never commits.
    r.app.request('reset'); r.tick(2); r.dragTo(chairs());
    r.phone.pointerDown(5, 60, 60); r.tick(); r.app.request('reset'); r.tick(2); r.phone.pointerUp(5, 60, 60); r.tick(13);
    assert.equal(opened(), 'Catalog', 'contact from before the Reset: 0');
    r.dragTo(chairs()); r.tap(); r.tick(13); assert.equal(opened(), 'Chairs', 'then a fresh tap: 1');
    // 2) A drag and a tap sent before a Reset but delivered just after it: 0.
    r.app.request('reset'); r.tick(2); r.dragTo(chairs());
    r.hold = true;
    r.phone.pointerDown(3, 80, 80); r.phone.pointerMove(3, 100, 80); r.phone.pointerMove(3, 80, 80); r.phone.pointerUp(3, 80, 80);
    r.phone.pointerDown(4, 80, 80); r.phone.pointerUp(4, 80, 80);
    r.app.request('reset'); r.tick(2);
    r.hold = false; for (const text of r.delayed.splice(0)) r.pointer.message(text); r.tick(10);
    assert.equal(opened(), 'Catalog', 'the old view’s tap does not act on the new view');
    assert.ok(r.pointer.counts.dropped.view >= 2);
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) test(`${mode} · PB R1 return: an edge batch re-checks the generation after each edge; a contact begun while the pose was missing never commits`, () => {
  const r = rig({ mode });
  try {
    r.pairPhone();
    const opened = () => (r.app.view.catalog.path ?? r.app.view.catalog.levels.map(l => l.item)).map(n => n.label).join('/');
    // 1) Reset tap and a Chairs tap delivered in one batch: Reset once, nothing on the new view.
    r.dragTo(r.app.bar.buttons[2]); r.hold = true; r.tap(0);
    r.dragTo(r.app.view.catalog.levels[0].rows[1]); r.tap(0);
    const resets = []; r.app.addEventListener('mode', () => resets.push(1));
    r.hold = false; for (const m of r.delayed.splice(0)) r.pointer.message(m); r.tick(3);
    assert.equal(resets.length, 1, 'Reset ran once'); assert.equal(opened(), 'Catalog', 'no selection on the new view');
    r.dragTo(r.app.view.catalog.levels[0].rows[1]); r.tap(); r.tick(13); assert.equal(opened(), 'Catalog/Chairs', 'next fresh tap: 1');
    // Same view, valid Place then Rotate in one batch: both run (control).
    r.app.request('reset'); r.tick(2);
    const said = []; r.app.addEventListener('notice', e => { if (e.text) said.push(e.text); });
    r.dragTo(r.app.view.toolbar.buttons[0]); r.hold = true; r.tap(0); r.dragTo(r.app.view.toolbar.buttons[1]); r.tap(0);
    r.hold = false; for (const m of r.delayed.splice(0)) r.pointer.message(m); r.tick(5);
    assert.deepEqual(said.filter(t => t === 'Place' || t.startsWith('Rotate')), ['Place', 'Rotate (soft)']);
    // 2) A contact begun while the viewer pose is missing: 0; the first contact after restoration: 1.
    r.app.request('reset'); r.tick(2);
    r.dragTo(r.app.view.catalog.levels[0].rows[1]);
    const gen = r.pointer.gen;
    r.live = false; r.tick(3); r.phone.pointerDown(1, 100, 100); r.tick(); r.live = true; r.tick(); r.phone.pointerUp(1, 100, 100); r.tick(3);
    assert.equal(opened(), 'Catalog', 'contact from the pose loss: 0');
    assert.equal(r.pointer.gen, gen + 2, 'one generation for the loss, one for the return; no churn per null frame');
    r.tap(); r.tick(13); assert.equal(opened(), 'Catalog/Chairs', 'first contact after restoration: 1');
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) test(`${mode} · PB R7 return: phone contacts before or during a hidden session commit nothing even with no frame between; the first fresh tap after commits`, () => {
  const r = rig({ mode });
  try {
    r.pairPhone();
    const opened = () => (r.app.view.catalog.path ?? r.app.view.catalog.levels.map(l => l.item)).map(n => n.label).join('/');
    r.dragTo(r.app.view.catalog.levels[0].rows[1]); r.tap(); r.tick(13); assert.equal(opened(), 'Catalog/Chairs');
    const backTarget = () => { const l = r.app.view.catalog.levels.at(-1); return mode === 'contour' ? l.closeButton : l.back; };
    r.dragTo(backTarget()); r.tick(2);
    // During hidden: down/up with no render frame, then visible, then a tick.
    r.app.suspendInput('hidden'); r.phone.pointerDown(2, 100, 100); r.phone.pointerUp(2, 101, 100); r.app.resumeInput('hidden'); r.tick(20);
    assert.equal(opened(), 'Catalog/Chairs', 'tap during hidden: 0');
    // Down before hidden, up right after the return.
    r.phone.pointerDown(2, 100, 100); r.app.suspendInput('hidden'); r.app.resumeInput('hidden'); r.phone.pointerUp(2, 101, 100); r.tick(20);
    assert.equal(opened(), 'Catalog/Chairs', 'contact spanning the interruption: 0');
    r.tap(); r.tick(30); assert.equal(opened(), 'Catalog', 'first fresh tap after: 1');
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) test(`${mode} · PB R7 return: a fresh phone tap sent after a full resume but before the next host frame commits once`, () => {
  const r = rig({ mode });
  try {
    r.pairPhone();
    const opened = () => (r.app.view.catalog.path ?? r.app.view.catalog.levels.map(l => l.item)).map(n => n.label).join('/');
    r.dragTo(r.app.view.catalog.levels[0].rows[1]); r.tap(); r.tick(13); assert.equal(opened(), 'Catalog/Chairs');
    const backTarget = () => { const l = r.app.view.catalog.levels.at(-1); return mode === 'contour' ? l.closeButton : l.back; };
    r.dragTo(backTarget()); r.tick(2);
    r.app.suspendInput('hidden'); r.phone.pointerDown(2, 100, 100); r.phone.pointerUp(2, 101, 100); r.tick(); // old tap, one hidden frame
    r.app.resumeInput('hidden');
    r.phone.pointerDown(3, 100, 100); r.phone.pointerUp(3, 101, 100); // fresh tap before the next frame
    r.tick(20);
    assert.equal(opened(), 'Catalog', 'the fresh post-resume tap commits once (the hidden one did not)');
    assert.equal(r.pointer.counts.taps, 2);
  } finally { r.app.dispose(); }
});
