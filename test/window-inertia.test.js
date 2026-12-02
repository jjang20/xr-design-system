// Window inertia (R3, Linear JIH-625 window movement). Pure calculation: no
// XR, DOM or three.js. Every number here is a TEST VECTOR picked to make the
// arithmetic checkable, not a shipping parameter: the flick threshold, rate,
// rest speed and reduced-motion policy are still open (research
// coordination/docs/validation/december-afk-research-2026-11-29/inertia.md).
// Expected values come from the closed form, written out independently of the
// module, and the fixed traces below hold literal numbers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WindowInertia, boxContact, END, REFUSE} from '../src/core/WindowInertia.js';

// Test vector from the research: s0 = 0.6 m/s, k = 4 1/s, rest 0.02 m/s
// stops after 0.145 m at 0.850299 s.
const TEST = {rate: 4, restSpeed: 0.02};
const S0 = 0.6, T_STOP = Math.log(S0 / TEST.restSpeed) / TEST.rate, D_STOP = (S0 - TEST.restSpeed) / TEST.rate;
const travelAt = (t, s0 = S0, k = TEST.rate) => s0 * (1 - Math.exp(-k * Math.min(t, Math.log(s0 / TEST.restSpeed) / k))) / k;

const v = (x = 0, y = 0, z = 0) => ({x, y, z});
const len = a => Math.hypot(a.x, a.y, a.z);
const near = (actual, expected, tol, label = '') => assert.ok(Math.abs(actual - expected) <= tol, `${label} ${actual} != ${expected} (tol ${tol})`);
const nearV = (a, b, tol, label = '') => assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= tol, `${label} ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const yaw = deg => ({x: 0, y: Math.sin(deg * Math.PI / 360), z: 0, w: Math.cos(deg * Math.PI / 360)});
const roll = deg => ({x: 0, y: 0, z: Math.sin(deg * Math.PI / 360), w: Math.cos(deg * Math.PI / 360)});
const CALC = 1e-4; // the research's calculation error budget example: 0.1 mm
const EXACT = 1e-9;

// Hold, then push with an explicit intent, as I1 will after its own release check.
function pushed(opts = {}, {velocity = v(S0), position = v(), time = 0, reduced = false, contact} = {}) {
  const inertia = new WindowInertia({...TEST, ...opts});
  inertia.grab({gesture: 'g1', time});
  const accepted = inertia.push({gesture: 'g1', time, position, velocity, intent: 'push', reduced, contact});
  return {inertia, accepted};
}
// Step at the given frame times until the slide ends.
function run(inertia, times, extra = {}) {
  const frames = [];
  for (const time of times) { const f = inertia.step({time, ...extra}); frames.push({time, ...f}); if (f.ended) break; }
  return frames;
}
const hz = (rate, seconds = 2) => Array.from({length: Math.ceil(seconds * rate)}, (_, i) => (i + 1) / rate);

// --- model A: exponential decay on the real clock ---------------------------

test('research vector: every fixed frame rate stops 0.145 m away at 0.850299 s, on the first frame at or after the stop', () => {
  for (const rate of [30, 60, 72, 90, 120]) {
    const {inertia} = pushed();
    const frames = run(inertia, hz(rate));
    const last = frames.at(-1);
    assert.equal(last.ended?.reason, END.REST, `${rate} Hz`);
    near(last.ended.travel, 0.145, CALC, `${rate} Hz travel`);
    near(last.ended.travel, D_STOP, EXACT, `${rate} Hz exact travel`);
    near(last.ended.time, 0.850299, 1e-6, `${rate} Hz stop time`);
    // Shown on the first frame at or after the analytic stop, so at most one frame late.
    assert.ok(last.time >= T_STOP && last.time - T_STOP < 1 / rate + EXACT, `${rate} Hz last frame ${last.time}`);
    assert.ok(frames.at(-2).time < T_STOP);
    nearV(last.velocity, v(), 0, `${rate} Hz velocity`);
  }
});

test('position on every frame is the closed form at that frame time, whatever the frame rate', () => {
  for (const rate of [30, 60, 72, 90, 120]) {
    const {inertia} = pushed();
    for (const f of run(inertia, hz(rate))) near(f.position.x, travelAt(f.time), EXACT, `${rate} Hz t=${f.time}`);
  }
});

test('variable intervals, dropped frames and a 0.4 s gap land on the same positions at the same real times', () => {
  const times = [0.011, 0.025, 0.03, 0.061, 0.07, 0.47, 0.48, 0.51, 0.6, 0.62, 0.9, 1.3];
  const {inertia} = pushed();
  const frames = run(inertia, times);
  for (const f of frames) near(f.position.x, travelAt(f.time), EXACT, `t=${f.time}`);
  assert.equal(frames.at(-1).ended?.reason, END.REST);
  assert.equal(frames.at(-1).time, 0.9);
  near(frames.at(-1).ended.time, T_STOP, EXACT);
});

test('a single very large frame gap still stops at the analytic rest point and time, not later', () => {
  const {inertia} = pushed();
  const f = inertia.step({time: 5});
  assert.equal(f.ended.reason, END.REST);
  near(f.position.x, D_STOP, EXACT);
  near(f.ended.time, T_STOP, EXACT);
});

test('after the stop the window stays: no further travel and zero velocity', () => {
  const {inertia} = pushed();
  const stop = run(inertia, hz(60)).at(-1);
  for (const time of [stop.time + 1 / 60, stop.time + 2, stop.time + 60]) {
    const f = inertia.step({time});
    assert.equal(f.moving, false);
    assert.equal(f.ended, null);
    nearV(f.position, stop.position, 0);
    nearV(f.velocity, v(), 0);
  }
});

test('a frame time that runs backwards or repeats moves nothing and is not counted twice', () => {
  const {inertia} = pushed();
  const a = inertia.step({time: 0.1});
  const back = inertia.step({time: 0.05});
  assert.equal(back.ignored, 'non-monotonic');
  nearV(back.position, a.position, 0);
  const same = inertia.step({time: 0.1});
  assert.equal(same.ignored, 'non-monotonic');
  nearV(same.position, a.position, 0);
  near(inertia.step({time: 0.2}).position.x, travelAt(0.2), EXACT);
});

test('a world velocity keeps its direction, depth included, and travels (s0 - rest) / k', () => {
  const vel = v(0.3, -0.1, -0.4), s0 = len(vel), start = v(1, 1.4, -2);
  const {inertia} = pushed({}, {velocity: vel, position: start});
  const end = run(inertia, hz(72, 3)).at(-1);
  const d = v(end.position.x - start.x, end.position.y - start.y, end.position.z - start.z);
  near(len(d), (s0 - TEST.restSpeed) / TEST.rate, EXACT);
  nearV(v(d.x / len(d), d.y / len(d), d.z / len(d)), v(vel.x / s0, vel.y / s0, vel.z / s0), EXACT, 'direction');
});

test('a push at or below the rest speed does not move', () => {
  const {inertia, accepted} = pushed({}, {velocity: v(0.02)});
  assert.equal(accepted.accepted, true);
  const f = inertia.step({time: 1 / 60});
  assert.equal(f.ended.reason, END.REST);
  assert.equal(f.ended.travel, 0);
  nearV(f.position, v(), 0);
});

test('an engineering speed ceiling, when set, clamps the magnitude and keeps the direction', () => {
  const {inertia} = pushed({maxSpeed: 2}, {velocity: v(3, 4, 0)});
  const end = run(inertia, hz(60, 3)).at(-1);
  near(end.ended.travel, (2 - TEST.restSpeed) / TEST.rate, EXACT);
  near(end.position.x / end.position.y, 0.75, EXACT);
});

test('parameters have no built-in shipping values: rate and rest speed must be given', () => {
  assert.throws(() => new WindowInertia(), /rate/);
  assert.throws(() => new WindowInertia({rate: 4}), /restSpeed/);
  assert.throws(() => new WindowInertia({rate: 0, restSpeed: 0.02}), /rate/);
  assert.throws(() => new WindowInertia({rate: 4, restSpeed: -1}), /restSpeed/);
});

// --- only an explicit, current push starts a slide ---------------------------

test('a normal release never starts a slide, the next frame or long after (Q184)', () => {
  const inertia = new WindowInertia(TEST), at = v(0.4, 1.2, -1);
  inertia.grab({gesture: 'g1', time: 0});
  inertia.release({gesture: 'g1', time: 0.5, position: at});
  for (const time of [0.5 + 1 / 72, 2.5]) {
    const f = inertia.step({time});
    assert.equal(f.moving, false);
    nearV(f.position, at, 0);
  }
});

test('a release velocity without the explicit push intent is refused', () => {
  for (const intent of [undefined, 'release', true, 'flick?']) {
    const inertia = new WindowInertia(TEST);
    inertia.grab({gesture: 'g1', time: 0});
    const r = inertia.push({gesture: 'g1', time: 0.2, position: v(), velocity: v(2), intent});
    assert.deepEqual(r, {accepted: false, refused: REFUSE.NO_INTENT}, String(intent));
    assert.equal(inertia.step({time: 0.3}).moving, false);
  }
});

test('a push from a gesture that is not holding the window is refused', () => {
  const inertia = new WindowInertia(TEST);
  assert.equal(inertia.push({gesture: 'g1', time: 0, position: v(), velocity: v(2), intent: 'push'}).refused, REFUSE.NOT_HELD);
  inertia.grab({gesture: 'g1', time: 0});
  assert.equal(inertia.push({gesture: 'other', time: 0.1, position: v(), velocity: v(2), intent: 'push'}).refused, REFUSE.NOT_HELD);
  assert.equal(inertia.step({time: 0.2}).moving, false);
});

test('non-finite position or velocity is refused, not turned into motion', () => {
  for (const [position, velocity] of [[v(), v(NaN)], [v(Infinity), v(1)], [v(), {x: 1, y: 0}]]) {
    const inertia = new WindowInertia(TEST);
    inertia.grab({gesture: 'g1', time: 0});
    assert.equal(inertia.push({gesture: 'g1', time: 0, position, velocity, intent: 'push'}).refused, REFUSE.INVALID);
    assert.equal(inertia.step({time: 0.1}).moving, false);
  }
});

// --- ownership and event validity (PB R3 counterexamples) -------------------

test('PB-1a: the holding gesture grabbing again is idempotent; its push still works', () => {
  const inertia = new WindowInertia(TEST);
  inertia.grab({gesture: 'a', time: 1});
  const again = inertia.grab({gesture: 'a', time: 1.01});
  assert.equal(again.ended, null);
  assert.equal(again.refused, undefined);
  assert.equal(inertia.state, 'held');
  assert.deepEqual(inertia.push({...P('a'), time: 1.02}), {accepted: true});
});

test('PB-1b: another gesture cannot take a held window; the holder keeps it', () => {
  const inertia = new WindowInertia(TEST);
  inertia.grab({gesture: 'a', time: 1});
  assert.equal(inertia.grab({gesture: 'b', time: 1.01}).refused, 'busy');
  assert.equal(inertia.push({...P('b'), time: 1.02}).refused, REFUSE.NOT_HELD);
  assert.deepEqual(inertia.push({...P('a'), time: 1.03}), {accepted: true});
});

test('PB-2a: a push older than its grab is refused, keeps the hold, and does not jump', () => {
  const inertia = new WindowInertia({rate: 2, restSpeed: 0.03});
  inertia.grab({gesture: 'a', time: 20});
  assert.equal(inertia.push({gesture: 'a', time: 19, position: v(), velocity: v(2), intent: 'push'}).refused, REFUSE.STALE);
  assert.equal(inertia.state, 'held');
  const f = inertia.step({time: 20});
  assert.equal(f.moving, false);
  assert.equal(f.position, null, 'no jump to 0.86466471676');
  assert.deepEqual(inertia.push({gesture: 'a', time: 20.5, position: v(), velocity: v(2), intent: 'push'}), {accepted: true});
  near(inertia.step({time: 21}).position.x, 1 - Math.exp(-1), EXACT);
});

test('PB-2b: a grab with a broken time leaves the slide, its position and velocity alone', () => {
  const inertia = new WindowInertia(TEST);
  inertia.grab({gesture: 'a', time: 1});
  inertia.push({...P('a'), time: 1});
  const shown = inertia.step({time: 1.1});
  const r = inertia.grab({gesture: 'b', time: NaN});
  assert.equal(r.refused, REFUSE.INVALID);
  assert.equal(r.ended, null);
  assert.equal(inertia.state, 'sliding');
  const next = inertia.step({time: 1.2});
  assert.equal(next.moving, true);
  near(next.position.x, travelAt(0.2), EXACT);
  assert.ok(len(next.velocity) < len(shown.velocity) && len(next.velocity) > 0);
  const regrab = inertia.grab({gesture: 'b', time: 1.25});
  assert.equal(regrab.ended.reason, END.REGRAB);
  assert.equal(regrab.ended.time, 1.25);
});

test('PB-2c: a release or push with a broken time or vector keeps the hold for a later valid one', () => {
  const inertia = new WindowInertia(TEST);
  inertia.grab({gesture: 'a', time: 0});
  assert.equal(inertia.release({gesture: 'a', time: NaN}).refused, REFUSE.INVALID);
  assert.equal(inertia.push({...P('a'), time: NaN}).refused, REFUSE.INVALID);
  assert.equal(inertia.push({...P('a'), time: 0.1, velocity: v(NaN)}).refused, REFUSE.INVALID);
  assert.equal(inertia.state, 'held');
  assert.deepEqual(inertia.push({...P('a'), time: 0.2}), {accepted: true});
});

test('PB-2d: events older than the latest ownership change are stale; the same timestamp is fine', () => {
  const inertia = new WindowInertia(TEST);
  inertia.cancel({reason: 'reset', time: 5});
  assert.equal(inertia.grab({gesture: 'c', time: 4.9}).refused, REFUSE.STALE);
  assert.equal(inertia.grab({gesture: 'c', time: 5}).refused, undefined);
  assert.equal(inertia.release({gesture: 'c', time: 4.95}).refused, REFUSE.STALE);
  assert.equal(inertia.state, 'held');
});

test('PB-2e: loss and cancel with a broken time still stop at once, and the record time stays finite', () => {
  for (const kind of ['lose', 'cancel']) {
    const {inertia} = pushed();
    const shown = inertia.step({time: 0.1}).position;
    const r = inertia[kind]({time: NaN});
    assert.ok(r.ended, kind);
    nearV(r.ended.position, shown, 0, kind);
    assert.ok(Number.isFinite(r.ended.time), `${kind} record time ${r.ended.time}`);
    assert.equal(inertia.step({time: 0.2}).moving, false, kind);
  }
});

// --- interruptions: regrab, loss, cancel, reduced motion ----------------------

test('a regrab stops at the displayed position before the next physics step, with no leaked velocity', () => {
  const {inertia} = pushed();
  const shown = inertia.step({time: 0.1}).position;
  const r = inertia.grab({gesture: 'g2', time: 0.15});
  assert.equal(r.ended.reason, END.REGRAB);
  nearV(r.ended.position, shown, 0, 'stops where it was drawn, not at the analytic 0.15 s point');
  assert.equal(inertia.step({time: 0.2}).moving, false);
  // The new hold's own push starts from its own position and velocity only.
  inertia.push({gesture: 'g2', time: 0.5, position: v(0.2), velocity: v(0, 0.6, 0), intent: 'push'});
  const f = inertia.step({time: 0.6});
  near(f.position.x, 0.2, EXACT, 'no x leak from the first slide');
  near(f.position.y, travelAt(0.1), EXACT);
});

test('loss mid-slide stops at the displayed position and clears the slide (Q157)', () => {
  const {inertia} = pushed();
  const shown = inertia.step({time: 0.2}).position;
  const r = inertia.lose({gesture: 'g1', time: 0.21});
  assert.equal(r.ended.reason, END.LOSS);
  nearV(r.ended.position, shown, 0);
  assert.equal(inertia.step({time: 0.3}).moving, false);
});

test('loss with no gesture (session pose or phone connection gone) stops any slide', () => {
  const {inertia} = pushed();
  inertia.step({time: 0.1});
  assert.equal(inertia.lose({time: 0.12}).ended.reason, END.LOSS);
});

test('loss of an unrelated hand does not stop the slide', () => {
  const {inertia} = pushed();
  inertia.step({time: 0.1});
  assert.equal(inertia.lose({gesture: 'other-hand', time: 0.12}).ended, null);
  assert.equal(inertia.step({time: 0.2}).moving, true);
});

test('loss after a valid push is a comparison policy: stop (default) or let the slide continue', () => {
  const stops = pushed().inertia;
  stops.step({time: 0.1});
  assert.equal(stops.lose({gesture: 'g1', time: 0.3}).ended.reason, END.LOSS);
  const continues = pushed({lossAfterPush: 'continue'}).inertia;
  continues.step({time: 0.1});
  assert.equal(continues.lose({gesture: 'g1', time: 0.3}).ended, null);
  near(continues.step({time: 0.4}).position.x, travelAt(0.4), EXACT);
  // Arriving in the same frame as the push still counts as loss under either policy.
  const same = pushed({lossAfterPush: 'continue'}).inertia;
  assert.equal(same.lose({gesture: 'g1', time: 0}).ended.reason, END.LOSS);
});

test('cancel, hide, mode change, menu and reset stop at the displayed position and keep their reason', () => {
  for (const reason of ['cancel', 'hidden', 'mode', 'menu', 'reset']) {
    const {inertia} = pushed();
    const shown = inertia.step({time: 0.1}).position;
    const r = inertia.cancel({reason, time: 0.11});
    assert.equal(r.ended.reason, END.CANCEL);
    assert.equal(r.ended.detail, reason);
    nearV(r.ended.position, shown, 0);
    assert.equal(inertia.step({time: 0.2}).moving, false);
  }
});

test('reduced motion at release: the first comparison candidate adds no slide', () => {
  const {inertia} = pushed({}, {reduced: true});
  const f = inertia.step({time: 1 / 60, reduced: true});
  assert.equal(f.ended.reason, END.REDUCED);
  assert.equal(f.ended.travel, 0);
  nearV(f.position, v(), 0);
});

test('reduced motion turned on mid-slide stops where the window is drawn, without advancing that frame', () => {
  const {inertia} = pushed();
  const shown = inertia.step({time: 0.1}).position;
  const f = inertia.step({time: 0.2, reduced: true});
  assert.equal(f.ended.reason, END.REDUCED);
  nearV(f.position, shown, 0);
});

test('PB-3: reduced turned off and on again during a reduced-rate slide stops where it was drawn', () => {
  const {inertia} = pushed({reducedRate: 6}, {reduced: true});
  assert.equal(inertia.step({time: 0.03, reduced: true}).moving, true);
  const shown = inertia.step({time: 0.04, reduced: false});
  assert.equal(shown.moving, true);
  const f = inertia.step({time: 0.05, reduced: true});
  assert.equal(f.moving, false);
  assert.equal(f.ended?.reason, END.REDUCED);
  nearV(f.position, shown.position, 0);
});

test('reduced motion with a configured shorter decay (comparison candidate) slides less', () => {
  const {inertia} = pushed({reducedRate: 12}, {reduced: true});
  const end = run(inertia, hz(60), {reduced: true}).at(-1);
  assert.equal(end.ended.reason, END.REST);
  near(end.ended.travel, (S0 - TEST.restSpeed) / 12, EXACT);
});

// --- first contact along the swept path -------------------------------------

const box = (halfExtents, quaternion) => ({halfExtents, quaternion});
const plane = (id, point, normal) => ({id, kind: 'plane', point, normal});
const solid = (id, center, halfExtents, quaternion) => ({id, kind: 'box', center, halfExtents, quaternion});
// Does an axis-aligned moving box at `c` overlap an axis-aligned obstacle box?
// Independent of the module's sweep: used to show an endpoint-only check misses.
const aabbOverlap = (c, h, o) => Math.abs(c.x - o.center.x) < h.x + o.halfExtents.x && Math.abs(c.y - o.center.y) < h.y + o.halfExtents.y && Math.abs(c.z - o.center.z) < h.z + o.halfExtents.z;

test('a 1 mm wall crossed within one huge step is caught; the end sample alone would miss it', () => {
  const wall = solid('wall', v(1), v(0.0005, 2, 2)), h = v(0.1, 0.1, 0.01);
  const contact = boxContact(box(h), [wall]);
  const {inertia} = pushed({}, {velocity: v(20), contact});
  const f = inertia.step({time: 5});
  assert.equal(f.ended.reason, END.CONTACT);
  assert.deepEqual(f.ended.hits, ['wall']);
  near(f.position.x, 1 - 0.0005 - 0.1, EXACT);
  // The unswept end point would be past the wall and clear of it.
  assert.equal(aabbOverlap(v((20 - TEST.restSpeed) / TEST.rate), h, wall), false);
});

test('at a very high speed every 30 Hz frame stays clear of a thin wall, and the stop touches it', () => {
  const wall = solid('wall', v(5), v(0.0005, 2, 2)), h = v(0.1, 0.1, 0.01);
  const {inertia} = pushed({}, {velocity: v(60), contact: boxContact(box(h), [wall])});
  const frames = run(inertia, hz(30));
  for (const f of frames) assert.ok(f.position.x + h.x <= wall.center.x - wall.halfExtents.x + EXACT, `t=${f.time} x=${f.position.x}`);
  assert.equal(frames.at(-1).ended.reason, END.CONTACT);
  assert.ok(frames.length > 2, 'several frames before the wall');
  near(frames.at(-1).position.x, 5 - 0.0005 - 0.1, EXACT);
});

test('a window yawed 30 degrees reaches a wall with its corner first', () => {
  const h = v(0.2, 0.15, 0.01), q = yaw(30);
  const reach = 0.2 * Math.cos(Math.PI / 6) + 0.01 * Math.sin(Math.PI / 6);
  const {inertia} = pushed({}, {velocity: v(4), contact: boxContact(box(h, q), [plane('east', v(1), v(-1))])});
  const end = run(inertia, hz(90)).at(-1);
  assert.equal(end.ended.reason, END.CONTACT);
  near(end.position.x, 1 - reach, EXACT);
});

test('a thin neighbour window tilted 45 degrees stops the slide on its face', () => {
  const s = Math.SQRT1_2, neighbour = solid('neighbour', v(1), v(1, 1, 0.0005), yaw(45));
  const {inertia} = pushed({}, {velocity: v(4), contact: boxContact(box(v(0.1, 0.1, 0.01)), [neighbour])});
  const end = run(inertia, hz(72)).at(-1);
  assert.equal(end.ended.reason, END.CONTACT);
  near(end.position.x, 1 - 0.0005 / s - 0.11, EXACT);
});

test('edge against edge (cross-product axis) is found where the edges meet, not earlier', () => {
  const r = 0.1 * Math.SQRT2;
  const other = solid('other', v(1), v(0.1, 0.1, 0.1), yaw(45));
  const {inertia} = pushed({}, {velocity: v(4), contact: boxContact(box(v(0.1, 0.1, 0.1), roll(45)), [other])});
  const end = run(inertia, hz(60)).at(-1);
  assert.equal(end.ended.reason, END.CONTACT);
  near(end.position.x, 1 - 2 * r, EXACT);
});

test('a corner reaching two walls at once reports both', () => {
  const walls = [plane('east', v(1), v(-1)), plane('ceiling', v(0, 1), v(0, -1))];
  const {inertia} = pushed({}, {velocity: v(8 * Math.SQRT1_2, 8 * Math.SQRT1_2), contact: boxContact(box(v(0.1, 0.1, 0.01)), walls)});
  const end = run(inertia, hz(60)).at(-1);
  assert.equal(end.ended.reason, END.CONTACT);
  assert.deepEqual([...end.ended.hits].sort(), ['ceiling', 'east']);
  nearV(end.position, v(0.9, 0.9), EXACT);
});

test('an oblique push into a wall stops at contact: no sliding along the wall, unlike manual Q191 moves', () => {
  const {inertia} = pushed({}, {velocity: v(6, 6), contact: boxContact(box(v(0.1, 0.1, 0.01)), [plane('east', v(1), v(-1))])});
  const end = run(inertia, hz(60)).at(-1);
  assert.equal(end.ended.reason, END.CONTACT);
  nearV(end.position, v(0.9, 0.9), EXACT);
  nearV(end.velocity, v(), 0);
  nearV(inertia.step({time: end.time + 0.5}).position, v(0.9, 0.9), 0, 'the tangential part is dropped');
});

test('windows at different depths may overlap in view; the slide passes behind and the neighbour stays (Q192)', () => {
  const neighbour = solid('behind', v(0.5, 0, -0.3), v(0.2, 0.2, 0.01)), before = JSON.stringify(neighbour);
  const {inertia} = pushed({}, {velocity: v(4), contact: boxContact(box(v(0.1, 0.1, 0.01)), [neighbour])});
  const end = run(inertia, hz(60)).at(-1);
  assert.equal(end.ended.reason, END.REST);
  near(end.position.x, (4 - TEST.restSpeed) / TEST.rate, EXACT);
  assert.equal(JSON.stringify(neighbour), before);
});

test('a neighbour hit head on is never moved (Q193)', () => {
  const neighbour = solid('front', v(0.6), v(0.2, 0.2, 0.01)), before = JSON.stringify(neighbour);
  const {inertia} = pushed({}, {velocity: v(4), contact: boxContact(box(v(0.1, 0.1, 0.01)), [neighbour])});
  const end = run(inertia, hz(60)).at(-1);
  assert.equal(end.ended.reason, END.CONTACT);
  near(end.position.x, 0.3, EXACT);
  assert.equal(JSON.stringify(neighbour), before);
});

test('5 m of empty space is crossed without a contact (Q190)', () => {
  const {inertia} = pushed({}, {velocity: v(25), contact: boxContact(box(v(0.1, 0.1, 0.01)), [plane('far', v(8), v(-1))])});
  const end = run(inertia, hz(72, 3)).at(-1);
  assert.equal(end.ended.reason, END.REST);
  assert.ok(end.ended.travel > 5);
});

test('already touching: pushing into the wall does not move, sliding past it is not a contact', () => {
  const contact = boxContact(box(v(0.1, 0.1, 0.01)), [plane('east', v(1), v(-1))]);
  const into = pushed({}, {position: v(0.9), velocity: v(2), contact}).inertia.step({time: 1 / 60});
  assert.equal(into.ended.reason, END.CONTACT);
  assert.equal(into.ended.travel, 0);
  const along = run(pushed({}, {position: v(0.9), velocity: v(0, 2), contact}).inertia, hz(60)).at(-1);
  assert.equal(along.ended.reason, END.REST);
});

test('a touch that is off by float rounding (about 1e-16 m) is not a contact for a slide along it', () => {
  const at = v(0.9000000000000001), h = v(0.1, 0.1, 0.01); // one ulp past 0.9: the face sits a hair past x = 1
  assert.ok(at.x + h.x > 1, 'the rounding this test needs');
  for (const obstacle of [plane('east', v(1), v(-1)), solid('neighbour', v(1.1), v(0.1, 1, 1))]) {
    const along = run(pushed({}, {position: at, velocity: v(0, 2), contact: boxContact(box(h), [obstacle])}).inertia, hz(60)).at(-1);
    assert.equal(along.ended.reason, END.REST, obstacle.id);
  }
});

test('a zero-thickness wall is still caught; the moving window must have thickness', () => {
  const wall = solid('sheet', v(1), v(0, 2, 2));
  const f = pushed({}, {velocity: v(20), contact: boxContact(box(v(0.1, 0.1, 0.01)), [wall])}).inertia.step({time: 5});
  assert.equal(f.ended.reason, END.CONTACT);
  near(f.position.x, 0.9, EXACT);
  assert.throws(() => boxContact(box(v(0.1, 0.1, 0)), [wall]), /thickness/);
});

test('starting inside an obstacle is reported and does not move', () => {
  const contact = boxContact(box(v(0.1, 0.1, 0.01)), [plane('east', v(1), v(-1))]);
  const f = pushed({}, {position: v(0.95), velocity: v(-2), contact}).inertia.step({time: 1 / 60});
  assert.equal(f.ended.reason, END.CONTACT);
  assert.equal(f.ended.overlapping, true);
  assert.equal(f.ended.travel, 0);
});

test('a slide without a contact source says it is unbounded; with one it says bounded', () => {
  assert.equal(pushed().inertia.step({time: 0.1}).bounded, false);
  assert.equal(pushed({}, {contact: boxContact(box(v(0.1, 0.1, 0.1)), [])}).inertia.step({time: 0.1}).bounded, true);
});

test('a contact source given on a frame replaces the one given at push (neighbours that moved)', () => {
  const {inertia} = pushed({}, {velocity: v(4), contact: boxContact(box(v(0.1, 0.1, 0.01)), [])});
  inertia.step({time: 0.05});
  const moved = boxContact(box(v(0.1, 0.1, 0.01)), [plane('new', v(0.5), v(-1))]);
  const end = run(inertia, hz(60).filter(t => t > 0.05), {contact: moved}).at(-1);
  assert.equal(end.ended.reason, END.CONTACT);
  near(end.position.x, 0.4, EXACT);
});

// --- fixed traces: literal numbers, closed form computed outside the module --

function play(trace, opts = {}) {
  const inertia = new WindowInertia({...TEST, ...opts});
  return trace.map(([t, kind, args = {}]) => {
    const r = inertia[kind]({time: t, ...args});
    const x = (r.position ?? r.ended?.position)?.x;
    return [t, kind, r.ended?.reason ?? r.refused ?? (r.moving ? 'moving' : r.accepted ? 'accepted' : 'idle'), x === undefined ? null : +x.toFixed(6)];
  });
}
const P = (gesture, x = 0, vx = 0.6) => ({gesture, position: v(x), velocity: v(vx), intent: 'push'});

test('trace: stale release after a regrab is refused and nothing restarts', () => {
  assert.deepEqual(play([
    [0, 'grab', {gesture: 'g1'}],
    [0, 'push', P('g1')],
    [0.1, 'step'],
    [0.15, 'grab', {gesture: 'g2'}], // regrab: stops at the 0.1 s drawn point, not 0.067678
    [0.15, 'push', P('g1')], // the old gesture's late release
    [0.2, 'step'],
    [0.3, 'release', {gesture: 'g2'}],
    [0.3, 'push', P('g2', 0.049452)], // the same hold cannot push after it ended
    [0.4, 'step'],
  ]), [
    [0, 'grab', 'idle', null],
    [0, 'push', 'accepted', null],
    [0.1, 'step', 'moving', 0.049452],
    [0.15, 'grab', END.REGRAB, 0.049452],
    [0.15, 'push', REFUSE.STALE, null],
    [0.2, 'step', 'idle', 0.049452],
    [0.3, 'release', 'idle', 0.049452],
    [0.3, 'push', REFUSE.STALE, null],
    [0.4, 'step', 'idle', 0.049452],
  ]);
});

test('trace: loss and release in the same frame never make a slide, in either order', () => {
  assert.deepEqual(play([
    [0, 'grab', {gesture: 'g1'}],
    [0.5, 'lose', {gesture: 'g1'}],
    [0.5, 'push', P('g1')],
    [0.6, 'step'],
    [1, 'grab', {gesture: 'g2'}],
    [1, 'push', P('g2')],
    [1, 'lose', {gesture: 'g2'}],
    [1.1, 'step'],
  ]), [
    [0, 'grab', 'idle', null],
    [0.5, 'lose', 'idle', null],
    [0.5, 'push', REFUSE.STALE, null],
    [0.6, 'step', 'idle', null],
    [1, 'grab', 'idle', null],
    [1, 'push', 'accepted', null],
    [1, 'lose', END.LOSS, 0],
    [1.1, 'step', 'idle', 0],
  ]);
});

test('trace: 60 Hz slide into a wall stops at 0.08 m, contact time 0.190535 s, shown on the 0.2 s frame', () => {
  const contact = boxContact(box(v(0.02, 0.02, 0.005)), [plane('wall', v(0.1), v(-1))]);
  const inertia = new WindowInertia(TEST);
  inertia.grab({gesture: 'g1', time: 0});
  inertia.push({...P('g1'), time: 0, contact});
  const frames = run(inertia, hz(60));
  const end = frames.at(-1);
  assert.equal(frames.length, 12);
  near(end.time, 0.2, EXACT);
  assert.equal(end.ended.reason, END.CONTACT);
  assert.equal(+end.ended.time.toFixed(6), 0.190535);
  assert.equal(+end.position.x.toFixed(6), 0.08);
  assert.deepEqual(end.ended.hits, ['wall']);
});
