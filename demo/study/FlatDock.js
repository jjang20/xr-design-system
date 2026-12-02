import * as THREE from 'three';
import {Interactable, markComponent} from '../../src/core/Interactable.js';
import {DockRail} from '../../src/core/DockRail.js';
import {DEFAULTS} from '../../src/core/defaults.js';
import {makeText, roundedRectShape} from '../../src/core/look.js';
import {HorizonAction, FlatGrip, plate, surface} from './FlatControls.js';
import {appArtwork} from './NavigatorArt.js';
import {disposeTree} from './resources.js';

// Study-only drawer. The bar retains placement/size manipulation. The menu is
// a separate, world-fixed spatial component, attached only while open.
export class FlatDock extends THREE.Group {
  constructor(T, {apps}) {
    super();
    markComponent(this);
    this.T = T;
    this.size = 1;
    this.opened = false;
    this.rowWidth = .142;
    this.bar = plate(this.rowWidth, .042, .021, 0x343439);
    this.bar.position.z = -.002;
    this.add(this.bar);
    this.appsButton = new HorizonAction(T, {label: 'Apps', width: 208, height: 66, shape: 'capsule',
      color: 0x343439, distance: .5, thickness: 'thin'});
    const button = this.appsButton;
    button.label.position.x = button.h * .27;
    button.label.fontSize = button.h * .32;
    button.label.sync();
    this.libraryDisc = plate(button.h * .80, button.h * .80, button.h * .40, 0xe8e7ef);
    this.libraryDisc.position.set(-button.w * .25, 0, .0005);
    const dot = button.h * .11;
    const colors = [0x9c55cb,0xd674ac,0xf5b05c,0x7664e0,0x5077e2,0x559ce1,0x408fcb,0x39aeaa,0x45aa7c];
    colors.forEach((color, i) => {
      const square = plate(dot, dot, dot * .28, color);
      square.position.set((i % 3 - 1) * dot * 1.28, (1 - Math.floor(i / 3)) * dot * 1.28, .0001);
      this.libraryDisc.add(square);
    });
    button.face.add(this.libraryDisc);
    this.appsButton.addEventListener('select', () => this.opened ? this.close() : this.open());
    this.add(this.appsButton);
    this.ends = [-1, 1].map(sign => {
      const h = new FlatGrip(.025, .045, false);
      h.userData.sign = sign;
      this.add(h);
      return h;
    });
    this.handle = new FlatGrip(.065, .022);
    this.handle.position.y = -.047;
    this.add(this.handle);
    // Within the existing rail limits, but discoverable in the initial view.
    this.rail = new DockRail(this.handle, {radius: .5, height: -.20, handleDrop: .047});

    this.menu = markComponent(new THREE.Group());
    this.menu.visible = false;
    const background = plate(.392, .32, .02);
    background.material.visible = false; // modal input shield; the room is visible between tiles
    background.material.depthWrite = false;
    const shield = this.shield = new Interactable();
    shield.hitMeshes = [background];
    shield.add(background);
    shield.pokeDistance = p => Math.abs(p.x) <= .196 && Math.abs(p.y) <= .16 ? Math.abs(p.z) : Infinity;
    this.menu.add(shield);
    const heading = this.heading = makeText('Apps', {size: .016, weight: 700, anchorX: 'left'});
    heading.position.set(-.173, .111, .001);
    this.menu.add(heading);
    this.closeButton = new HorizonAction(T, {label: 'Close', shape: 'capsule', color: surface, width: 95, height: 46, distance: .5, thickness: 'thin'});
    this.closeButton.position.set(.151, .111, .0004);
    this.closeButton.addEventListener('select', () => this.close());
    this.menu.add(this.closeButton);
    // Fixed world spacing, independent of tile art and label size. Header
    // controls flank the top row so spreading the rows leaves the bar clear.
    const pitchX = .112, pitchY = .096;
    const centres = [[-.5,1],[.5,1],[-1,0],[0,0],[1,0],[-.5,-1],[.5,-1]];
    this.icons = apps.map((app, i) => {
      const b = new HorizonAction(T, {width: 100, height: 156, radius: 12, distance: .5,
        color: app.color, hoverColor: 0xebedf6, pressColor: 0xffffff, thickness: 'thin'});
      // One target includes both the illustration and the attached name.
      // Only the square frame is drawn when the target receives feedback.
      const artY = (b.h - b.w) / 2;
      b.plane.visible = false;
      const frame = new THREE.Mesh(new THREE.ShapeGeometry(roundedRectShape(b.w, b.w, b.w * .235)), b.plane.material);
      frame.position.set(0, artY, .0002);
      b.face.add(frame);
      const art = appArtwork(app.icon, b.w * .96);
      art.position.set(0, artY, .0005);
      b.face.add(art);
      const caption = b.caption = makeText(app.label, {size: .0098, weight: 600});
      caption.outlineColor = 0x14141a;
      caption.outlineWidth = .00018;
      caption.outlineBlur = .0009;
      caption.outlineOpacity = .92;
      caption.position.set(0, artY - b.w / 2 - .0145, b.t + .0005);
      b.add(caption);
      b.position.set(centres[i][0] * pitchX, centres[i][1] * pitchY - artY, .0004);
      b.app = app;
      b.addEventListener('select', () => {
        if (!this.opened) return;
        this.dispatchEvent({type: 'select', app});
        this.close();
      });
      this.menu.add(b);
      return b;
    });
    this.setMenuEnabled(false);
    this.layout();
  }

