import * as THREE from 'three';
import { WindowInertia, boxContact } from '../../src/core/WindowInertia.js';
import { prefersReducedMotion } from '../../src/core/spring.js';

// R3 app wiring for the Catalog window (Flat and Contour use the same
// WindowControls). App-only wrapper: the shared WindowControls and the I2
// WindowInertia module are unchanged. Every hold of this Catalog's move or
// resize grips is a gesture with its own id. Its end is classified here:
//   release: the owning probe is still present and no longer holding
//   loss:    the owning probe disappeared (tracking/connection lost, cancel)
// Only a move release while the explicit comparison mode 'assist' is on is
// a push. There is no implicit flick threshold. Resize, Back, rows and
// other targets never push. Menu, hide, view replacement, reset, XR changes
// and dispose cancel at once.
//
// Engineering candidates for the device/UX study, not decisions:
export const MOTION_CANDIDATE = Object.freeze({ rate: 4, restSpeed: .02, maxSpeed: 2, reducedRate: null, sampleWindow: .1 });

const world = (object, out = new THREE.Vector3()) => object.getWorldPosition(out);

export class AppWindowMotion {
  constructor({ getView, now = () => performance.now() / 1000, reduced = prefersReducedMotion, params = MOTION_CANDIDATE, isSourceLive = () => true, frontmostHit = () => null }) {
    Object.assign(this, { getView, now, reduced, params, isSourceLive, frontmostHit });
    this.pendingPush = null; this.pendingGrab = null; this.lost = new Set();
    this.mode = 'off';            // 'off' | 'assist' (explicit push comparison)
    this.inertia = new WindowInertia(params);
    this.catalog = null; this.held = null; this.count = 0;
    this.log = [];                // {t, type, gesture, reason, refused}
  }
  setMode(mode) { if (mode !== 'off' && mode !== 'assist') throw new Error('Unknown window push mode'); this.mode = mode; }

  // Wrap the current view's Catalog controls once per view.
  bindView() {
    const catalog = this.getView()?.catalog;
    if (!catalog || catalog === this.catalog) return;
    this.catalog = catalog; this.held = null;
    const controls = catalog.controls, original = controls.update.bind(controls);
    controls.update = () => {
      // A hold cleared outside update (resetInteraction on menu, desk hold,
      // blur) is not a release: end it as a loss before anything else.
      if (!controls.held && this.held && this.catalog === catalog) this.end({ gesture: this.held.gesture, reason: 'loss', time: this.now() });
      const before = controls.held;
      const probe = before ? before.handle.probes.find(q => q.id === before.id) : null;
      original();
      this.observe(catalog, before, probe, controls.held);
    };
  }

  observe(catalog, before, probe, after) {
    const time = this.now();
    if (before && after !== before) {
      const holding = probe && (probe.kind === 'poke' ? probe.pinch : probe.pressed && probe.captured);
      this.end({ gesture: this.held?.gesture, reason: probe && !holding ? 'release' : 'loss', time, resize: !!before.resize });
    }
    if (after && after !== before) {
      // A push still waiting for its frame boundary is moot once the window is held again.
      if (this.pendingPush) { const p = this.pendingPush; this.pendingPush = null; this.record('release', p.gesture, this.inertia.release({ gesture: p.gesture, time, position: p.position }), 'regrabbed'); }
      const source = after.id.split(':')[0], early = this.pendingGrab?.source === source ? this.pendingGrab : null;
      // The engine follows the owner WindowControls actually chose: a pre-step
      // hold taken for another source is ended first (no busy mismatch).
      if (this.pendingGrab && !early) this.record('lose', this.pendingGrab.gesture, this.inertia.lose({ gesture: this.pendingGrab.gesture, time }), 'other-owner');
      this.lost.delete(source); // a new hold starts clean; older loss marks of this source are void
      this.pendingGrab = null;
      // A press that already stopped the slide before the physics step keeps that hold.
      const gesture = early?.gesture ?? `${after.id}#${++this.count}`;
      if (!early) this.record('grab', gesture, this.inertia.grab({ gesture, time }));
      // The channel that holds: a far ray, or a near grip/fingertip poke.
      const kind = after.handle.probes.find(q => q.id === after.id)?.kind ?? 'ray';
      this.held = { gesture, resize: !!after.resize, samples: [], source, kind };
    }
    if (after && this.held && !this.held.resize) {
      const samples = this.held.samples;
      samples.push({ t: time, p: world(catalog) });
      while (samples.length > 2 && time - samples[0].t > this.params.sampleWindow) samples.shift();
    }
  }

