import * as THREE from 'three';
import { PHONE_PROTOCOL, RELAY_PATH, CHALLENGE_EVERY_MS, LEASE_MS, validPhonePacket } from '../phone/protocol.js';

// R1 · app-only phone pointer. A paired phone supplies a relative aim (touch
// offset and/or gyro delta since its recenter) and ordered tap edges. The
// Quest owns the ray: origin at the current viewer, direction from a base
// taken at the viewer's forward at pairing/recenter. Presses go through the
// same InputSystem.rayStep, hit meshes, capture and component actions as
// controller rays. Experimental values below are for device comparison.
export const PHONE_ID = 'phone';
export const TOUCH_GAIN = .8;     // rad per pad short side (experimental)
const PITCH_LIMIT = 1.3, CURSOR_DEPTH = 1.5;

const finiteAim = a => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite);
const owner = item => item.grab?.id ?? (item.press?.pressed ? item.pressOwner : null);

export class PhonePointer extends THREE.EventDispatcher {
  constructor({ input, adapter, tick, scene, now = () => performance.now(), nonce = () => Math.random().toString(36).slice(2, 10), createSocket }) {
    super();
    Object.assign(this, { input, adapter, tick, now, nonce });
    this.createSocket = createSocket ?? (url => new WebSocket(url));
    this.source = { id: PHONE_ID, state: {} };
    this.socket = null; this.status = { state: 'off' };
    this.resetLink();
    this.counts = { accepted: 0, dropped: {}, taps: 0, cancels: {} };
    this.cursor = makeCursor(); this.cursor.visible = false;
    scene?.add(this.cursor);
    this.raycaster = new THREE.Raycaster();
  }
  resetLink() {
    this.epoch = 0; this.seq = 0; this.paired = false; this.code = null; this.codeExpires = 0;
    this.issued = new Map(); this.lastChallenge = -Infinity; this.lastAccepted = -Infinity;
    this.aim = { touch: [0, 0], gyro: null }; this.contact = false;
    this.queue = []; this.active = null; this.ignored = new Set();
    this.gen ??= 1; this.wasLive = true;
    this.base = null; this.zero = null;
  }

