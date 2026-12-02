import * as THREE from 'three';
import { DEFAULTS } from '../../src/core/defaults.js';

// Entry-local policy. The original demo/study and shared InputSystem stay
// unchanged. A controller grip near an unrelated whole-component AABB must
// not suppress its aimed ray. Direct controller contact still uses the same
// existing grip point and 25mm handle reach, measured at actual hit geometry.
export class AppInputPolicy {
  constructor(input) {
    this.input = input;
    this.originalUpdate = input.update;
    this.originalNear = input.xr.map(source => source.near.update);
    input.xr.forEach((source, i) => {
      source.near.update = distance => {
        if (source.handSource !== false) return this.originalNear[i].call(source.near, distance);
        if (!source.connected || !source.grip.visible) return (source.near.on = false);
        if (source.state.captured) return (source.near.on = false); // retain a ray through release
        const items = input.collect().items;
        if (source.near.on && source.selecting && items.some(item => item.grab?.id === source.id)) return true;
        const point = source.grip.getWorldPosition(new THREE.Vector3());
        const box = new THREE.Box3();
        const close = items.some(item => item.hitMeshes.some(mesh => box.setFromObject(mesh).distanceToPoint(point) <= DEFAULTS.dockRail.handleReach));
        return (source.near.on = close);
      };
    });
    input.update = () => {
      this.originalUpdate.call(input);
      for (const item of input.collect().items) {
        const owner = item.grab?.id ?? (item.press?.pressed ? item.pressOwner : null);
        item.probes = item.probes.filter(probe => {
          const source = input.xr.find(s => s.id === (probe.sourceId ?? probe.id));
          if (!source) return true;
          const staleRay = probe.kind === 'ray' && (!source.ray.visible || !source.ray.matrixWorld.elements.every(Number.isFinite));
          const stealing = owner && owner !== probe.id && (probe.pressed || probe.pinch);
          if (!source.connected || staleRay || stealing) {
            source.state = {}; source.resetBlocked ||= source.selecting;
            source.nativePinchBlocked ||= source.handPinching;
            return false;
          }
          return true;
        });
      }
    };
  }
  dispose() {
    this.input.update = this.originalUpdate;
    this.input.xr.forEach((source, i) => { source.near.update = this.originalNear[i]; });
  }
}

// Original Z geometry, near push/pinch, change and detent behavior are reused.
// App far gestures use vertical motion on the acquired front plane; the old
// horizontal plane contains the default eye and cannot measure this motion.
export function installAppLampRay(slider) {
  const update = slider.update;
  let capture = null;
  slider.retainRayCapture = true;
  slider.rayPoint = (ray, out) => {
    if (Math.abs(ray.direction.z) < 1e-6) return null;
    const front = capture?.front ?? slider.frontZ;
    const point = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -front), new THREE.Vector3());
    if (!point) return null;
    capture ??= { front, y: point.y, z: slider.knobZ };
    return out.set(point.x, 0, capture.z + point.y - capture.y);
  };
  slider.update = dt => {
    const heldRay = slider.probes.find(p => p.kind === 'ray' && p.captured && p.pressed);
    update.call(slider, dt);
    if (slider.grab && heldRay) slider.grab.kind = 'ray';
    if (!heldRay) { capture = null; if (slider.grab?.kind === 'ray') slider.grab = null; }
  };
}

