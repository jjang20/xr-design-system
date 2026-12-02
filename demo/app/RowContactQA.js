import * as THREE from 'three';
import { DEFAULTS } from '../../src/core/defaults.js';

// R5 · optional, app-only QA log for ONE Catalog row. Off unless enabled
// (?qa=row or app.enableRowQA()). It only reads: it never feeds probes,
// takes part in hit testing, changes visuals or sends data anywhere. Samples
// and component events share one monotonic clock so the visible gap, the
// actual probe, the row's ownership/press state and the Catalog path can be
// compared within the same attempt.
//
// gap (m): signed distance along the row's own front/back axis,
//   (tipLocal.z − row.surfaceZ(tipLocal)) × |rowWorldScale.z| − radiusWorld.
// It is not the shortest distance to the surface normal; faceDistance and the
// frozen press plane are not used as stand-ins (both saturate or freeze).
// region: front (gap > 0), contact (0 ≥ gap, within the row's thickness),
// behind (past the back), outside (beyond the touch floor in x/y), lost;
// far sources have no gap and log their actual ray hit instead.
const MAX_ENTRIES = 20000;

export class RowContactQA {
  constructor({ input, getView, getMode = () => '', now = () => performance.now() }) {
    Object.assign(this, { input, getView, getMode, now });
    this.label = null; this.entries = []; this.row = null; this.path = null; this.unbind = null;
    this.raycaster = new THREE.Raycaster();
    // Handedness only as the browser reported it on connect; else 'unknown'.
    this.handedness = new Map();
    this.unlisten = (input?.xr ?? []).map(source => {
      const onConnected = e => { const h = e.data?.handedness; this.handedness.set(source.id, h === 'left' || h === 'right' ? h : 'unknown'); };
      source.ray.addEventListener('connected', onConnected);
      return () => source.ray.removeEventListener('connected', onConnected);
    });
  }
  enable(label = 'Chairs') { this.label = label; this.entries = []; this.path = null; this.bind(null); return this; }
  disable() { this.label = null; this.bind(null); }
  get enabled() { return !!this.label; }

  findRow(view) {
    for (const level of [...(view?.catalog?.levels ?? [])].reverse()) {
      const i = level.item?.items?.findIndex(c => c.label === this.label) ?? -1;
      if (i >= 0 && level.rows?.[i]) return level.rows[i];
    }
    return null;
  }
  bind(row) {
    if (row === this.row) return;
    this.unbind?.(); this.unbind = null; this.row = row;
    if (!row) return;
    const handlers = ['press', 'release', 'select', 'cancel'].map(type => {
      const fn = () => this.log({ event: type, owner: row.pressOwner ?? null, kind: row.pressKind ?? null });
      row.addEventListener(type, fn); return [type, fn];
    });
    this.unbind = () => handlers.forEach(([type, fn]) => row.removeEventListener(type, fn));
  }
  log(entry) {
    if (this.entries.length >= MAX_ENTRIES) this.entries.shift();
    this.entries.push({ t: this.now(), mode: this.getMode(), ...entry });
  }