  // ---- Relay link ------------------------------------------------------------
  pair(url) {
    this.unpair();
    url ??= `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${RELAY_PATH}?role=quest&v=${PHONE_PROTOCOL}`;
    const socket = this.socket = this.createSocket(url);
    this.report({ state: 'connecting' });
    socket.onmessage = event => { if (socket === this.socket) this.message(event.data); };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = null; this.cancel('relay-closed'); this.resetLink(); this.report({ state: 'off', error: 'RelayClosed' });
    };
    socket.onerror = () => {};
  }
  unpair() {
    const socket = this.socket; this.socket = null;
    if (socket) { try { socket.close(); } catch { /* already closed */ } }
    this.cancel('unpair'); this.resetLink(); this.report({ state: 'off' });
  }
  send(message) { if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(message)); }
  message(text) {
    let m; try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'room') {
      Object.assign(this, { code: m.code, codeExpires: this.now() + m.expiresIn });
      if (!this.paired) this.report({ state: 'code', code: m.code });
    } else if (m.t === 'paired') {
      // A new phone or reconnect is a new generation. Old packets are void.
      this.cancel('new-epoch');
      Object.assign(this, { epoch: m.epoch, seq: 0, paired: true, code: null, base: null, zero: null });
      this.issued.clear(); this.lastAccepted = -Infinity; this.lastChallenge = -Infinity; this.queue = []; this.ignored.clear();
      this.report({ state: 'paired', epoch: m.epoch });
    } else if (m.t === 'phone-closed' && m.epoch === this.epoch) {
      this.cancel('phone-closed'); this.paired = false; this.send({ t: 'newcode' });
      this.report({ state: 'code', code: null, error: 'PhoneClosed' });
    } else this.receive(m);
  }

  // Receiver-side acceptance: generation, order and a fresh echoed nonce
  // issued by this Quest within the lease (its own monotonic clock).
  receive(p) {
    const drop = why => { this.counts.dropped[why] = (this.counts.dropped[why] ?? 0) + 1; return false; };
    if (!this.paired || !validPhonePacket(p)) return drop('invalid');
    if (p.epoch !== this.epoch) return drop('epoch');
    if (p.seq <= this.seq) return drop('order');
    const issued = this.issued.get(p.ch), now = this.now();
    if (issued === undefined || now - issued > LEASE_MS) return drop('stale');
    this.seq = p.seq; this.lastAccepted = now; this.counts.accepted++;
    if (p.t === 'hb') return true;
    this.aim = { touch: p.touch, gyro: p.gyro };
    if (p.t === 'state') {
      this.contact = p.contact;
    } else if (['down', 'up', 'cancel'].includes(p.t) && p.vg !== this.gen) {
      return drop('view'); // a contact that began on an earlier scene/view
    } else this.queue.push({ t: p.t, g: p.g, vg: p.vg, aim: { touch: p.touch, gyro: p.gyro } });
    return true;
  }

  // ---- Per frame: after input.update(), before the app's update ------------
  step({ head, live, now = this.now() }) {
    if (this.socket && now - this.lastChallenge >= CHALLENGE_EVERY_MS) {
      this.challenge(now);
    }
    if (this.socket && !this.paired && this.code && now >= this.codeExpires) { this.code = null; this.send({ t: 'newcode' }); }
    if (!this.paired) { this.cursor.visible = false; return; }
    if (now - this.lastAccepted > LEASE_MS) { this.queue = []; if (this.wasLive) this.cancel('lease', { scene: true }); this.wasLive = false; this.cursor.visible = false; return; }
    if (!live || !head) { this.queue = []; if (this.wasLive) this.cancel('pose', { scene: true }); this.wasLive = false; this.cursor.visible = false; return; }
    // Back from a pose (or lease) loss: a new generation again, so a contact
    // that began while the pose was missing (cursor hidden) never commits.
    if (!this.wasLive) { this.gen++; this.queue = this.queue.filter(e => e.t === 'recenter'); this.challenge(now); }
    this.wasLive = true;
    if (!this.base) this.rebaseAt(head, this.aim);
    let fresh = true; // the caller's input.update() fed the other sources
    const sample = () => { if (!fresh) this.input.update(); fresh = false; };
    for (const edge of this.queue.splice(0)) {
      // An earlier edge in this batch can replace the scene (a tick runs the
      // app): every edge is re-checked against the generation of that moment.
      if (edge.vg !== undefined && edge.vg !== this.gen) { this.counts.dropped.view = (this.counts.dropped.view ?? 0) + 1; continue; }
      if (edge.t === 'recenter') { this.cancel('recenter'); this.rebaseAt(head, edge.aim); continue; }
      const ray = this.rayFor(head, edge.aim);
      if (edge.t === 'down') {
        if (this.active || this.ignored.has(edge.g)) continue;
        sample();
        const hit = this.hit(ray);
        if (hit && owner(hit.item) && owner(hit.item) !== PHONE_ID) { this.ignored.add(edge.g); this.countCancel('owned'); continue; }
        this.adapter?.primeRay(this.source, ray);
        this.input.rayStep(this.source, ray, true, 0, this.input.collect().items);
        this.tick(); this.active = edge.g;
      } else if (edge.t === 'up') {
        if (this.ignored.delete(edge.g) || edge.g !== this.active) continue;
        sample();
        this.input.rayStep(this.source, ray, false, 0, this.input.collect().items);
        this.tick(); this.active = null; this.counts.taps++;
      } else if (edge.t === 'cancel') {
        this.ignored.delete(edge.g);
        if (edge.g === this.active) this.cancel('phone-cancel');
      }
    }
    if (!fresh) this.input.update();
    const ray = this.rayFor(head, this.aim);
    // After a cancel, components first see a frame without the phone probe
    // (loss), never an unpressed probe that could read as a release.
    if (this.skipFeed) this.skipFeed = false;
    else this.input.rayStep(this.source, ray, this.active !== null, 0, this.input.collect().items);
    const hit = this.hit(ray);
    this.cursor.position.copy(hit?.point ?? ray.at(CURSOR_DEPTH, new THREE.Vector3()));
    this.cursor.quaternion.copy(head.getWorldQuaternion(new THREE.Quaternion()));
    this.cursor.visible = true; this.cursor.updateMatrixWorld(true);
  }

  rebaseAt(head, aim) {
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion()));
    this.base = { yaw: Math.atan2(-f.x, -f.z), pitch: Math.asin(THREE.MathUtils.clamp(f.y, -1, 1)) };
    this.zero = { touch: [...aim.touch], gyro: aim.gyro ? [...aim.gyro] : null };
  }
  // Right/up offsets: touch x gain plus gyro, relative to the recenter zero.
  offset(aim) {
    const t = aim.touch, z = this.zero;
    let right = (t[0] - z.touch[0]) * TOUCH_GAIN, up = (t[1] - z.touch[1]) * TOUCH_GAIN;
    if (finiteAim(aim.gyro)) {
      const g0 = z.gyro ?? [0, 0];
      right += aim.gyro[0] - g0[0]; up += aim.gyro[1] - g0[1];
    }
    return { right, up };
  }
  rayFor(head, aim) {
    const { right, up } = this.offset(aim);
    const yaw = this.base.yaw - right, pitch = THREE.MathUtils.clamp(this.base.pitch + up, -PITCH_LIMIT, PITCH_LIMIT);
    const dir = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    return new THREE.Ray(head.getWorldPosition(new THREE.Vector3()), dir);
  }
  hit(ray) {
    const items = this.input.collect().items.filter(i => !i.continuingOwner);
    this.raycaster.ray.copy(ray);
    const hit = this.raycaster.intersectObjects(items.flatMap(i => i.hitMeshes), false).find(h => {
      const o = h.object.userData.owner;
      return !o.acceptRayHit || o.acceptRayHit(o.worldToLocal(h.point.clone()));
    });
    return hit ? { item: hit.object.userData.owner, point: hit.point } : null;
  }

  // Drop the phone's probes and any phone-owned press/capture without a
  // release: no select, no drag commit, no push. A scene-level cancel (view
  // replacement, menu, XR change, recenter, pose or lease loss) also starts a
  // new view generation: a contact that began before it can never commit,
  // while the next fresh contact (which carries the new generation) can.
  cancel(reason, { scene = false } = {}) {
    if (scene) { this.gen++; this.queue = this.queue.filter(e => e.t === 'recenter'); if (this.socket) this.challenge(this.now()); }
    const had = this.active !== null || !!this.source.state.captured;
    this.active = null; this.source.state = {}; this.skipFeed = true;
    for (const item of this.input?.collect().items ?? []) {
      item.probes = item.probes.filter(p => p.id !== PHONE_ID);
      if (item.press?.pressed && item.pressOwner === PHONE_ID && item.consumeProbes) {
        const pending = item.consumeProbes(); item.updatePress(0); item.clearHoverFeedback?.();
        for (const p of pending) item.feed(p);
      }
    }
    if (had) this.countCancel(reason);
  }
  // A fresh nonce, with the current view generation, to the phone now.
  challenge(now) {
    const n = this.nonce(); this.issued.set(n, now); this.lastChallenge = now;
    for (const [k, t] of this.issued) if (now - t > LEASE_MS) this.issued.delete(k);
    if (this.paired) this.send({ t: 'ch', n, vg: this.gen });
  }
  countCancel(reason) { this.counts.cancels[reason] = (this.counts.cancels[reason] ?? 0) + 1; }
  report(status) { this.status = status; this.dispatchEvent({ type: 'phone', ...status }); }
  dispose() { this.unpair(); this.cursor.removeFromParent(); this.cursor.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); }
}

function makeCursor() {
  const group = new THREE.Group(); group.name = 'Phone cursor';
  const material = (color, opacity) => new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthTest: false, toneMapped: false });
  const halo = new THREE.Mesh(new THREE.CircleGeometry(.0085, 32), material(0x10151c, .5));
  const ring = new THREE.Mesh(new THREE.RingGeometry(.0045, .0065, 32), material(0xffffff, .95));
  [halo, ring].forEach((m, i) => { m.renderOrder = 20 + i; group.add(m); });
  return group;
}