  // End of the current hold. A late end for an older gesture is refused by the
  // module and leaves the current holder alone. If the module refuses the
  // current holder's own end as invalid or stale, the hold is cleared as a
  // loss of that gesture, so the next hand can acquire.
  end({ gesture, reason, time, resize = false }) {
    if (!gesture) return null;
    const current = this.held?.gesture === gesture;
    const position = this.catalog ? world(this.catalog) : null;
    let result;
    if (reason === 'loss') result = this.inertia.lose({ gesture, time });
    else if (this.mode === 'assist' && !resize && current) {
      // Decided at the next frame boundary: a loss of the same source that
      // arrives in the same frame (either order) wins over the release.
      this.pendingPush = { gesture, time, position, velocity: this.velocity(time), source: gesture.split('#')[0].split(':')[0], kind: this.held?.kind ?? 'ray' };
      this.record('push-pending', gesture, null);
      this.held = null;
      return { pending: true };
    } else result = this.inertia.release({ gesture, time, position });
    this.record(reason === 'loss' ? 'lose' : this.mode === 'assist' && !resize ? 'push' : 'release', gesture, result);
    if (current && result.refused && result.refused !== 'no-intent') {
      this.record('lose', gesture, this.inertia.lose({ gesture, time: this.now() }), 'refused-end');
    }
    if (current) this.held = null;
    return result;
  }

  // Released velocity from the window's own displayed world positions over
  // the last sampleWindow seconds (least squares). Pausing before release
  // gives ~0; stale or single samples give 0.
  velocity(time) {
    const s = (this.held?.samples ?? []).filter(x => time - x.t <= this.params.sampleWindow && Number.isFinite(x.t));
    if (s.length < 2) return { x: 0, y: 0, z: 0 };
    const tm = s.reduce((a, x) => a + x.t, 0) / s.length, den = s.reduce((a, x) => a + (x.t - tm) ** 2, 0);
    if (!(den > 1e-12)) return { x: 0, y: 0, z: 0 };
    const v = new THREE.Vector3(), m = s.reduce((a, x) => a.add(x.p), new THREE.Vector3()).multiplyScalar(1 / s.length);
    for (const x of s) v.addScaledVector(x.p.clone().sub(m), (x.t - tm) / den);
    return { x: v.x, y: v.y, z: v.z };
  }

  // Known obstacles only: the room's Toolbar and Lamp. No walls or room data
  // are assumed; anything already overlapping the window at push is ignored.
  contact() {
    const view = this.getView(), catalog = this.catalog;
    if (!view || !catalog) return null;
    catalog.updateMatrixWorld(true);
    const local = new THREE.Box3();
    for (const level of catalog.levels ?? []) {
      const { W, H } = level.size, z = level.group?.position.z ?? 0;
      local.expandByPoint(new THREE.Vector3(-W / 2, -H / 2, z - .01)).expandByPoint(new THREE.Vector3(W / 2, H / 2, z + .02));
    }
    if (local.isEmpty()) return null;
    const scale = catalog.getWorldScale(new THREE.Vector3()), q = catalog.getWorldQuaternion(new THREE.Quaternion());
    const half = local.getSize(new THREE.Vector3()).multiply(scale).multiplyScalar(.5);
    const offset = local.getCenter(new THREE.Vector3()).multiply(scale).applyQuaternion(q);
    const windowBox = local.clone().applyMatrix4(catalog.matrixWorld); // the swept volume itself, not its grips
    const obstacles = [view.toolbar, view.slider].filter(Boolean).map((o, i) => {
      const box = new THREE.Box3().setFromObject(o);
      return { id: i ? 'lamp' : 'toolbar', box };
    // Only a real overlap is ignored. Touching (zero overlap) stays an obstacle:
    // Box3.intersectsBox counts touching as intersecting.
    }).filter(o => !o.box.isEmpty() && !['x', 'y', 'z'].every(a => Math.min(o.box.max[a], windowBox.max[a]) - Math.max(o.box.min[a], windowBox.min[a]) > 1e-6)).map(o => ({ id: o.id, kind: 'box',
      center: o.box.getCenter(new THREE.Vector3()), halfExtents: o.box.getSize(new THREE.Vector3()).multiplyScalar(.5) }));
    return obstacles.length ? boxContact({ halfExtents: half, quaternion: q, offset }, obstacles) : null;
  }