  // Call once per update, after this frame's probes were fed and before the
  // components consume them. The row's own events arrive later in the frame.
  //
  // Per connected source:
  // - probes: every probe this row actually received from that source (the
  //   index keeps the source id; other fingertips are `<source>:<joint>`),
  //   with the probe's own row-local point and the radius the input used.
  // - index: the index tip (hand) or grip (controller) by itself, with its
  //   validity, kept separate from whichever joint actually touched.
  // - display vs capture: positions are measured in the row's CURRENT frame
  //   (what is drawn); a row that retains an acquired input frame also logs
  //   the same tip in that capture frame. Both are source-geometry values,
  //   not HMD measurements.
  // - ray: a far hit counts only on an eligible row (visible, enabled,
  //   collected by the input); a crossing of a hidden or ineligible row is
  //   logged apart as geometryHit.
  sample() {
    if (!this.label) return;
    const view = this.getView(), row = this.findRow(view);
    this.bind(row);
    // Flat shows one page at a time; its navigation path is the real path.
    const nodes = view?.catalog?.path ?? view?.catalog?.levels?.map(l => l.item) ?? [];
    const path = nodes.map(n => n?.label).join(' / ');
    if (path !== this.path) { if (this.path !== null) this.log({ event: 'path', path }); this.path = path; }
    if (!row) return;
    row.updateMatrixWorld(true);
    let visible = true;
    for (let o = row; o; o = o.parent) if (!o.visible) { visible = false; break; }
    const eligible = visible && row.enabled !== false && !!this.input?.collect().items.includes(row);
    // Display: the row's current world scale. Capture: the retained input frame's scale.
    const displayZ = Math.abs(row.getWorldScale(new THREE.Vector3()).z), captureZ = Math.abs(row.getInputScale(new THREE.Vector3()).z);
    const display = world => row.worldToLocal(world.clone());
    const capture = row.inputCaptureInverse ? world => world.clone().applyMatrix4(row.inputCaptureInverse) : null;
    const geometry = (local, radius, zScale = displayZ) => {
      const front = row.surfaceZ(local), gap = (local.z - front) * zScale - radius;
      const inside = row.inside(local, true), back = front - row.t;
      return { local: local.toArray(), gap: Number.isFinite(gap) ? gap : null,
        region: !Number.isFinite(gap) ? 'lost' : !inside ? 'outside' : gap > 0 ? 'front' : local.z < back ? 'behind' : 'contact' };
    };
    const sources = (this.input?.xr ?? []).filter(s => s.connected).map(s => {
      const hand = !!s.handSource, near = !!s.near?.on;
      const mine = row.probes.filter(p => (p.sourceId ?? p.id) === s.id || p.id === s.id || p.id.startsWith(`${s.id}:`));
      const out = { id: s.id, input: hand ? 'hand' : 'controller', handedness: this.handedness.get(s.id) ?? 'unknown', near,
        probes: mine.map(p => {
          const joint = p.id === s.id ? (p.kind === 'ray' ? 'target-ray' : hand ? 'index-finger-tip' : 'grip') : p.id.slice(s.id.length + 1);
          const entry = { id: p.id, joint, kind: p.kind, pressed: !!p.pressed, captured: !!p.captured, pinch: !!p.pinch };
          if (p.kind === 'poke') {
            const radius = Number.isFinite(p.radius) ? p.radius : 0;
            // The probe point is in the frame the input used (capture frame if retained).
            const world = row.inputCaptureInverse ? p.point.clone().applyMatrix4(row.inputCaptureInverse.clone().invert()) : row.localToWorld(p.point.clone());
            Object.assign(entry, { radius, radiusSource: 'input', display: geometry(display(world), radius) });
            if (capture) entry.capture = geometry(p.point.clone(), radius, captureZ);
          } else if (p.kind === 'ray') entry.rayLocal = p.point.toArray();
          return entry;
        }) };
      // The index (hand) or grip (controller) by itself.
      const tipJoint = hand ? s.hand.joints?.['index-finger-tip'] : null;
      const valid = hand ? !!(s.hand.visible && tipJoint?.visible) : s.grip.visible;
      out.index = { joint: hand ? 'index-finger-tip' : 'grip', valid };
      if (!near) out.tip = { region: valid ? 'far' : 'lost' }; // far: no gap, ray below
      else if (valid) {
        const world = (hand ? tipJoint : s.grip).getWorldPosition(new THREE.Vector3());
        const jr = hand ? tipJoint.jointRadius : 0;
        const [radius, radiusSource] = !hand ? [0, 'controller'] : Number.isFinite(jr) && jr > 0 ? [jr, 'joint'] : [DEFAULTS.handInput.fingertipRadius, 'input-fallback'];
        out.tip = { ...geometry(display(world), radius), radius, radiusSource };
        if (capture) out.tip.capture = geometry(capture(world), radius, captureZ);
      } else out.tip = { region: 'lost' };
      out.joint = valid ? 'valid' : 'lost';
      out.probe = out.probes[0] ?? null; // compatibility: first probe; see probes for all
      if (!near && s.ray.visible) {
        const origin = new THREE.Vector3().setFromMatrixPosition(s.ray.matrixWorld);
        this.raycaster.ray.set(origin, new THREE.Vector3(0, 0, -1).transformDirection(s.ray.matrixWorld));
        const hit = this.raycaster.intersectObjects(row.hitMeshes, false)[0];
        const routed = out.probes.find(p => p.kind === 'ray');
        out.ray = eligible && hit
          ? { hit: true, routed: !!routed, local: routed?.rayLocal ?? display(hit.point).toArray(), distance: hit.distance }
          : { hit: false, ...(hit ? { geometryHit: true, eligible: false } : {}) };
      }
      return out;
    });
    this.log({ event: 'sample', path, row: { label: this.label, visible, eligible, hovered: !!row.hovered, pressed: !!row.press?.pressed,
      owner: row.press?.pressed ? row.pressOwner ?? null : null, kind: row.press?.pressed ? row.pressKind ?? null : null,
      captureFrame: !!row.inputCaptureInverse }, sources });
  }
  // Compact view for reports: events plus samples where row/source state changed.
  summary() { return this.entries.filter(e => e.event !== 'sample'); }
  dispose() { this.bind(null); this.entries = []; for (const off of this.unlisten ?? []) off(); this.unlisten = []; }
}