  setMenuEnabled(enabled) {
    for (const item of [this.shield, this.closeButton, ...this.icons]) {
      item.enabled = enabled;
      item.probes = [];
      item.press?.update(0, null, false);
      item.clearHoverFeedback?.();
    }
  }

  open() {
    if (this.opened || !this.head || !this.parent || this.disposed) return;
    const origin = this.head.getWorldPosition(new THREE.Vector3());
    const orientation = this.head.getWorldQuaternion(new THREE.Quaternion());
    const centre = new THREE.Vector3(0, .043, -.52).applyQuaternion(orientation).add(origin);
    this.parent.add(this.menu);
    this.parent.updateWorldMatrix(true, false);
    this.menu.position.copy(this.parent.worldToLocal(centre));
    this.menu.quaternion.copy(this.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(orientation));
    this.menu.visible = this.opened = true;
    this.appsButton.idleColor = 0x56565c;
    this.libraryDisc.material.color.setHex(0xffffff);
    this.setMenuEnabled(true);
    this.menu.updateMatrixWorld(true);
    this.dispatchEvent({type: 'menu', open: true});
  }

  close() {
    if (!this.opened) return;
    this.opened = this.menu.visible = false;
    this.setMenuEnabled(false);
    this.appsButton.idleColor = 0x343439;
    this.libraryDisc.material.color.setHex(0xe8e7ef);
    this.menu.removeFromParent();
    this.dispatchEvent({type: 'menu', open: false});
  }

  layout() {
    this.bar.scale.x = this.size;
    for (const h of this.ends) h.position.x = h.userData.sign * (this.rowWidth * this.size / 2 + .018);
    this.menu.scale.setScalar(this.size);
  }

  resetPlacement() {
    this.close();
    this.rail.reset();
    this.held = null;
    this.traverse(o => {
      if (o.isInteractable) { o.probes = []; o.grab = null; o.press?.update(0, null, false); }
    });
  }

  update(dt, head) {
    this.head = head;
    const placing = this.rail.update(head, dt);
    const offset = this.rail.position.clone().sub(this.rail.anchor);
    this.position.copy(this.rail.position);
    this.rotation.set(Math.atan2(offset.y, Math.hypot(offset.x, offset.z)), Math.atan2(-offset.x, -offset.z), 0);
    this.updateMatrixWorld(true);
    const down = p => p.kind === 'poke' ? p.pinch : p.pressed && p.captured;
    let h = this.held?.handle, p = h?.probes.find(p => p.id === this.held.id);
    if (!this.held && !placing) for (const end of this.ends) {
      p = end.probes.find(p => down(p) && (p.kind === 'ray' || end.faceDistance(p.point, p.radius) <= DEFAULTS.dockRail.handleReach));
      if (p) { h = end; break; }
    }
    if (!p || !down(p)) {
      if (this.held) this.held.handle.grab = null;
      this.held = null;
    } else {
      const point = this.worldToLocal(h.localToWorld(p.point.clone()));
      if (!this.held) this.held = {id: p.id, handle: h, x: point.x, size: this.size};
      h.grab = this.held;
      this.size = THREE.MathUtils.clamp(this.held.size + 2 * (point.x - this.held.x) * h.userData.sign / this.rowWidth,
        DEFAULTS.look.dockPlate.minSize, DEFAULTS.look.dockPlate.maxSize);
    }
    this.layout();
    if (placing || this.held) this.appsButton.probes = [];
    this.appsButton.update(dt);
    if (this.opened) {
      this.shield.consumeProbes();
      this.closeButton.update(dt);
      for (const b of this.icons) { if (!this.opened) break; b.update(dt); }
    }
    for (const grip of [...this.ends, this.handle]) grip.update(dt);
  }

  dispose() {
    if (this.disposed) return;
    this.close();
    this.disposed = true;
    disposeTree(this.menu);
  }
}
