// Window inertia (R3; window movement JIH-625). After a hold that the caller
// has explicitly marked as a push, the window keeps travelling in a straight
// line in world space, slows on the real clock and stops exactly. It stops
// early at the first contact along its swept path, and at once on a regrab,
// a tracking loss, a cancel, or reduced motion turning on.
//
// Pure calculation: positions in metres, velocities in m/s, times in seconds
// on a monotonic clock (XRFrame or performance.now() / 1000). No XR, DOM or
// three.js here; vectors are any {x, y, z} (THREE.Vector3 works) and come back
// as plain objects. Translation only: the window's rotation, size and the
// camera are never touched.
//
// What this module does NOT decide (research: coordination/docs/validation/
// december-afk-research-2026-11-29/inertia.md):
// - Whether a release is a push. A normal release, a lost hand or a dropped
//   phone never starts a slide; only push({intent: 'push'}) from the gesture
//   that currently holds the window does. The flick threshold, an assist mode
//   and the release-velocity estimate (from the window's own displayed
//   positions, not the raw hand) belong to the caller (I1).
// - The parameters. rate and restSpeed have no defaults on purpose: every
//   number in use is an engineering candidate until the Quest/UX study picks
//   one. The reduced-motion and loss-after-push options are comparison
//   candidates, not decisions.
// - Real walls. boxContact() sweeps boxes and planes it is given; without a
//   known room boundary a slide reports bounded: false.
// - Sliding along a wall. A manual move keeps the tangential part (Q191);
//   this slide stops at contact and drops all velocity.
//
// Connecting it (sketch for the single app writer, per window):
//   const inertia = new WindowInertia({rate, restSpeed});      // candidates
//   on hold start (move or resize, this window):  inertia.grab({gesture, time});
//   on normal release:                            inertia.release({gesture, time, position});
//   on release judged a push by I1:               inertia.push({gesture, time, position, velocity,
//                                                   intent: 'push', reduced, contact});
//   on hand/controller/phone loss or bad pose:    inertia.lose({gesture, time});   // gesture optional
//   on hide, menu, mode change, reset, reference-space change, cancel:
//                                                 inertia.cancel({reason, time});
//   every frame, before rendering:                const f = inertia.step({time, reduced, contact});
//                                                 if (f.moving || f.ended) root.position.copy(parentLocal(f.position));
//   Feed the real frame time, not the clamped app dt.

export const END = Object.freeze({
  REST: 'rest', // slowed to restSpeed
  CONTACT: 'contact', // first contact along the swept path
  REGRAB: 'regrab', // a new hold on this window
  LOSS: 'loss', // tracking or connection lost
  CANCEL: 'cancel', // hide, menu, mode change, reset, cancel (see detail)
  REDUCED: 'reduced', // reduced motion, at release or turned on mid-slide
});

export const REFUSE = Object.freeze({
  NO_INTENT: 'no-intent', // a release without the explicit push intent
  NOT_HELD: 'not-held', // the gesture is not the one holding the window
  STALE: 'stale', // the gesture already ended, or the event is older than the last ownership change
  INVALID: 'invalid', // non-finite time, position or velocity, or no gesture id
  BUSY: 'busy', // another gesture holds the window until it releases, pushes, is lost or cancelled
});

const RECENT = 16; // ended gesture ids remembered for refusing late events

const zero = () => ({x: 0, y: 0, z: 0});
const copy = p => ({x: p.x, y: p.y, z: p.z});
const finite = p => p != null && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
const add = (a, b, s = 1) => ({x: a.x + b.x * s, y: a.y + b.y * s, z: a.z + b.z * s});
const sub = (a, b) => ({x: a.x - b.x, y: a.y - b.y, z: a.z - b.z});
const scale = (a, s) => ({x: a.x * s, y: a.y * s, z: a.z * s});
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const length = a => Math.hypot(a.x, a.y, a.z);
const positive = n => Number.isFinite(n) && n > 0;