// R6 · a far selectstart and selectend that both arrive between two frames
// are never sampled pressed, so the tap is lost. The acquisition is fixed at
// selectstart: the source's frontmost target at that pose, that target's
// availability epoch and the app view. On selectend, one pressed sample is
// taken (with the source's own capture and the app's ownership filters) only
// if the same target is still frontmost, enabled, unchanged in availability,
// and the view was not replaced. A release pose never invents a new target,
// owner, view or availability. Reset, loss, hidden targets and another owner
// in between give nothing. No lost joint sample is estimated.
// Install before HierarchyInput so this runs ahead of its release sample.
export function installShortFarTap(input, tick, { frontmost = () => null, viewGen = () => 0, suspended = () => false, isFar = () => true } = {}) {
  const unbind = [];
  const rayOf = source => { source.ray.updateMatrixWorld(true); return new THREE.Ray(new THREE.Vector3().setFromMatrixPosition(source.ray.matrixWorld),
    new THREE.Vector3(0, 0, -1).transformDirection(source.ray.matrixWorld)); };
  // The acquisition fixed at selectstart is still the one the ray would take now.
  const valid = (source, d) => !!d.target && source.connected && source.ray.visible && frontmost(rayOf(source)) === d.target
    && !d.target.disabled && d.target.enabled !== false && (d.target.availabilityEpoch ?? 0) === d.epoch && viewGen() === d.view;
  // Every sample (frame or event-driven, for any source) first checks each
  // source whose down was not yet sampled: a press may only start on the
  // target and availability fixed at its down. Otherwise that press is void
  // until released. Other sources keep their own, independent acquisitions.
  const update = input.update;
  input.update = () => {
    // Suspended (session hidden or viewer pose lost): nothing is sampled, so
    // nothing new can be acquired; a select held now must be released later.
    if (suspended()) {
      for (const source of input.xr) { if (source.selecting) source.resetBlocked = true; source.pendingDown = null; source.state = {}; }
      input.handPoints = [];
      return;
    }
    for (const source of input.xr) {
      const d = source.pendingDown;
      if (d && source.selecting && !source.resetBlocked && !valid(source, d)) { source.resetBlocked = true; source.pendingDown = null; }
    }
    update.call(input);
    for (const source of input.xr) if (source.pendingDown && source.selecting) source.pendingDown = null; // sampled: fixed by capture
  };
  for (const source of input.xr) {
    const down = () => {
      source.pendingDown = null;
      if (suspended()) { source.resetBlocked = true; return; }      // nothing starts during a suspension
      if (!isFar(source)) return; // near pinch/poke: its own contact rules, independent of the ray
      // A far down whose ray is already lost acquires nothing: it is void until released.
      if (!source.connected || !source.ray.visible || !source.ray.matrixWorld.elements.every(Number.isFinite)) { source.resetBlocked = true; return; }
      const target = frontmost(rayOf(source));
      source.pendingDown = { target, epoch: target?.availabilityEpoch ?? 0, view: viewGen() };
    };
    const up = () => {
      const d = source.pendingDown; source.pendingDown = null;
      if (!d || source.resetBlocked || !valid(source, d)) return;
      source.selecting = true;
      try { input.update(); tick(); } finally { source.selecting = false; }
      source.shortTaps = (source.shortTaps ?? 0) + 1;
    };
    source.ray.addEventListener('selectstart', down);
    source.ray.addEventListener('selectend', up);
    unbind.push(() => { source.ray.removeEventListener('selectstart', down); source.ray.removeEventListener('selectend', up); });
  }
  return { dispose() { for (const f of unbind) f(); input.update = update; } };
}

// R7 · app Contour Catalog: a parent row that a departing child pane still
// covers takes no new acquisition until that pane has gone (the R05
// comparison's rowCoveredByClosing rule). Exposed titles and owners that
// already hold a row keep their claim. Shared PackagingPanel is unchanged.
export function installClosingOcclusion(panel) {
  const gates = panel.applyInputGates.bind(panel);
  const covered = (row, level) => {
    row.updateWorldMatrix(true, false);
    return panel.closing.some(closing => {
      if (closing.depth <= level.depth || !closing.group.visible) return false;
      closing.group.updateWorldMatrix(true, false);
      const corners = [-1, 1].flatMap(x => [-1, 1].map(y => closing.group.worldToLocal(row.localToWorld(new THREE.Vector3(x * row.w / 2, y * row.h / 2, row.surfaceZ(new THREE.Vector3()))))));
      return Math.max(...corners.map(p => p.z)) < closing.panel.t
        && Math.min(...corners.map(p => p.x)) < closing.size.W / 2 && Math.max(...corners.map(p => p.x)) > -closing.size.W / 2
        && Math.min(...corners.map(p => p.y)) < closing.size.H / 2 && Math.max(...corners.map(p => p.y)) > -closing.size.H / 2;
    });
  };
  panel.applyInputGates = () => {
    gates();
    if (!panel.closing.length) return;
    for (const level of panel.stack.all) for (const row of level.rows) if (!row.press.pressed && covered(row, level)) row.enabled = false;
  };
}
