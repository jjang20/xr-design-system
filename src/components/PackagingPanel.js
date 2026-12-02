// Contour Packaging panel: a list whose rows open into a child panel that
// comes out of the row, like a box inside a box. There is no slide-in,
// because XR has no frame edge to slide in from.
//
// When a child opens, the parent does one of three things (packaging.parent.mode):
//   compress  moves back, up and smaller, and darkens (lab default)
//   replace   fades out in place
//   protrude  stays, and the child comes forward
// Receded parents stay visible and pressable: they are the breadcrumb
// (wayfinding). Press one to go back to it. The level in front casts a soft
// contact shadow on the one behind, and a hovered row lifts out as a glass
// lens that shadows its window.
//
// Motion never locks navigation. Overlapping sibling presses wait for all
// contacts to end, then open only the last valid choice. Reduced motion: levels don't travel or grow, they fade
// in and out where they belong (see stepPackagingLevel).
//
// Tokens used: packaging.*, motion.expand.dropdown.*, material.*, size.*,
// plus everything Button uses.
import * as THREE from 'three';
import { markComponent } from '../core/Interactable.js';
import { clamp } from '../core/easing.js';
import { prefersReducedMotion } from '../core/spring.js';
import { DEFAULTS } from '../core/defaults.js';
import { makeText, flatMaterial, setGroupOpacity, setContactShadow, setBehind, setBulge, glassSlabGeometry } from '../core/look.js';
import { driveBubbles, raised } from '../core/bubbles.js';
import { PACKAGING_MODES, PACKAGING_KEYS, PackagingStack, packagingPose, stepPackagingLevel } from '../core/packaging.js';
import { Button } from './Button.js';
import { paneDentHeight } from '../core/paneDent.js';
import { WindowSurface } from './WindowSurface.js';
import { BubbleHandle } from './BubbleHandle.js';
import { WindowControls } from '../core/WindowControls.js';
import { HoverGroup } from '../core/HoverGroup.js';
import { ListSurfaceOpacity } from '../core/ListSurfaceOpacity.js';

export { PACKAGING_MODES, packagingPose };

export function catalogLevelLayout(T, dist, item) {
  const D = DEFAULTS;
  const dmm = v => (v / 1000) * T.effectiveDistance(dist);
  const W = dmm(D.panelWidth);
  const rowH = dmm(D.rowHeight);
  const titleH = dmm(D.type.title.size * 1.2);
  const subH = item.subtitle ? dmm(D.subtitleGap + D.type.subheadline.size * 1.3) : 0;
  const headerH = titleH + subH + dmm(D.headerGap);
  const items = item.items ?? [];
  const H = dmm(D.panelPadTop + D.panelPadBottom) + headerH + items.length * rowH;
  return { W, H, rowH, titleH, headerH, titleBand: dmm(D.panelPadTop) + titleH + dmm(D.headerGap / 3), dmm, items };
}

export class PackagingPanel extends THREE.Group {
  /**
   * @param {object} T tokens
   * @param {object} o
   * @param {string} o.title
   * @param {string} [o.subtitle]
   * @param {{label: string, icon?: string, sublabel?: string, items?: object[]}[]} o.items
   * @param {'compress'|'replace'|'protrude'} [o.mode] default packaging.parent.mode
   * @param {number} [o.distance]
   * @param {number} [o.layerSpacing] local spacing multiplier; account for any root scale
   * @param {boolean} [o.showCloseButton] add a one-level dismiss control to child panes
   * @param {boolean} [o.reducedMotion] default: the viewer's prefers-reduced-motion
   */
  constructor(T, o) {
    super();
    markComponent(this);
    this.T = T;
    this.distance = o.distance ?? DEFAULTS.distance;
    this.mode = o.mode ?? T.get('packaging.parent.mode');
    this.maxDepth = T.get('packaging.depth.max');
    // Spring response (Apple's term: one undamped oscillation) is the
    // dropdown duration token; the curve token no longer applies.
    this.omega = (2 * Math.PI) / T.get('motion.expand.duration');
    this.pose = {
      recedeZ: T.get('packaging.parent.recede.z') * (o.layerSpacing ?? 1),
      recedeRatio: DEFAULTS.windowPreview.recedeRatio,
      recedeY: T.get('packaging.parent.recede.y') * (o.layerSpacing ?? 1),
      recedeScale: T.get('packaging.parent.recede.scale'),
      opacityStart: T.get('packaging.parent.recede.opacity.start'),
      opacityStep: T.get('packaging.parent.recede.opacity.step'),
      opacityMin: T.get('packaging.parent.recede.opacity.min'),
    };
    this.reducedMotion = o.reducedMotion ?? null;
    this.showCloseButton = o.showCloseButton ?? false;
    this.stack = new PackagingStack();
    this.palmProbes = [];
    this.palmPrevious = new Map();
    this.palmPush = null;
    this.palmBlocked = new Map();
    this.controls = new WindowControls(this);
    this.palmDiagnostic = {};
    this.open({ label: o.title, subtitle: o.subtitle, items: o.items }, null);
  }

