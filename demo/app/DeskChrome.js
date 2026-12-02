import * as THREE from 'three';
import { FlatAction, plate } from '../study/FlatControls.js';
import { markComponent } from '../../src/core/Interactable.js';
import { makeText } from '../../src/core/look.js';

// App chrome for the desk place, shown only in an AR session whose anchors
// support is not already refused. Same FlatAction targets as the mode bar.
// The marker is a prototype affordance (placeholder visual), not a DS part.
export class DeskChrome extends THREE.Group {
  constructor(T, command) {
    super();
    markComponent(this);
    this.name = 'Desk chrome';
    // Fits between the mode bar and the default Catalog top: one button row
    // and one status line (messages are kept to one line, ~55 characters).
    this.add(plate(.32, .07, .012, 0x222933));
    const actions = [['Set desk', 'register'], ['Open on desk', 'open'], ['Forget desk', 'forget']];
    this.buttons = actions.map(([label, action], i) => {
      const button = new FlatAction(T, { label, width: 140, height: 64, distance: .65 });
      button.name = label;
      button.position.set((i - 1) * .102, .0085, .001);
      button.addEventListener('select', () => {
        const cancel = i === 0 && this.cancelMode;
        command(cancel ? { action: 'cancel', place: 'desk' }
          : action === 'open' ? { action, target: 'catalog', place: 'desk' } : { action, place: 'desk' });
      });
      this.add(button);
      return button;
    });
    this.statusText = makeText('', { size: .0095, maxWidth: .30, color: 0xdfe4ea });
    this.statusText.whiteSpace = 'normal';
    this.statusText.position.set(0, -.0225, .002);
    this.add(this.statusText);
    this.cancelMode = false;
    this.markers = [0, 1].map(() => { const m = makeMarker(); m.visible = false; return m; });
  }
  // The marker lives in the world, not in head-locked chrome.
  attachMarkers(scene) { for (const m of this.markers) scene.add(m); }
  setStatus(status) {
    this.statusText.text = status.text ?? ''; // troika syncs on render
    const cancel = status.cancellable ?? ['marking', 'saving', 'searching', 'lost'].includes(status.state);
    // Open and Forget cannot run during a setup; they are disabled, not refused.
    for (const b of this.buttons.slice(1)) b.disabled = !!status.busy;
    if (cancel !== this.cancelMode) {
      this.cancelMode = cancel;
      const label = this.buttons[0].label;
      if (label) label.text = cancel ? 'Cancel' : 'Set desk';
      this.buttons[0].name = cancel ? 'Cancel desk' : 'Set desk';
    }
  }
  setMarkers(points, rotation) {
    this.markers.forEach((marker, i) => {
      const point = points[i]?.point;
      marker.visible = !!point;
      if (point) { marker.position.copy(point); marker.quaternion.copy(rotation); marker.updateMatrixWorld(true); }
    });
  }
  place(bar) {
    this.position.set(0, -.077, 0).applyQuaternion(bar.quaternion).add(bar.position);
    this.quaternion.copy(bar.quaternion);
    this.updateMatrixWorld(true);
  }
  update(dt) { for (const button of this.buttons) button.update(dt); }
  cancel() {
    for (const b of this.buttons) { b.probes = []; b.updatePress(0); b.clearHoverFeedback(); }
  }
  dispose() { for (const m of this.markers) { m.removeFromParent(); m.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); } }
}

// Flat ring on the marked point, a centre dot and a short tick along the
// facing direction used for the anchor's local frame.
function makeMarker() {
  const group = new THREE.Group();
  group.name = 'Desk marker';
  const material = color => new THREE.MeshBasicMaterial({ color, toneMapped: false, depthTest: false, transparent: true, opacity: .95, side: THREE.DoubleSide });
  // A dark halo keeps the white ring legible on bright desk surfaces.
  const halo = new THREE.Mesh(new THREE.CircleGeometry(.0155, 40), Object.assign(material(0x10151c), { opacity: .55 }));
  const ring = new THREE.Mesh(new THREE.RingGeometry(.009, .012, 40), material(0xffffff));
  const dot = new THREE.Mesh(new THREE.CircleGeometry(.0025, 20), material(0x4c8dff));
  const tick = new THREE.Mesh(new THREE.PlaneGeometry(.003, .014), material(0x4c8dff));
  [halo, ring, dot, tick].forEach((m, i) => { m.rotation.x = -Math.PI / 2; m.renderOrder = 10 + i; group.add(m); });
  tick.position.z = -.019;
  return group;
}