export class WindowInertia {
  // rate: exponential decay k (1/s); speed(t) = s0 exp(-k t).
  // restSpeed: the slide ends when speed falls to this (m/s).
  // maxSpeed: optional ceiling on the push speed (m/s); direction is kept.
  // reducedRate: under reduced motion, null adds no slide (first comparison
  //   candidate); a number slides with that faster decay instead.
  // lossAfterPush: 'stop' (default) ends a slide when the pushing hand is
  //   lost later; 'continue' lets it run. A loss in the same frame as the
  //   push always counts.
  constructor({rate, restSpeed, maxSpeed = Infinity, reducedRate = null, lossAfterPush = 'stop'} = {}) {
    if (!positive(rate)) throw new Error('WindowInertia: rate (1/s) must be a positive number');
    if (!positive(restSpeed)) throw new Error('WindowInertia: restSpeed (m/s) must be a positive number');
    if (!(maxSpeed > 0)) throw new Error('WindowInertia: maxSpeed (m/s) must be positive');
    if (reducedRate !== null && !positive(reducedRate)) throw new Error('WindowInertia: reducedRate must be null or a positive number');
    if (lossAfterPush !== 'stop' && lossAfterPush !== 'continue') throw new Error("WindowInertia: lossAfterPush must be 'stop' or 'continue'");
    this.params = Object.freeze({rate, restSpeed, maxSpeed, reducedRate, lossAfterPush});
    this.holder = null; // {gesture, time}
    this.slide = null;
    this.position = null; // last displayed position this module knows
    this.ended = [];
    this.barrier = -Infinity; // time of the latest ownership change; older grab/release/push are stale
  }

  get state() { return this.slide ? 'sliding' : this.holder ? 'held' : 'idle'; }

