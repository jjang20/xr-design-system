import * as THREE from 'three';
import { FlatAction, plate } from '../study/FlatControls.js';
import { markComponent } from '../../src/core/Interactable.js';
import { makeText } from '../../src/core/look.js';
import { VOICE_LANG, voiceLabelsFor } from './voice/index.js';

// R4 app chrome: one Speak button to the right of the mode bar (head-locked
// with it) and one status line. Prototype placement; same FlatAction target
// as the mode bar. While a question waits, the line under it says how to
// answer (press Speak again): the question first, the hint second and
// quieter, right under the button it names.
const STATUS = 0xdfe4ea, HINT = 0xb3bcc7;
export class VoiceChrome extends THREE.Group {
  constructor(T, listen, { lang = VOICE_LANG } = {}) {
    super();
    this.labels = voiceLabelsFor(lang); this.answering = false;
    markComponent(this);
    this.name = 'Voice chrome';
    this.add(plate(.11, .072, .012, 0x222933));
    this.button = new FlatAction(T, { label: voiceLabelsFor(lang).speak, width: 140, height: 64, distance: .65 });
    this.button.name = 'Speak';
    this.button.position.set(0, -.004, .001);
    this.button.addEventListener('select', () => listen());
    this.add(this.button);
    this.buttons = [this.button];
    this.statusText = makeText('', { size: .0085, maxWidth: .2, color: STATUS });
    this.statusText.whiteSpace = 'normal';
    this.statusText.position.set(0, -.055, .002);
    this.add(this.statusText);
  }
  setText(text, { answer = false } = {}) {
    const line = text ?? '';
    this.answering = !!answer && !!line;
    this.statusText.text = this.answering ? `${line}\n${this.labels.answerHint}` : line;
    this.statusText.colorRanges = this.answering ? { 0: STATUS, [line.length]: HINT } : null;
  }
  place(bar) {
    this.position.set(.225, 0, 0).applyQuaternion(bar.quaternion).add(bar.position);
    this.quaternion.copy(bar.quaternion);
    this.updateMatrixWorld(true);
  }
  update(dt) { this.button.update(dt); }
  cancel() { const b = this.button; b.probes = []; b.updatePress(0); b.clearHoverFeedback(); }
}
