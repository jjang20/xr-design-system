import * as THREE from 'three';
import { Text } from 'troika-three-text';
import { Interactable, markComponent } from '../../src/core/Interactable.js';
import { DEFAULTS } from '../../src/core/defaults.js';
import { makeIcon, makeText, roundedRectShape } from '../../src/core/look.js';
import { PlanarAction } from '../comparison/PlanarAction.js';
import { PlanarSlider } from '../comparison/PlanarSlider.js';

export const surface = 0x303034;
const control = 0x384352;

export function plate(w, h, r, color = surface) {
  return new THREE.Mesh(new THREE.ShapeGeometry(roundedRectShape(w, h, r)),
    new THREE.MeshBasicMaterial({ color, toneMapped: false }));
}

// Keep the existing planar press model and shared row typography. Draw the
// catalog glyph directly on the face, without the Contour glass icon bead.
export class FlatAction extends PlanarAction {
  constructor(T, options) {
    super(T, options);
    this.idleColor = options.color ?? (options.primary ? 0x235cb4 : control);
    this.plane.material.toneMapped = false;
    this.plane.material.color.setHex(this.disabled ? surface : this.idleColor);
  }
  buildContent(options, dmm) {
    if (options.layout !== 'row' || !options.icon) return super.buildContent(options, dmm);
    super.buildContent({ ...options, icon: undefined }, dmm);
    const inset = dmm(DEFAULTS.badge + DEFAULTS.badgeGap);
    const icon = makeIcon(options.icon, dmm(DEFAULTS.badgeGlyph), { opacity: this.disabled ? .4 : 1 });
    icon.position.set(this.labelX + dmm(DEFAULTS.badge / 2), 0, .0004);
    this.face.add(icon);
    this.labelX += inset;
    for (const child of this.face.children) if (child instanceof Text) child.position.x += inset;
  }
  updateFeedback(dt) {
    super.updateFeedback(dt);
    if (!this.disabled && !this.hovered && !this.press.pressed) this.plane.material.color.setHex(this.idleColor);
  }
}

// Flat room controls use the dark Horizon surface and neutral interaction ramp.
// The named-mode app bar continues to use its own FlatAction treatment.
export class HorizonAction extends FlatAction {
  constructor(T, options) {
    super(T, options);
    this.idleColor = options.color ?? 0x454549;
    this.hoverColor = options.hoverColor ?? 0x5a5a60;
    this.pressColor = options.pressColor ?? 0x707077;
    this.plane.material.color.setHex(this.disabled ? surface : this.idleColor);
  }

  buildContent(options, dmm) {
    if (options.layout !== 'row') return super.buildContent(options, dmm);
    const pad = dmm(10), badge = dmm(31), x = -this.w / 2 + pad;
    const chip = plate(badge, badge, dmm(9), options.badgeColor ?? 0x48484e);
    chip.position.set(x + badge / 2, 0, .0002);
    const icon = makeIcon(options.icon, dmm(21), {opacity: this.disabled ? .4 : 1});
    icon.position.set(chip.position.x, 0, .00045);
    const labelX = x + badge + dmm(9);
    const label = this.label = makeText(options.label, {
      size: dmm(14), weight: 600, anchorX: 'left', opacity: this.disabled ? .45 : 1
    });
    label.position.set(labelX, options.sublabel ? dmm(6.5) : 0, .00045);
    this.face.add(chip, icon, label);
    if (options.sublabel) {
      const detail = makeText(options.sublabel, {size: dmm(10.5), anchorX: 'left',
        color: this.disabled ? 0x929297 : 0xc6c6cc});
      detail.position.set(labelX, -dmm(8.5), .00045);
      this.face.add(detail);
    }
    if (options.accessory === 'chevron') {
      const arrow = makeIcon('chevron-right', dmm(13), {color: 0xbabac1});
      arrow.position.set(this.w / 2 - pad - dmm(5), 0, .00045);
      this.face.add(arrow);
    }
  }

  updateFeedback(dt) {
    super.updateFeedback(dt);
    this.plane.material.color.setHex(this.disabled ? surface : this.press.pressed ? this.pressColor
      : this.hovered ? this.hoverColor : this.idleColor);
  }
}

