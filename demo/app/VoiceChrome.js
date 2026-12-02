import * as THREE from 'three';
import { FlatAction, plate } from '../study/FlatControls.js';
import { markComponent } from '../../src/core/Interactable.js';
import { makeText } from '../../src/core/look.js';

// R4 app chrome: one Speak button to the right of the mode bar (head-locked
// with it) and one status line. Prototype placement; same FlatAction target
// as the mode bar.
export class VoiceChrome extends THREE.Group {
  constructor(T, listen) {
    super();
    markComponent(this);
    this.name = 'Voice chrome';
    this.add(plate(.11, .072, .012, 0x222933));
    this.button = new FlatAction(T, { label: '말하기', width: 140, height: 64, distance: .65 });
    this.button.name = 'Speak';
    this.button.position.set(0, -.004, .001);
    this.button.addEventListener('select', () => listen());
    this.add(this.button);
    this.buttons = [this.button];
    this.statusText = makeText('', { size: .0085, maxWidth: .2, color: 0xdfe4ea });
    this.statusText.whiteSpace = 'normal';
    this.statusText.position.set(0, -.055, .002);
    this.add(this.statusText);
  }
  setText(text) { this.statusText.text = text ?? ''; }
  place(bar) {
    this.position.set(.225, 0, 0).applyQuaternion(bar.quaternion).add(bar.position);
    this.quaternion.copy(bar.quaternion);
    this.updateMatrixWorld(true);
  }
  update(dt) { this.button.update(dt); }
  cancel() { const b = this.button; b.probes = []; b.updatePress(0); b.clearHoverFeedback(); }
}