  // Each frame before hit testing: advance a slide and write the displayed
  // world position back as the Catalog's parent-local position.
  // A source lost (disconnected) between frames.
  noteLoss(source) {
    this.lost.add(source);
    if (this.pendingGrab?.source === source) { const g = this.pendingGrab; this.pendingGrab = null; this.record('lose', g.gesture, this.inertia.lose({ gesture: g.gesture, time: this.now() }), 'regrab-lost'); }
  }
  // A fresh press between frames. If its current frontmost hit is this
  // Catalog's move or resize grip, stop the slide where it was last drawn
  // now, before the next physics step can move the grip away. Pressing
  // anywhere else does not stop the slide.
  notePress(source, ray) {
    if (this.inertia.state !== 'sliding' || !this.catalog) return false;
    const level = this.catalog.levels?.at(-1), grips = level ? [level.surface, ...(level.corners ?? [])] : [];
    const hit = this.frontmostHit(ray);
    if (!hit || !grips.includes(hit)) return false;
    const gesture = `${source}#${++this.count}`;
    this.pendingGrab = { source, gesture, frames: 0 };
    this.record('grab', gesture, this.inertia.grab({ gesture, time: this.now() }), 'before-step');
    return true;
  }
  // Frame boundary: settle a pending push or a press that did not acquire.
  settle(time) {
    if (this.pendingPush) {
      const p = this.pendingPush; this.pendingPush = null;
      const lost = this.lost.has(p.source); this.lost.delete(p.source); // consumed here, whenever it was noted
      if (lost || !this.isSourceLive(p.source, p.kind)) this.record('lose', p.gesture, this.inertia.lose({ gesture: p.gesture, time: p.time }), 'same-frame-loss');
      else {
        const result = this.inertia.push({ gesture: p.gesture, time: p.time, position: p.position, velocity: p.velocity, intent: 'push', reduced: this.reduced(), contact: this.contact() });
        this.record('push', p.gesture, result);
        if (result.refused && result.refused !== 'no-intent') this.record('lose', p.gesture, this.inertia.lose({ gesture: p.gesture, time }), 'refused-end');
      }
    }
    if (this.pendingGrab && this.pendingGrab.frames++ >= 1) {
      const g = this.pendingGrab; this.pendingGrab = null;
      this.record('lose', g.gesture, this.inertia.lose({ gesture: g.gesture, time }), 'regrab-missed');
    }
  }

  step(time = this.now()) {
    this.settle(time);
    const catalog = this.catalog;
    if (!catalog || this.inertia.state !== 'sliding') return null;
    const frame = this.inertia.step({ time, reduced: this.reduced() });
    if ((frame.moving || frame.ended) && frame.position) {
      const p = new THREE.Vector3(frame.position.x, frame.position.y, frame.position.z);
      catalog.parent?.updateMatrixWorld(true);
      catalog.position.copy(catalog.parent ? catalog.parent.worldToLocal(p) : p);
      catalog.updateMatrixWorld(true);
    }
    if (frame.ended) this.record('ended', frame.ended.gesture, { ended: frame.ended }, frame.ended.reason);
    return frame;
  }

  cancel(reason) {
    this.pendingPush = null; this.pendingGrab = null;
    // Nothing held or sliding: nothing to stop, and no ownership barrier.
    if (this.inertia.state === 'idle' && !this.held) return { ended: null };
    const result = this.inertia.cancel({ reason, time: this.now() });
    if (result.ended || this.held) this.record('cancel', this.held?.gesture ?? result.ended?.gesture, result, reason);
    this.held = null;
    return result;
  }
  record(type, gesture, result, reason) { this.log.push({ t: this.now(), type, gesture, reason, refused: result?.refused ?? null, ended: result?.ended?.reason ?? null }); if (this.log.length > 500) this.log.shift(); }
}