  // The open levels, root first and the front last (levels on their way out
  // are in `closing`).
  get levels() { return this.stack.levels; }
  get closing() { return this.stack.closing; }
  get active() { return this.stack.active; }
  get reduced() { return this.reducedMotion ?? prefersReducedMotion(); }
  // Nothing is moving, closing levels included.
  get settled() { return this.stack.all.every(l => l.settled); }
  get palmOwner() { return this.palmPush?.id; }

  // The hand stays in this component's stable space while the child layer
  // moves. Measuring against the moving child would feed its own motion
  // back into the gesture and make the surface slip through the palm.
  palmSample(probe, level = this.levels.at(-1), pose = level?.cur) {
    if (!level || !pose) return null;
    const p = this.worldToLocal(probe.point.clone());
    const scale = this.getWorldScale(new THREE.Vector3());
    const normal = new THREE.Vector3(0, 0, 1).transformDirection(this.matrixWorld);
    const front = pose.z + level.panel.t * Math.min(pose.sx, pose.sy);
    return { point: p, scaleZ: Math.abs(scale.z),
      gap: (p.z - front) * Math.abs(scale.z) - probe.radius - DEFAULTS.handInput.pressOffset,
      inside: Math.abs(p.x - pose.x) <= level.size.W * pose.sx / 2 && Math.abs(p.y - pose.y) <= level.size.H * pose.sy / 2,
      alignment: -probe.normal.dot(normal),
      facing: probe.normal.dot(normal) < -DEFAULTS.handInput.palmAlignment };
  }

  palmSamples(probe, level = this.levels.at(-1), pose = level?.cur) {
    return (probe.contacts ?? [{ key: 'palm', point: probe.point, radius: probe.radius }])
      .map(contact => ({ ...this.palmSample({ ...probe, ...contact }, level, pose), key: contact.key }));
  }

  palmDistance(probe) {
    if (this.controls.held) return Infinity;
    // Low-confidence samples retain observed approach, but cannot acquire.
    return Math.min(Infinity, ...this.palmSamples(probe).filter(s => s.inside
      && s.alignment >= DEFAULTS.handInput.palmHoldAlignment && s.gap >= -DEFAULTS.handInput.palmBehindLimit)
      .map(s => Math.max(0, s.gap)));
  }

  palmBlocks(probe) {
    return this.palmSamples(probe).some(s => s.inside && s.facing
      && s.gap >= -DEFAULTS.handInput.palmBehindLimit && s.gap <= DEFAULTS.handInput.palmContactBand);
  }

  feedPalm(probe) { this.palmProbes.push(probe); }

  blockPalm(probe) {
    this.palmBlocked.set(probe.id, { point: probe.point.clone(),
      normal: new THREE.Vector3(0, 0, 1).transformDirection(this.matrixWorld) });
  }

