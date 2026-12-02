import { GyroAim, quaternionFromOrientation } from './orientation.js';
import { PHONE_PROTOCOL } from './protocol.js';

// Phone side of the R1 pointer. DOM-free so tests can drive real gestures.
// Touch: one primary contact; CSS pixel deltas over the pad's short side,
// right/up positive. Only a short, nearly still contact is a tap; moving and
// lifting just ends the move. Experimental limits, tuned on devices later.
export const TAP_SLOP_PX = 10, TAP_MS = 350;

export class PhoneClient {
  constructor({ send, now = () => performance.now(), onStatus = () => {} }) {
    Object.assign(this, { send, now, onStatus });
    this.gyro = new GyroAim(); this.pad = { w: 1, h: 1 };
    this.reset();
    this.gyroOn = false; this.needRecenter = false; this.samples = 0;
  }
  reset() {
    this.epoch = 0; this.seq = 0; this.nonce = null; this.paired = false;
    this.touch = [0, 0]; this.gyroAim = null; this.g = 0; this.contact = null;
  }
  join(code) { this.send({ t: 'join', v: PHONE_PROTOCOL, code }); }
  message(m) {
    if (m.t === 'paired') {
      this.reset(); this.paired = true; this.epoch = m.epoch;
      this.gyro.recenter(); this.onStatus({ state: 'paired', epoch: m.epoch });
    } else if (m.t === 'ch' && this.paired && m.epoch === this.epoch && typeof m.n === 'string') {
      const first = !this.nonce; this.nonce = m.n;
      if (Number.isInteger(m.vg)) this.viewGen = m.vg; // the Quest scene a new contact belongs to
      if (first) this.state(false); // a neutral sample arms the Quest side
    } else if (m.t === 'ended') { this.paired = false; this.nonce = null; this.onStatus({ state: 'ended', reason: m.reason }); }
    else if (m.t === 'error') this.onStatus({ state: 'error', error: m.error, left: m.left });
  }
  packet(t, extra = {}) {
    if (!this.paired || !this.nonce) return false;
    if (['down', 'up', 'cancel'].includes(t)) extra = { vg: this.viewGen ?? 0, ...extra };
    this.send({ t, epoch: this.epoch, seq: ++this.seq, ch: this.nonce, ...extra });
    return true;
  }
  aim() { return { touch: [...this.touch], gyro: this.gyroOn && !this.needRecenter && this.gyroAim ? [...this.gyroAim] : null }; }
  state(contact = !!this.contact) { return this.packet('state', { ...this.aim(), contact }); }
  heartbeat() { return this.packet('hb'); }

  setPad(w, h) { this.pad = { w: Math.max(1, w), h: Math.max(1, h) }; }
  pointerDown(id, x, y) {
    if (this.contact) { this.contact.candidate = false; this.contact.extra = true; return; } // second finger
    this.contact = { id, x, y, x0: x, y0: y, t0: this.now(), candidate: true, aim: this.aim(), vg: this.viewGen ?? 0 };
    this.state(true);
  }
  pointerMove(id, x, y) {
    const c = this.contact;
    if (!c || c.id !== id) return;
    const unit = Math.min(this.pad.w, this.pad.h);
    this.touch[0] += (x - c.x) / unit; this.touch[1] -= (y - c.y) / unit;
    c.x = x; c.y = y;
    if (Math.hypot(x - c.x0, y - c.y0) > TAP_SLOP_PX) c.candidate = false;
    this.state(true);
  }
  pointerUp(id, x, y) {
    const c = this.contact;
    if (!c || c.id !== id) return;
    this.pointerMove(id, x, y);
    this.contact = null;
    if (c.candidate && !c.extra && this.now() - c.t0 <= TAP_MS) {
      const g = ++this.g; // the target is the one aimed when the finger landed
      this.packet('down', { g, vg: c.vg, ...c.aim }); this.packet('up', { g, vg: c.vg, ...c.aim });
    }
    this.state(false);
  }
  pointerCancel(id) {
    if (!this.contact || this.contact.id !== id) return;
    this.contact = null; this.state(false);
  }

  orientation(alpha, beta, gamma, screenAngle = 0) {
    const q = quaternionFromOrientation(alpha, beta, gamma);
    if (!q) return false;
    this.samples++;
    this.gyroAim = this.gyro.sample(q, screenAngle);
    if (this.gyroOn && !this.needRecenter) this.state();
    return true;
  }
  setGyro(on) { this.gyroOn = on; if (on) { this.gyro.reset(); this.gyroAim = null; this.needRecenter = false; } this.recenter(); }
  // New baseline: the cursor returns to straight ahead of the headset.
  recenter() {
    this.gyro.recenter(); this.gyroAim = this.gyro.base ? [0, 0] : null;
    this.touch = [0, 0]; this.needRecenter = false;
    if (this.contact) this.contact.candidate = false;
    return this.packet('recenter', this.aim());
  }
  // Page hidden, screen rotated: rotation waits for a new Recenter.
  suspend() { this.contact = null; this.needRecenter = true; this.state(false); } // gyro: null until Recenter
}