export class FlatGrip extends Interactable {
  constructor(w, h, horizontal = true, corner = 0) {
    super();
    this.w = w;
    this.h = h;
    this.frontZ = 0;
    this.trackedPinch = true;
    // Invisible geometry remains the full original acquisition area. Only
    // white strokes render; hover and grab never reveal a filled pad.
    this.pad = plate(w, h, Math.min(w, h) * .4);
    this.pad.material.visible = false;
    this.pad.material.depthWrite = false;
    const stroke = Math.min(.0015, Math.min(w, h) * .08);
    this.mark = plate(horizontal ? w * .58 : stroke, horizontal ? stroke : h * .58, stroke / 2, 0xffffff);
    this.mark.position.z = .0003;
    this.add(this.pad, this.mark);
    if (corner) {
      this.mark.position.x = corner * w * .22;
      const foot = plate(w * .44, stroke, stroke / 2, 0xffffff);
      foot.position.set(0, -h * .29, .0003);
      this.add(foot);
    }
    this.hitMeshes = [this.pad];
  }
  inside(p) { return Math.abs(p.x) <= this.w / 2 && Math.abs(p.y) <= this.h / 2; }
  faceDistance(p, radius = 0) {
    if (!this.inside(p)) return Infinity;
    return Math.max(0, Math.abs(p.z * this.getWorldScale(new THREE.Vector3()).z) - radius);
  }
  pinchDistance(p, radius) { return this.faceDistance(p, radius); }
  pokeDistance(p) { return this.faceDistance(p); }
  update() { this.consumeProbes(); }
}

export class FlatToolbar extends THREE.Group {
  constructor(T, {tools, distance}) {
    super();
    markComponent(this);
    const dmm = v => v * T.effectiveDistance(distance) / 1000;
    this.buttons = tools.map(tool => new HorizonAction(T, { ...tool, distance, thickness: 'thin',
      color: tool.primary ? 0xe9e9ee : surface, hoverColor: tool.primary ? 0xf4f4f7 : 0x55555c,
      pressColor: tool.primary ? 0xcacacf : 0x707079 }));
    const primary = this.buttons.find((_, i) => tools[i].primary);
    if (primary?.label) primary.label.color = 0x222228;
    primary?.icon?.material.color.setHex(0x222228);
    const pad = dmm(6), gap = dmm(5);
    const w = this.buttons.reduce((n, b) => n + b.w, 2 * pad) + (tools.length - 1) * gap;
    const h = this.buttons[0].h + 2 * pad;
    this.add(plate(w, h, h / 2));
    let x = -w / 2 + pad;
    this.buttons.forEach((b, index) => {
      b.position.set(x + b.w / 2, 0, .0004);
      this.add(b);
      x += b.w + gap;
      b.addEventListener('select', () => this.dispatchEvent({ type: 'select', index, tool: tools[index] }));
    });
  }
  update(dt) { for (const b of this.buttons) b.update(dt); }
}

// A continuous control: the entire capsule acquires, the percentage is a
// readout only. Input ownership and loss come from the shared planar slider.
export class FlatLamp extends PlanarSlider {
  constructor(T, options) {
    super(T, {...options, height: .046, thumbRadius: .012, endPadding: .018});
    this.track.material.visible = false; // retain the generous ray hit geometry
    this.track.material.depthWrite = false;
    this.shell = plate(this.trackWidth, this.height, this.height / 2, surface);
    this.shell.position.z = -.0003;
    this.line.material.toneMapped = false;
    this.line.material.color.setHex(0x85858c);
    this.fill = new THREE.Mesh(new THREE.PlaneGeometry(this.width, .003),
      new THREE.MeshBasicMaterial({color: 0xf3f3f6, toneMapped: false}));
    this.fill.position.z = .0012;
    this.thumb.material.toneMapped = false;
    const sun = makeIcon(options.icon, .0175, {color: 0x242428});
    sun.position.z = .0003;
    this.thumb.add(sun);

    const caption = plate(.09, .023, .0115, surface);
    caption.position.set(-this.trackWidth / 2 + .045, .039, 0);
    const name = makeText(options.label, {size: .0105, weight: 600, anchorX: 'left'});
    name.position.set(-.036, 0, .0005);
    this.readout = makeText('', {size: .0105, anchorX: 'right', color: 0xe5e5ec});
    this.readout.position.set(.036, 0, .0005);
    caption.add(name, this.readout);
    this.add(this.shell, this.fill, caption);
    this.updateReadout();
  }

  updateReadout() {
    this.fill.scale.x = this.value;
    this.fill.position.x = (this.value - 1) * this.width / 2;
    const label = Math.round(this.value * 100) + '%';
    if (this.readout.text !== label) { this.readout.text = label; this.readout.sync(); }
  }

  setValue(value, options) {
    super.setValue(value, options);
    // The base constructor initializes the value before creating the readout.
    if (this.fill) this.updateReadout();
  }

  update() {
    super.update();
    this.shell.material.color.setHex(this.grab ? 0x57575c : this.hovered ? 0x45454b : surface);
    this.thumb.material.color.setHex(this.grab ? 0xffffff : 0xf5f5f7);
  }
}