  updatePalm(dt) {
    let probes = this.palmProbes;
    this.palmProbes = [];
    const current = new Map();
    const level = this.levels.at(-1);
    const P = DEFAULTS.handInput;
    for (const p of probes) {
      const blocked = this.palmBlocked.get(p.id);
      // Rearm each hand from real retreat, never from an animated parent.
      // Losing the previous hand cannot lock out another hand's approach.
      if (blocked && p.point.clone().sub(blocked.point).dot(blocked.normal) > P.palmRearmDistance) this.palmBlocked.delete(p.id);
    }
    probes = probes.filter(p => !this.palmBlocked.has(p.id));
    if (this.active <= 0 || this.controls.held) { this.palmPrevious.clear(); return; }
    if (!this.palmPush) {
      for (const p of probes) {
        const samples = this.palmSamples(p).sort((a, b) => a.gap - b.gap);
        for (const s of samples) {
          if (!s.inside || s.alignment < P.palmHoldAlignment) continue;
          const key = `${p.id}:${s.key}`, previous = this.palmPrevious.get(key);
          const contactPoint = this.localToWorld(s.point.clone());
          const outsideAge = s.gap > 0 ? 0 : (previous?.outsideAge ?? Infinity) + dt;
          current.set(key, { gap: s.gap, point: p.point.clone(), contactPoint, outsideAge });
          this.palmDiagnostic = { id: p.id, patch: s.key, gap: s.gap, alignment: s.alignment,
            state: !s.facing ? 'angle-history' : s.gap <= 0 && !previous ? 'approach-required' : 'approaching' };
          if (previous && Math.max(p.point.distanceTo(previous.point),
            contactPoint.distanceTo(previous.contactPoint)) > P.palmMaxStep + 1e-6) {
            this.blockPalm(p); current.clear(); break;
          }
          if (s.facing && s.gap <= 0 && previous && outsideAge <= P.palmTrackingGrace) {
            // Lock the patch identity and its offset from the palm centre.
            // Finger articulation cannot turn a changed contact estimator
            // into closing travel; translation is measured in stable space.
            const tracked = this.worldToLocal(p.point.clone());
            const previousCentre = this.worldToLocal(previous.point.clone());
            const observedTravel = Math.max(0, (previousCentre.z - tracked.z) * s.scaleZ);
            const initialDepth = Math.min(Math.max(0, -s.gap), observedTravel);
            this.palmPush = { id: p.id, patchKey: s.key, level, pose: { ...level.cur }, scaleZ: s.scaleZ,
              parents: this.levels.slice(0, -1).map(l => ({ level: l, z: l.cur.z })),
              contactZ: tracked.z + initialDepth / s.scaleZ, depth: 0, missing: 0 };
            this.applyInputGates(); break;
          }
        }
        if (this.palmPush) break;
      }
    }
    this.palmPrevious = current;
    const push = this.palmPush;
    if (!push) return;
    const probe = probes.find(p => p.id === push.id);
    const patch = probe && this.palmSamples(probe, push.level, push.pose).find(s => s.key === push.patchKey);
    const sample = patch && { ...patch, point: this.worldToLocal(probe.point.clone()) };
    const uncertain = !sample || sample.alignment < P.palmHoldAlignment;
    if (uncertain) {
      push.missing += dt;
      if (push.missing <= P.palmTrackingGrace) return; // freeze, no extrapolation
    }
    if (uncertain || !sample.inside || sample.point.z > push.contactZ + this.T.get('input.poke.distance.release') / push.scaleZ) {
      this.palmPush = null;
      this.palmPrevious.clear();
      this.retarget(); // tracking loss/withdrawal returns, never selects
      return;
    }
    // Reacquisition keeps the visible pose: movement while untracked is
    // not evidence of a deliberate push and must never dismiss a layer.
    if (push.missing) { push.contactZ = sample.point.z + push.depth / push.scaleZ; push.missing = 0; }
    const depth = Math.max(0, (push.contactZ - sample.point.z) * push.scaleZ);
    if (Math.abs(depth - push.depth) > P.palmMaxStep) {
      this.palmPush = null; this.palmPrevious.clear(); this.blockPalm(probe);
      this.retarget(); return;
    }
    const l = push.level;
    const { x, y, sx, sy } = push.pose;
    Object.assign(l.cur, { x, y, sx, sy, z: push.pose.z - depth / push.scaleZ });
    // Keep ancestors behind the pushed child, including tighter layouts.
    // Otherwise the child vanishes behind its parent before the threshold.
    for (const p of push.parents) p.level.cur.z = p.z - depth / push.scaleZ;
    l.vel.z = dt > 0 ? -(depth - push.depth) / push.scaleZ / dt : 0;
    push.depth = depth;
    this.palmDiagnostic = { id: push.id, state: 'pushing', depth, alignment: sample.alignment };
    l.settled = false;
    if (depth >= P.palmCloseTravel) {
      // A short Push may acquire and commit in one update. Keep its visual
      // acknowledgement on the departing layer after the input owner clears.
      // This envelope never delays navigation, fading or rearming.
      l.palmGlow = 1;
      l.palmGlowHold = DEFAULTS.look.palmGlow.commitHold;
      this.palmPush = null;
      this.blockPalm(probe);
      this.palmPrevious.clear();
      this.dismissFront(l, push.scaleZ);
    }
  }

  // Both palm commit and the child × retreat from the displayed pose. Ancestors
  // stay behind the departing pane until it fades; reduced motion only fades.
  dismissFront(level, scaleZ = Math.abs(this.getWorldScale(new THREE.Vector3()).z)) {
    if (this.active <= 0 || level !== this.levels.at(-1) || this.palmPush || this.controls.held) return;
    const travel = DEFAULTS.handInput.palmExitTravel / scaleZ;
    level.pushExit = { ...level.cur, z: level.cur.z - travel };
    level.vel.z = Math.max(level.vel.z, -this.omega * travel);
    level.pushParents = this.levels.slice(0, -1).map(parent => ({ level: parent, gap: level.cur.z - parent.cur.z }));
    this.back(this.active - 1);
  }

  resetInteraction() {
    this.cancelSelections();
    this.controls.cancel(); this.palmPush = null;
    this.palmPrevious.clear(); this.palmBlocked.clear();
    this.palmDiagnostic = {};
    for (const l of this.stack.all) for (const h of [l.panel, l.surface, ...l.rows, ...l.corners, l.closeButton].filter(Boolean)) {
      h.probes = []; h.press?.update(0, null, false);
    }
    this.retarget();
  }