  // A new hold on this window (move or resize). Stops a slide where it was
  // last drawn, before any further physics step. One hold at a time: the
  // holder grabbing again changes nothing, another gesture is refused (busy).
  // A refused grab changes nothing, a slide included.
  grab({gesture, time} = {}) {
    const refused = this.#refuse(gesture, time);
    if (refused) return {ended: null, refused, position: this.#shown()};
    if (this.holder) {
      return this.holder.gesture === gesture ? {ended: null, position: this.#shown()} : {ended: null, refused: REFUSE.BUSY, position: this.#shown()};
    }
    const ended = this.#stop(END.REGRAB, time);
    this.holder = {gesture, time};
    this.#mark(time);
    return {ended, position: this.#shown()};
  }

  // A normal release: the window stays where the caller placed it. A refused
  // release keeps the hold, so a later valid release or push still ends it.
  release({gesture, time, position} = {}) {
    const refused = this.#refuse(gesture, time) ?? (this.holder?.gesture === gesture ? null : REFUSE.NOT_HELD);
    if (refused) return {ended: null, refused, position: this.#shown()};
    this.#endHold(time);
    if (finite(position)) this.position = copy(position);
    return {ended: null, position: this.#shown()};
  }

  // A release the caller has judged an intended push. An accepted push or a
  // release without the push intent ends the hold, so a duplicate or late
  // push from the same gesture is refused as stale. A push with a broken or
  // old time or vector is refused and keeps the hold.
  push({gesture, time, position, velocity, intent, reduced = false, contact = null} = {}) {
    const refused = this.#refuse(gesture, time) ?? (this.holder?.gesture === gesture ? null : REFUSE.NOT_HELD);
    if (refused) return {accepted: false, refused};
    if (intent !== 'push') {
      this.#endHold(time);
      if (finite(position)) this.position = copy(position);
      return {accepted: false, refused: REFUSE.NO_INTENT};
    }
    if (!finite(position) || !finite(velocity)) return {accepted: false, refused: REFUSE.INVALID};
    this.#endHold(time);
    this.position = copy(position);
    const p = this.params, raw = length(velocity);
    let speed = Math.min(raw, p.maxSpeed), rate = p.rate, endReason = END.REST;
    if (reduced) {
      if (p.reducedRate === null) { speed = 0; endReason = END.REDUCED; } else rate = p.reducedRate;
    }
    const duration = speed > p.restSpeed ? Math.log(speed / p.restSpeed) / rate : 0;
    this.slide = {
      gesture, t0: time, origin: copy(position), dir: raw > 0 ? scale(velocity, 1 / raw) : zero(),
      speed, rate, duration, endReason, reducedNow: !!reduced, contact, last: -Infinity,
    };
    return {accepted: true};
  }

  // Tracking, pose or connection lost. Without a gesture it applies to all.
  // Loss and cancel are never refused: stopping is the safe direction, even
  // with a broken time (the record then carries the last drawn frame's time).
  lose({gesture, time} = {}) {
    let ended = null;
    const s = this.slide;
    if (gesture == null) {
      ended = this.#stop(END.LOSS, time);
      this.#endHold(time);
      this.#mark(time);
    } else {
      if (this.holder?.gesture === gesture) this.#endHold(time);
      if (s && s.gesture === gesture && (this.params.lossAfterPush === 'stop' || !(time > s.t0))) {
        ended = this.#stop(END.LOSS, time);
        this.#mark(time);
      }
    }
    return {ended, position: this.#shown()};
  }

  // Hide, menu, mode change, reset, reference-space change or plain cancel.
  // Restoring an initial placement on reset is the app's job; this only stops
  // where it was drawn, and grabs older than it become stale.
  cancel({reason = 'cancel', time} = {}) {
    const ended = this.#stop(END.CANCEL, time, {detail: reason});
    this.#endHold(time);
    this.#mark(time);
    return {ended, position: this.#shown()};
  }

  // Advance to this frame's real time. contact(from, delta) returns the first
  // contact fraction along from -> from + delta, or null; one given here
  // replaces the push's for this frame (neighbours that moved).
  step({time, reduced = false, contact} = {}) {
    const s = this.slide;
    if (!s) return this.#frame(null);
    const source = contact ?? s.contact;
    if (!Number.isFinite(time) || time < s.t0 || time <= s.last) return {...this.#frame(source), ignored: 'non-monotonic'};
    s.last = time;
    // Reduced motion turning on (false -> true, again after being turned off
    // too) stops where the window was last drawn, before advancing.
    const turnedOn = !!reduced && !s.reducedNow;
    s.reducedNow = !!reduced;
    if (turnedOn) return this.#frame(source, this.#stop(END.REDUCED, time));
    const elapsed = Math.min(time - s.t0, s.duration);
    const from = this.position, delta = sub(add(s.origin, s.dir, this.#travel(elapsed)), from);
    const hit = source && length(delta) > 0 ? source(from, delta) : null;
    if (hit) {
      this.position = add(from, delta, Math.min(Math.max(hit.fraction, 0), 1));
      const extra = {hits: hit.hits ?? [], overlapping: !!hit.overlapping};
      return this.#frame(source, this.#stop(END.CONTACT, s.t0 + this.#timeFor(this.#travelled()), extra));
    }
    this.position = add(from, delta);
    if (time - s.t0 >= s.duration) return this.#frame(source, this.#stop(s.endReason, s.t0 + s.duration));
    return this.#frame(source);
  }

  #travel(elapsed) { const s = this.slide; return s.speed * (1 - Math.exp(-s.rate * elapsed)) / s.rate; }
  #travelled() { const s = this.slide; return Math.max(0, dot(sub(this.position, s.origin), s.dir)); }
  #timeFor(distance) {
    const s = this.slide, f = s.rate * distance / s.speed;
    return f >= 1 || !(s.speed > 0) ? (distance > 0 ? s.duration : 0) : Math.min(-Math.log(1 - f) / s.rate, s.duration);
  }
  #velocity() {
    const s = this.slide;
    if (!s || !(s.last >= s.t0)) return s ? scale(s.dir, s.speed) : zero();
    return scale(s.dir, s.speed * Math.exp(-s.rate * Math.min(s.last - s.t0, s.duration)));
  }
  #shown() { return this.position ? copy(this.position) : null; }
  #retire(gesture) { this.ended.push(gesture); if (this.ended.length > RECENT) this.ended.shift(); }
  // Why a grab, release or push is refused before it may change anything.
  #refuse(gesture, time) {
    if (gesture == null || !Number.isFinite(time)) return REFUSE.INVALID;
    if (this.ended.includes(gesture) || time < this.barrier) return REFUSE.STALE;
    return null;
  }
  #mark(time) { if (Number.isFinite(time)) this.barrier = Math.max(this.barrier, time); }
  #endHold(time) {
    if (!this.holder) return;
    this.#retire(this.holder.gesture);
    this.holder = null;
    this.#mark(time);
  }

  #stop(reason, time, extra = {}) {
    const s = this.slide;
    if (!s) return null;
    const at = Number.isFinite(time) ? time : s.last >= s.t0 ? s.last : s.t0;
    const record = {reason, time: at, gesture: s.gesture, position: copy(this.position), velocity: zero(), travel: this.#travelled(), ...extra};
    this.slide = null;
    return record;
  }

  #frame(source, ended = null) {
    return {
      moving: !!this.slide, position: this.#shown(), velocity: this.slide ? this.#velocity() : zero(),
      bounded: !!source, ended,
    };
  }
}

// --- swept contact for a translating box ------------------------------------

const SKIN = 1e-9; // m: numeric tolerance; touching or grazing is not contact
const MIN_HALF = 1e-6; // m: smallest half extent the moving window may have (well above SKIN)

function axesOf(q) {
  if (!q) return [{x: 1, y: 0, z: 0}, {x: 0, y: 1, z: 0}, {x: 0, y: 0, z: 1}];
  const n = Math.hypot(q.x, q.y, q.z, q.w), x = q.x / n, y = q.y / n, z = q.z / n, w = q.w / n;
  return [
    {x: 1 - 2 * (y * y + z * z), y: 2 * (x * y + w * z), z: 2 * (x * z - w * y)},
    {x: 2 * (x * y - w * z), y: 1 - 2 * (x * x + z * z), z: 2 * (y * z + w * x)},
    {x: 2 * (x * z + w * y), y: 2 * (y * z - w * x), z: 1 - 2 * (x * x + y * y)},
  ];
}
const radius = (axes, h, l) => h[0] * Math.abs(dot(axes[0], l)) + h[1] * Math.abs(dot(axes[1], l)) + h[2] * Math.abs(dot(axes[2], l));
const extents = h => {
  if (!finite(h) || h.x < 0 || h.y < 0 || h.z < 0) throw new Error('boxContact: halfExtents must be finite and non-negative');
  return [h.x, h.y, h.z];
};

// Half-space: solid behind the plane, normal pointing into free space.
function planeHit(c, axes, h, delta, o) {
  const gap = dot(o.normal, c) - radius(axes, h, o.normal) - o.offset, closing = -dot(o.normal, delta);
  if (gap < -SKIN) return {t: 0, overlapping: true};
  if (!(closing > 0) || (gap + SKIN) / closing > 1) return null;
  return {t: Math.max(gap / closing, 0), overlapping: false};
}

// Separating-axis sweep for two oriented boxes, the first translating by
// delta over t in [0, 1]: 3 + 3 face axes and 9 edge-pair axes. Contact time
// is the latest per-axis touch; contact counts only if they also penetrate
// past SKIN, so grazing and moving away from a touch do not stop the slide.
function boxHit(c, axes, h, delta, o) {
  const list = [...axes, ...o.axes];
  for (const a of axes) for (const b of o.axes) {
    const l = {x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x}, n = length(l);
    if (n > 1e-6) list.push(scale(l, 1 / n));
  }
  const between = sub(o.center, c);
  let touch = 0, enter = -Infinity, exit = Infinity, inside = true;
  for (const l of list) {
    const r = radius(axes, h, l) + radius(o.axes, o.h, l), deep = r - SKIN, s = dot(l, between), v = dot(l, delta);
    if (Math.abs(s) >= deep) inside = false;
    if (Math.abs(v) < 1e-15) { if (Math.abs(s) >= deep) return null; continue; }
    const a = (s - deep) / v, b = (s + deep) / v;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    touch = Math.max(touch, Math.min((s - r) / v, (s + r) / v));
  }
  if (inside) return {t: 0, overlapping: true};
  if (!(enter < exit) || exit <= 0 || enter > 1) return null;
  return {t: Math.min(Math.max(touch, 0), 1), overlapping: false};
}

// contact(from, delta) for a window box translating by delta. window:
// {halfExtents, quaternion?, offset?} in world terms (offset: box centre minus
// the window position). obstacles: {id, kind: 'plane', point, normal} or
// {id, kind: 'box', center, halfExtents, quaternion?}. Obstacles are read,
// never moved. Returns {fraction, hits: [ids at that fraction], overlapping}
// or null.
export function boxContact({halfExtents, quaternion, offset} = {}, obstacles = []) {
  const h = extents(halfExtents), axes = axesOf(quaternion), shift = offset ? copy(offset) : zero();
  // A flat moving box against a flat obstacle overlaps for a single instant
  // only and would pass through it. Every projection of the moving box is at
  // least its smallest half extent, so a real thickness keeps the sweep sound.
  if (Math.min(...h) <= MIN_HALF) throw new Error(`boxContact: give the window its thickness (each half extent > ${MIN_HALF} m)`);
  const solids = obstacles.map((o, i) => {
    const id = o.id ?? i;
    if (o.kind === 'plane') {
      const n = length(o.normal);
      if (!finite(o.point) || !finite(o.normal) || !(n > 0)) throw new Error(`boxContact: plane ${id} needs a point and a normal`);
      const normal = scale(o.normal, 1 / n);
      return {id, kind: 'plane', normal, offset: dot(normal, o.point)};
    }
    if (o.kind === 'box') {
      if (!finite(o.center)) throw new Error(`boxContact: box ${id} needs a center`);
      return {id, kind: 'box', center: copy(o.center), axes: axesOf(o.quaternion), h: extents(o.halfExtents)};
    }
    throw new Error(`boxContact: obstacle ${id} kind must be 'plane' or 'box'`);
  });
  return (from, delta) => {
    const c = add(from, shift), tie = SKIN / Math.max(length(delta), SKIN);
    let best = null;
    for (const o of solids) {
      const hit = o.kind === 'plane' ? planeHit(c, axes, h, delta, o) : boxHit(c, axes, h, delta, o);
      if (!hit) continue;
      if (!best || hit.t < best.fraction - tie) best = {fraction: hit.t, hits: [o.id], overlapping: hit.overlapping};
      else if (hit.t <= best.fraction + tie) { best.hits.push(o.id); best.overlapping ||= hit.overlapping; best.fraction = Math.min(best.fraction, hit.t); }
    }
    return best;
  };
}