  // Own only the added row-state textures. Scene owners may still dispose
  // their geometry/materials separately; material listeners are idempotent.
  dispose() {
    for(const level of this.stack.all)level.listOpacity?.dispose();
  }

  setMode(mode) {
    if (!PACKAGING_MODES.includes(mode)) throw new Error(`Unknown packaging mode ${mode}`);
    this.mode = mode;
    this.palmPush = null;
    this.palmPrevious.clear();
    this.retarget();
  }

  levelLayout(item) { return catalogLevelLayout(this.T, this.distance, item); }

  // Opt in during scene preparation, before input/rendering starts. Warm
  // static catalog window shapes so a click never runs tessellation.
  prepareGeometry() {
    const visit = (item, depth) => {
      const { W, H, dmm } = this.levelLayout(item);
      glassSlabGeometry(W, H, this.T.get('material.thickness.regular') * DEFAULTS.windowPreview.thicknessScale, dmm(DEFAULTS.radius.window), { tessellate: .002 }).dispose();
      if (depth < this.maxDepth) for (const child of item.items ?? []) if (child.items?.length) visit(child, depth + 1);
    };
    visit(this.levels[0].item, 0);
  }

  buildLevel(item, levelIndex) {
    const T = this.T, dist = this.distance, D = DEFAULTS;
    const { W, H, rowH, titleH, headerH, titleBand, dmm, items } = this.levelLayout(item);

    const group = new THREE.Group();
    // The window is glass and rigid: structural, it barely gives. Once it
    // has receded it becomes the way back (the breadcrumb).
    const panel = new Button(T, {
      width: D.panelWidth, height: H / T.effectiveDistance(dist) * 1000, radius: D.radius.window,
      thickness: 'regular', thicknessScale: D.windowPreview.thicknessScale, density: 'rigid', variant: 'glass', distance: dist,
    });
    group.add(panel);
    // Only the exposed title band navigates back. The
    // full glass body remains visual; it is never a hidden back target.
    const titleHit = new THREE.Mesh(new THREE.PlaneGeometry(W, titleBand), new THREE.MeshBasicMaterial({ visible: false }));
    titleHit.position.set(0, (H - titleBand) / 2, panel.t);
    panel.add(titleHit); panel.hitMeshes = [titleHit]; panel.frontZ = panel.t;
    panel.inside = point => Math.abs(point.x) <= W / 2 && point.y <= H / 2 && point.y >= H / 2 - titleBand;
    panel.pokeDistance = point => panel.inside(point) ? Math.abs(point.z - panel.t) * Math.abs(panel.getWorldScale(new THREE.Vector3()).z) : Infinity;
    panel.faceDistance = (point, radius = 0) => Math.max(0, panel.pokeDistance(point) - radius);
    const M = D.windowManipulation;
    const corners = [-1, 1].map(side => {
      const handle = new BubbleHandle(T, { width: M.cornerSize, distance: dist, reveal: true, resize: true, feedback: { controlShape: true, followInput: true } });
      handle.position.set(side * (W / 2 + handle.w / 2 + dmm(M.handleGap)), -H / 2, panel.t);
      handle.arrow.scale.x = side;
      group.add(handle); return handle;
    });
    // Q71: pinch the real left/right pane skin. Keep the rear title's Back
    // target separate, and leave non-pinching content input untouched.
    const moves = [];
    const surface = new WindowSurface(T, panel, point => {
      // Physical edge lane: the decorative row inset must not shrink a
      // deliberate pinch target as the window scales (R14 trial: 12 mm).
      const band = .012 / surface.inputScale;
      const x = Math.abs(point.x), y = Math.abs(point.y), r = panel.r;
      const qx = x - (W / 2 - r), qy = y - (H / 2 - r);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      return sdf <= 1e-8 && x >= W / 2 - band;
    });
    group.add(surface);
    const front = panel.t + 0.0004;
    const left = -W / 2 + dmm(D.panelPadding);

    // Header: title, optional subtitle.
    let y = H / 2 - dmm(D.panelPadTop);
    const title = makeText(item.label, { style: 'title', size: dmm(D.type.title.size), anchorX: 'left' });
    title.anchorY = 'top';
    title.userData.preserveTitle = true;
    title.position.set(left, y, front);
    group.add(title);
    y -= titleH;
    if (item.subtitle) {
      const sub = makeText(item.subtitle, { style: 'subheadline', size: dmm(D.type.subheadline.size), anchorX: 'left', opacity: D.emphasis.secondary });
      sub.anchorY = 'top';
      sub.userData.hideWhenDim = true;
      sub.position.set(left, y - dmm(D.subtitleGap), front);
      group.add(sub);
    }
    const listTop = H / 2 - dmm(D.panelPadTop) - headerH;

    const separators = [];
    const rows = items.map((child, i) => {
      const canOpen = !!child.items?.length;
      const tooDeep = canOpen && levelIndex >= this.maxDepth;
      const row = new Button(T, {
        label: child.label,
        sublabel: child.sublabel ?? (canOpen ? `${child.items.length} ${child.items.length === 1 ? 'item' : 'items'}` : undefined),
        icon: child.icon,
        accessory: canOpen ? 'chevron' : null,
        layout: 'row',
        variant: 'plain',
        width: D.panelWidth - D.rowInset * 2,
        height: D.rowHeight,
        radius: D.radius.row,
        thickness: 'thin',
        density: 'firm',
        distance: dist,
        disabled: tooDeep,
      });
      // Q59: a relaxed straight thumb accompanies an index pointer. Its
      // list feedback starts at actual skin contact, not distant proximity.
      // Keep every fingertip's physical contact and independent action.
      row.thumbContactOnly = true;
      row.baseSurfaceOffset = (point, dent = surface.currentDent) => paneDentHeight(point.x + row.position.x, point.y + row.position.y, surface.profile, dent);
      row.baseSurfaceSnapshot = () => ({ ...surface.currentDent });
      row.hoverSurfaceOpacity = .58; // R14 trial, proximity skin only
      // The rendered pillow and direct contact use the same concentric corner.
      row.embossRadius = Math.min(row.h / 2, row.r * (D.radius.window - D.rowInset) / D.radius.row);
      row.position.set(0, listTop - rowH / 2 - i * rowH, panel.t);
      row.addEventListener('press', () => {
        if (this.levels.at(-1) !== level) return;
        row.navigationClaim = { parent:level, started:this.inputEpoch ?? 0,
          canOpen:canOpen && !tooDeep,
          key:String(child.id ?? `${level.depth}:${i}:${child.label ?? ''}`),
          inverse:row.matrixWorld.clone().invert() };
      });
      row.addEventListener('cancel', () => { row.navigationClaim=null; });
      row.addEventListener('select', () => {
        const claim=row.navigationClaim;
        if (this.levels.at(-1) !== level && (!claim || !this.levels.includes(level) || level.closing)) return;
        const request={ parent:level, row, child, canOpen:canOpen && !tooDeep,
          started:claim?.started ?? this.inputEpoch ?? 0, key:claim?.key ?? String(child.id ?? `${level.depth}:${i}:${child.label ?? ''}`) };
        row.navigationClaim=null;
        if (this.collectingSelections) this.pendingSelections.push(request);
        else { this.queueSelection(request); this.flushNavigation(); }
      });
      group.add(row);
      // A pushed-back level shows only its title: its list would compete
      // with the level in front.
      row.traverse(o => { if (o !== row.body) o.userData.hideWhenDim = true; });
      // Hairline between rows, starting where the label starts.
      if (i > 0) {
        const x0 = row.labelX ?? (-row.w / 2), x1 = W / 2 - dmm(D.panelPadding);
        const line = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, dmm(0.75)), flatMaterial(0xffffff, D.look.separator));
        line.position.set((x0 + x1) / 2, row.position.y + rowH / 2, front - 0.0002);
        line.renderOrder = 2;
        line.userData.between = i; // hidden while the row above or below is lifted
        group.add(line);
        separators.push(line);
      }
      return row;
    });

    panel.addEventListener('select', () => {
      if (this.controls.held) return;
      const idx = this.levels.indexOf(level);
      if (idx >= 0 && idx < this.active) this.back(idx);
    });

    const level = { item, group, panel, title, corners, moves, surface, rows, hoverGroup: new HoverGroup(rows), separators, size: { W, H, titleBand } };
    if (this.showCloseButton && levelIndex > 0) {
      const size = D.rowHeight;
      const button = new Button(T, { icon: 'x', shape: 'circle', width: size, height: size, thickness: 'thin', distance: dist });
      button.name = 'Close current pane';
      button.position.set(W / 2 - dmm(D.panelPadding) - button.w / 2, (H / 2 + listTop) / 2, panel.t);
      // A fresh press may land while this parent is still returning to the
      // front. Judge the owner's release and retreat in the acquired frame.
      button.addEventListener('press', () => { button.inputCaptureInverse = button.matrixWorld.clone().invert(); });
      button.addEventListener('select', () => this.dismissFront(level));
      level.closeButton = button;
      group.add(button);
    }
    // Q78 selected endpoints apply to this list footprint only.
    if(rows.length && DEFAULTS.listSurfaceOpacity)
      level.listOpacity=new ListSurfaceOpacity(panel.skin,rows,DEFAULTS.listSurfaceOpacity);
    return level;
  }

  // Leaves execute independently. Overlapping navigation presses stay on
  // their original parent until every navigation contact ends. The last
  // valid release wins; a cancelled contact never overwrites that choice.
  queueSelection(request) {
    if (request.canOpen) request.parent.pendingNavigation = request;
    else this.runSelection(request);
  }

  flushNavigation() {
    for (const parent of [...this.levels]) {
      const request = parent.pendingNavigation;
      if (!request || parent.rows.some(row => row.press.pressed && row.navigationClaim?.canOpen)) continue;
      parent.pendingNavigation = null;
      this.runSelection(request);
    }
  }

  // A sibling request retains its original parent, never the last child.
  runSelection({parent,row,child,canOpen}) {
    const index=this.levels.indexOf(parent);
    if (index<0 || parent.closing || this.palmPush || this.controls.held) return;
    if (canOpen) {
      if (index<this.active) this.back(index, {preserveClaims:true});
      this.open(child,row);
    } else this.dispatchEvent({type:'select',item:child});
  }

  cancelSelections() {
    this.pendingSelections=[];
    for (const l of this.stack.all) {
      l.pendingNavigation = null;
      for (const row of l.rows) {
        if (row.press.pressed) { row.press.update(0,null,false); row.dispatchEvent({type:'cancel'}); }
        row.navigationClaim=null; row.continuingOwner=null; row.inputCaptureInverse=null;
      }
    }
  }

  // Open a child level out of `sourceRow` (null for the root).
  open(item, sourceRow) {
    if (this.palmPush || this.controls.held) return;
    const level = this.buildLevel(item, this.active + 1);
    // Start the child inside the row it comes out of, and close back into it.
    if (sourceRow) {
      const parent = this.levels.at(-1);
      const p = sourceRow.position, c = parent.cur;
      const k = (sourceRow.w / level.size.W) * c.sx;
      level.from = {
        x: p.x * c.sx, y: c.y + p.y * c.sy, z: c.z + p.z,
        // Uniform scale, so text is never squashed while it grows out of the row.
        sx: k, sy: k, opacity: 0, dim: 0, back: 0,
      };
    }
    level.cur = { ...(level.from ?? { x: 0, y: 0, z: 0, sx: 1, sy: 1, opacity: 1, dim: 0, back: 0 }) };
    level.vel = Object.fromEntries(PACKAGING_KEYS.map(k => [k, 0]));
    const index = this.stack.push(level);
    this.add(level.group);
    this.retarget();
    // Reduced motion: the child doesn't grow out of its row; it fades in
    // where it belongs.
    if (sourceRow && this.reduced) level.cur = { ...level.to, opacity: 0 };
    if (sourceRow) this.dispatchEvent({ type: 'open', level: index, item });
  }

  // Go back so that `toLevel` is in front again.
  back(toLevel = this.active - 1, {preserveClaims=false} = {}) {
    if (this.palmPush || this.controls.held) return;
    if (!preserveClaims) this.cancelSelections();
    if (!this.stack.popTo(toLevel).length) return;
    this.retarget();
    this.dispatchEvent({ type: 'back', level: toLevel });
  }

  retarget() {
    this.stack.retarget(this.pose, this.mode, { reduced: this.reduced });
    if (this.mode === 'compress') for (let i = this.active - 1; i >= 0; i--) {
      const rear = this.levels[i], front = this.levels[i + 1];
      rear.to.y = front.to.y + front.size.H * front.to.sy / 2
        + rear.size.titleBand * rear.to.sy - rear.size.H * rear.to.sy / 2;
    }
    this.applyInputGates();
  }

  applyInputGates() {
    // Only the front level's rows take input; receded panels act as "back".
    for (const l of this.stack.all) {
      const owner = this.controls.held?.handle;
      l.rows.forEach(r => {
        const continuing=!l.rowsEnabled && !l.closing && this.levels.includes(l) && r.press.pressed && r.navigationClaim?.parent===l;
        r.enabled=(l.rowsEnabled || continuing) && !this.palmPush && !owner;
        r.continuingOwner=continuing && r.enabled ? r.pressOwner : null;
        r.inputCaptureInverse=r.continuingOwner ? r.navigationClaim.inverse : null;
      });
      if (l.closeButton) {
        const button = l.closeButton;
        const available = l.rowsEnabled && !this.palmPush && !owner;
        if (button.enabled && !available) {
          button.probes = [];
          button.updatePress(0);
        }
        if (!button.press.pressed) button.inputCaptureInverse = null;
        button.enabled = available;
        button.visible = l.rowsEnabled && l.group.visible;
      }
      l.panel.enabled = l.panelEnabled && !l.closing && !this.palmPush && !owner;
      [l.surface, ...l.corners].forEach(h => { h.enabled = l === this.levels.at(-1) && !l.closing && !this.palmPush && (!owner || owner === h); });
    }
  }

  update(dt) {
    const reduced = this.reduced;
    this.inputEpoch=(this.inputEpoch ?? 0)+1;
    this.pendingSelections=[];
    this.controls.update();
    const opacityTarget = this.controls.held ? DEFAULTS.windowManipulation.heldOpacity : 1;
    this.manipulationOpacity = (this.manipulationOpacity ?? 1) + (opacityTarget - (this.manipulationOpacity ?? 1)) * (1 - Math.exp(-dt / .08));
    this.applyInputGates();
    this.updatePalm(dt);
    if (this.palmPush || this.controls.held) this.cancelSelections();
    this.collectingSelections=true;
    for (const l of this.stack.all) {
      l.closeButton?.update(dt);
      l.panel.update(dt);
      // A child may be grabbed while it is still emerging from its parent.
      // Preserve capture; bound only the backward bend by actual clearance.
      const worldZ=Math.abs(this.getWorldScale(new THREE.Vector3()).z);
      l.surface.bendClearanceWorld=Math.max(0,Math.min(Infinity,...this.levels.filter(rear=>rear.depth<l.depth).map(rear=>{
        const raisedRow=Math.max(0,...rear.rows.map(row=>row.bulge));
        return (l.cur.z-rear.cur.z-(rear.panel.t+raisedRow)*Math.min(rear.cur.sx,rear.cur.sy))*worldZ-.00025;
      })));
      [l.surface, ...l.corners].forEach(h => h.update(dt));
      const contact = this.palmPush?.level === l ? 0.4 + 0.6 * Math.min(1, this.palmPush.depth / DEFAULTS.handInput.palmCloseTravel) : 0;
      if (contact) { l.palmGlow = contact; l.palmGlowHold = 0; }
      else if (l.palmGlowHold > 0) {
        l.palmGlow = 1;
        l.palmGlowHold = Math.max(0, l.palmGlowHold - dt);
      } else l.palmGlow = (l.palmGlow ?? 0) * Math.exp(-dt / DEFAULTS.look.palmGlow.recovery);
      l.panel.skin.uniforms.uContactGlow.value = l.palmGlow;
      l.rows.forEach(r => r.updatePress(dt));
      l.hoverGroup.update();
      l.rows.forEach(r => r.updateFeedback(dt));
      // Manipulation already cancelled actions above. Also remove the
      // outgoing row skin in this frame: its spring otherwise swells over
      // the grabbed edge for another ~0.2 s. Other groups keep their motion.
      if (this.controls.held) l.rows.forEach(r => r.clearHoverFeedback());
      l.listOpacity?.update(dt,{reduced,forceIdle:!!this.controls.held});
      const push = this.palmPush;
      const held = this.controls.held || push?.level === l ? ['x', 'y', 'z', 'sx', 'sy']
        : push?.parents.some(p => p.level === l) ? ['z'] : [];
      l.settled = stepPackagingLevel(l, this.omega, dt, reduced, held);
    }
    this.collectingSelections=false;
    this.pendingSelections.sort((a,b)=>a.started-b.started || (a.key<b.key ? -1 : a.key>b.key ? 1 : 0));
    // A leaf callback can reset/back/cancel synchronously. Drain the live
    // queue so that cancellation also invalidates its undelivered requests.
    while (this.pendingSelections.length) this.queueSelection(this.pendingSelections.shift());
    this.flushNavigation();
    this.applyInputGates();
    if (!reduced) for (const child of this.closing) {
      // Hold depth order through the visible exit. Recover ancestors once
      // the child has faded, rather than occluding it mid-dismissal.
      if (child.cur.opacity <= 0.1) continue;
      for (const { level, gap } of child.pushParents ?? []) {
        if (level.cur.z <= child.cur.z - gap) continue;
        level.cur.z = child.cur.z - gap; level.vel.z = 0; level.settled = false;
      }
    }
    for (const l of this.stack.all) {
      const c = l.cur;
      l.group.position.set(c.x, c.y, c.z);
      l.group.scale.set(c.sx, c.sy, Math.min(c.sx, c.sy));
      const M = DEFAULTS.windowManipulation, depth = Math.max(0, this.active - l.depth);
      const frontTarget = l.closing ? l.frontOpacity ?? DEFAULTS.windowPreview.frontOpacity
        : depth === 0 ? DEFAULTS.windowPreview.frontOpacity : 1;
      l.frontOpacity = (l.frontOpacity ?? frontTarget) + (frontTarget - (l.frontOpacity ?? frontTarget)) * (1 - Math.exp(-dt / .12));
      l.panel.skin.uniforms.uFrontOpacity.value = l.frontOpacity;
      // vFront identifies a mesh face, not the foremost window. Keep rear
      // surfaces on their existing alpha/depth path through stack motion.
      if(l.listOpacity)l.panel.skin.uniforms.uListStateMix.value=1-clamp(c.back,0,1);
      const opacityTarget = depth > 1 ? M.olderOpacity : M.rearOpacity;
      l.rearOpacity = (l.rearOpacity ?? opacityTarget) + (opacityTarget - (l.rearOpacity ?? opacityTarget)) * (1 - Math.exp(-dt / .12));
      setGroupOpacity(l.group, clamp(c.opacity, 0, 1), clamp(c.dim, 0, 1), clamp(c.back, 0, 1),
        l.rearOpacity, { fullRearContent: true, manipulationOpacity: this.manipulationOpacity });
      if (l.closeButton) l.closeButton.visible = l.rowsEnabled && l.group.visible;
      [...l.moves, ...l.corners].forEach(h => {
        h.visible = l === this.levels.at(-1) && !l.closing;
        h.affordance.visible = h.body.visible = h.visible && (h.hovered || !!h.grab);
      });
    }
    this.updateLight();
    // Remove levels that finished closing.
    for (const l of this.stack.sweep(l => l.settled || l.cur.opacity < 0.01)) {
      l.listOpacity?.dispose(); this.remove(l.group);
    }
  }

  // Contact shadows: each window gets one from the level in front of it and
  // one from its lifted row lens, so the layers read as objects in space.
  updateLight() {
    const S = DEFAULTS.look.contactShadow;
    const all = this.stack.all;
    // The level in front of depth d: the open one, or one closing back into
    // it (the most visible).
    const inFront = d => all.filter(u => u.depth === d + 1).sort((a, b) => b.cur.opacity - a.cur.opacity)[0];
    all.forEach(l => {
      const m = l.panel.body.material, p = l.cur, i = l.depth;
      const next = inFront(i);
      if (next) {
        const c = next.cur;
        const k = c.sx / p.sx;
        setContactShadow(m, 0, {
          x: (c.x - p.x) / p.sx, y: (c.y - p.y) / p.sy,
          hw: next.size.W / 2 * k, hh: next.size.H / 2 * k,
          r: next.panel.r * k, gap: Math.max(0, c.z - p.z), amount: S.child * clamp(c.opacity, 0, 1),
        });
      } else setContactShadow(m, 0);
      // The levels behind it show through it: up to two, nearest first.
      for (let s = 0; s < 2; s++) {
        // Open levels keep their depth as index; a closing parent stands in
        // while its child closes too.
        const d = i - 1 - s;
        const back = this.levels[d] ?? this.closing.find(u => u.depth === d);
        if (!back) { setBehind(m, s); continue; }
        const c = back.cur, k = c.sx / p.sx;
        setBehind(m, s, {
          x: (c.x - p.x) / p.sx, y: (c.y - p.y) / p.sy,
          hw: back.size.W / 2 * k, hh: back.size.H / 2 * k, r: back.panel.r * k,
          gap: Math.max(0, p.z - c.z), scale: p.sx, amount: DEFAULTS.look.behind.amount * clamp(c.opacity, 0, 1),
        });
      }
      // The most raised rows (a bubble keeps moving after hover ends, so
      // the row being left deflates while the next one inflates).
      const ranked = l.rows.filter(r => raised(r) > 0.001).sort((a, b) => raised(b) - raised(a));
      const lifted = ranked[0];
      if (lifted?.emboss) {
        // Emboss: the window itself swells under the row (no lens, no shadow).
        // Corners concentric with the window's (window radius minus the row
        // inset), so the bubble follows the window's shape.
        driveBubbles(m, l.rows);
        setContactShadow(m, 1);
      } else if (lifted) {
        setContactShadow(m, 1, {
          x: lifted.position.x, y: lifted.position.y, hw: lifted.w / 2, hh: lifted.h / 2, r: lifted.r,
          gap: lifted.lift * lifted.hover + lifted.t, amount: S.lens * lifted.hover,
        });
        for(let i=0;i<m.uniforms.uBulgeParam.value.length;i++) setBulge(m,i);
      } else { setContactShadow(m, 1); for(let i=0;i<m.uniforms.uBulgeParam.value.length;i++) setBulge(m,i); }
      // Hairlines next to a lifted row step aside, as in visionOS lists.
      for (const line of l.separators) {
        const j = line.userData.between;
        const lift = r => r ? (r.emboss ? clamp(Math.abs(r.bulge) / r.lift, 0, 1) : r.hover) : 0;
        const near = Math.max(lift(l.rows[j - 1]), lift(l.rows[j]));
        line.material.opacity = DEFAULTS.look.separator * (1 - near) * clamp(p.opacity, 0, 1) * (1 - p.dim) * clamp(1 - p.back * 3, 0, 1);
      }
    });
  }
}

