import * as THREE from 'three';
import { AppInputPolicy, installAppLampRay, installShortFarTap, installClosingOcclusion } from './AppInputPolicy.js';
import { RoomPlanner } from '../study/StudySession.js';
import { HierarchyInput } from '../comparison/HierarchyInput.js';
import { FlatAction, plate } from '../study/FlatControls.js';
import { markComponent } from '../../src/core/Interactable.js';
import { makeText } from '../../src/core/look.js';
import { disposeTree } from '../study/resources.js';
import { DEFAULTS } from '../../src/core/defaults.js';
import { DeskPlace, yawOf } from './DeskPlace.js';
import { DeskChrome } from './DeskChrome.js';
import { PhonePointer } from './PhonePointer.js';
import { RowContactQA } from './RowContactQA.js';
import { AppWindowMotion } from './AppWindowMotion.js';
import { AppVoice } from './AppVoice.js';
import { VoiceChrome } from './VoiceChrome.js';

export const MODE_KEY = 'contour.room-planner.mode.v1';
const isMode = mode => mode === 'contour' || mode === 'flat';

// App chrome only: never attached to the blind study. Real Interactables use
// the same ray / direct-contact pipeline as the Room planner controls.
class ModeBar extends THREE.Group {
  constructor(T, request) {
    super();
    markComponent(this);
    this.add(plate(.32, .072, .012, 0x222933));
    this.buttons = ['Contour', 'Flat', 'Reset'].map((label, i) => {
      const button = new FlatAction(T, { label, width: 140, height: 64, distance: .65 });
      button.position.set((i - 1) * .102, -.004, .001);
      button.addEventListener('select', () => request(i === 2 ? 'reset' : label.toLowerCase()));
      this.add(button);
      return button;
    });
    this.caption = makeText('ROOM PLANNER', { size: .009 });
    this.caption.position.set(0, .027, .002);
    this.add(this.caption);
  }
  // XR-visible pairing state on the existing caption line.
  setPhone(status) {
    const tail = status.state === 'code' && status.code ? ` · PHONE CODE ${status.code}`
      : status.state === 'paired' ? ' · PHONE CONNECTED' : status.state === 'connecting' || status.state === 'code' ? ' · PHONE…' : '';
    this.caption.text = 'ROOM PLANNER' + tail;
  }
  setMode(mode) {
    this.buttons.forEach((b, i) => {
      b.idleColor = i === (mode === 'contour' ? 0 : 1) ? 0x235cb4 : 0x384352;
    });
  }
  place(head) {
    const rotation = head.getWorldQuaternion(new THREE.Quaternion());
    this.position.set(0, .33, -.80).applyQuaternion(rotation).add(head.getWorldPosition(new THREE.Vector3()));
    this.quaternion.copy(rotation);
    this.updateMatrixWorld(true);
  }
  update(dt) { for (const button of this.buttons) button.update(dt); }
  cancel() {
    for (const b of this.buttons) {
      b.probes = []; b.updatePress(0); b.clearHoverFeedback();
    }
  }
}

export class AppSession extends THREE.EventDispatcher {
  constructor({ T, scene, input, camera, setBrightness, setMenuOpen, storage, voiceLang }) {
    super();
    Object.assign(this, { T, scene, input, camera, setBrightness, setMenuOpen, storage });
    this.inputPolicy = input ? new AppInputPolicy(input) : null;
    this.viewGen = 0;
    // R3: a canvas pointercancel, or a lostpointercapture while the mouse is
    // still held (no up), is a mouse loss, not a release. Registered before
    // HierarchyInput, whose own handlers clear the mouse state.
    this.unlisten = [];
    const canvas = input?.renderer?.domElement;
    if (canvas?.addEventListener) {
      const onCancel = () => { if (input.mouse.pressed) this.motion?.noteLoss('mouse'); };
      const onLostCapture = () => { if (input.mouse.pressed && !input.mouse.upPending) this.motion?.noteLoss('mouse'); };
      canvas.addEventListener('pointercancel', onCancel); canvas.addEventListener('lostpointercapture', onLostCapture);
      this.unlisten.push(() => { canvas.removeEventListener('pointercancel', onCancel); canvas.removeEventListener('lostpointercapture', onLostCapture); });
    }
    this.shortTap = input ? installShortFarTap(input, () => this.update(0, this.currentHead),
      { frontmost: ray => this.frontmost(ray), viewGen: () => this.viewGen, suspended: () => this.suspended, isFar: s => this.isFarSource(s) }) : null;
    this.currentHead = camera;
    this.immersive = false;
    this.view = null;
    this.pending = null;
    this.bar = new ModeBar(T, action => this.request(action));
    this.bar.visible = false;
    scene.add(this.bar);
    // Desk place state is per XR session and lives outside the replaceable
    // view, so a mode switch never drops or duplicates a desk request.
    this.desk = new DeskPlace({ storage, getView: () => this.view, getSources: () => input?.xr ?? [] });
    this.deskChrome = new DeskChrome(T, command => this.command(command));
    this.deskChrome.visible = false;
    scene.add(this.deskChrome); this.deskChrome.attachMarkers(scene);
    this.desk.addEventListener('desk', ({ type, target, ...status }) => {
      this.deskChrome.setStatus({ ...status, cancellable: this.desk.cancellable, busy: this.desk.busy && this.desk.reg.state !== 'marking' });
      this.dispatchEvent({ type: 'desk', ...status });
      // Desk registration, forgetting, placement and its loss change where
      // or whether the Catalog is shown.
      this.voice?.noteChange(`desk-${status.state}`);
    });
    this.raycaster = new THREE.Raycaster();
    this.adapter = new HierarchyInput(input,
      () => [...(this.view?.buttons ?? []), ...(this.bar.visible ? this.bar.buttons : []), ...(this.deskChrome.visible ? this.deskChrome.buttons : []), ...(this.voiceChrome?.visible ? this.voiceChrome.buttons : [])],
      dt => this.update(dt, this.currentHead));
    // R1 phone pointer: its own source id and capture, the same ray pipeline.
    this.phone = input ? new PhonePointer({ input, adapter: this.adapter, scene, tick: () => this.update(0, this.currentHead) }) : null;
    this.phone?.addEventListener('phone', ({ type, target, ...status }) => {
      this.bar.setPhone(status);
      this.dispatchEvent({ type: 'phone', ...status });
    });
    // R3: Catalog window release/push/loss classification and slide (app only).
    this.motion = new AppWindowMotion({ getView: () => this.view,
      // The channel that held must still be live: a far ray needs its ray; a
      // near poke needs its fingertip or grip. The mouse is live unless a blur
      // or cancel was noted (noteLoss('mouse')); the phone while paired.
      isSourceLive: (id, kind) => {
        if (id === 'mouse') return true;
        if (id === 'phone') return !!this.phone?.paired;
        const s = input?.xr.find(x => x.id === id);
        if (!s?.connected) return false;
        if (kind === 'ray') return s.ray.visible;
        return s.handSource ? !!(s.hand.visible && s.hand.joints?.['index-finger-tip']?.visible) : s.grip.visible;
      },
      frontmostHit: ray => this.frontmost(ray) });
    // R3: a loss or a fresh press between frames reaches the window motion
    // before the next physics step.
    for (const source of input?.xr ?? []) {
      const onLoss = () => this.motion.noteLoss(source.id);
      const onStart = () => {
        if (!source.connected || !source.ray.visible) return;
        source.ray.updateMatrixWorld(true); this.scene.updateMatrixWorld(true);
        this.motion.notePress(source.id, new THREE.Ray(new THREE.Vector3().setFromMatrixPosition(source.ray.matrixWorld), new THREE.Vector3(0, 0, -1).transformDirection(source.ray.matrixWorld)));
      };
      source.ray.addEventListener('disconnected', onLoss);
      source.ray.addEventListener('selectstart', onStart);
      this.unlisten.push(() => { source.ray.removeEventListener('disconnected', onLoss); source.ray.removeEventListener('selectstart', onStart); });
    }
    let saved;
    try { saved = storage?.getItem(MODE_KEY); } catch { /* Storage is optional. */ }
    this.mode = isMode(saved) ? saved : 'contour';
    this.replace();
    // R4: voice/text commands on the same app actions (I3 module, I1 wiring).
    this.voice = new AppVoice({ app: this, ...(voiceLang ? { lang: voiceLang } : {}) }); // default: VOICE_LANG (en-US)
    this.voiceChrome = new VoiceChrome(T, () => this.voice.listen(), { lang: this.voice.lang });
    this.voiceChrome.visible = false; scene.add(this.voiceChrome);
    this.addEventListener('voice', e => { if (e.text !== null) this.voiceChrome.setText(e.text, { answer: !!e.awaitingAnswer }); });
  }
  // Commands from select callbacks are flushed after traversing the old view.
  // This avoids disposed-target callbacks acting on the replacement scene.
  request(action) {
    if (!isMode(action) && action !== 'reset') throw new Error('Unknown app action');
    if (action === this.mode) return;
    this.pending = action;
  }
  // One seam for desk requests from the 3D buttons, test commands and later
  // speech: { action: 'open', target: 'catalog', place: 'desk' }, or
  // { action: 'register' | 'forget' | 'cancel', place: 'desk' }.
  command(cmd) { return this.desk.command(cmd); }
  // The one seam for app transitions that void input already in progress:
  // pointer and hand presses, the phone, window motion and voice. Every
  // transition that changes what a command acts on, or whether it is shown,
  // comes through here, so a new transition cannot leave one of them out.
  // `reset`/`motion` keep the earlier per-transition choices; voice is always
  // included except where replace() reports it last on purpose.
  interruptInput(reason, { reset = true, motion = true, voice = true } = {}) {
    if (reset) this.input?.reset();
    this.phone?.cancel(reason, { scene: true });
    if (motion) this.motion?.cancel(reason);
    if (voice) this.voice?.noteChange(reason);
  }
  // Session hidden or viewer pose lost (once per transition): cancel every
  // in-progress press, capture and window hold without a release, and make
  // held selects release before they can press again. Paths, results and
  // the room itself are kept.
  // Each reason (hidden / pose) suspends on its own; one coming back does
  // not lift the other. While suspended no input is sampled (AppInputPolicy).
  get suspended() { return !!(this.suspension?.hidden || this.suspension?.pose); }
  resumeInput(reason) {
    if (this.suspension) this.suspension[reason === 'pose' ? 'pose' : 'hidden'] = false;
    // A new phone generation on return too: a phone contact that began
    // before or during the interruption never commits, even with no frame.
    this.interruptInput(`resume-${reason}`, { reset: false, motion: false });
    // Fully back: this resume already issued the new generation; the next
    // frame must not issue another and void fresh taps sent in between.
    if (this.phone && !this.suspended) this.phone.wasLive = true;
    this.dispatchEvent({ type: 'resume', reason });
  }
  suspendInput(reason) {
    (this.suspension ??= { hidden: false, pose: false })[reason === 'pose' ? 'pose' : 'hidden'] = true;
    this.interruptInput(reason, { motion: false }); // at the event, not at the next frame
    for (const b of [...(this.view?.buttons ?? []), ...this.bar.buttons, ...this.deskChrome.buttons, ...(this.voiceChrome?.buttons ?? [])]) {
      if (!b.press?.pressed) continue;
      b.consumeProbes?.(); b.updatePress?.(0); b.clearHoverFeedback?.();
    }
    this.view?.catalog.resetInteraction?.();
    // Dock holds end where they are; its placement is not reset.
    const dock = this.view?.dock;
    if (dock) {
      if (dock.rail) { dock.rail.held = null; if (dock.rail.handle) dock.rail.handle.grab = null; }
      if (dock.grip) dock.grip.held = null;
      if ('held' in dock) dock.held = null;
      dock.traverse(o => { if (o.isInteractable) { o.probes = []; o.grab = null; } });
    }
    this.motion.cancel(reason);
    this.dispatchEvent({ type: 'suspend', reason });
  }
  // Far (ray) or near for the app's own rules: a controller is near only with
  // its grip within the handle reach of an actual hit mesh (AppInputPolicy);
  // a hand uses the current-pose test HierarchyInput primes with.
  isFarSource(s) {
    if (!s.handSource && !s.hand.visible) {
      if (!s.grip.visible) return true;
      const point = s.grip.getWorldPosition(new THREE.Vector3()), box = new THREE.Box3();
      return !this.input.collect().items.some(item => item.hitMeshes.some(m => box.setFromObject(m).distanceToPoint(point) <= DEFAULTS.dockRail.handleReach));
    }
    return this.adapter?.isFarPose(s) ?? true;
  }
  // The frontmost input target along a ray, as InputSystem.rayStep picks it.
  frontmost(ray) {
    if (!this.input) return null;
    this.scene.updateMatrixWorld(true);
    (this.frontRaycaster ??= new THREE.Raycaster()).ray.copy(ray);
    const items = this.input.collect().items.filter(i => !i.continuingOwner);
    const hit = this.frontRaycaster.intersectObjects(items.flatMap(i => i.hitMeshes), false).find(h => { const o = h.object.userData.owner; return !o.acceptRayHit || o.acceptRayHit(o.worldToLocal(h.point.clone())); });
    return hit?.object.userData.owner ?? null;
  }
  // R5 local QA only (off by default; nothing is sent anywhere).
  enableRowQA(label = 'Chairs') {
    this.rowQA ??= new RowContactQA({ input: this.input, getView: () => this.view, getMode: () => this.mode });
    return this.rowQA.enable(label);
  }
  beginXRSession(session, mode) { this.voice?.setSession(session); return this.desk.beginSession(session, mode); }
  endXRSession() { this.suspension = { hidden: false, pose: false }; this.voice?.setSession(null); this.desk.endSession(); this.deskChrome.setMarkers([]); this.deskChrome.visible = false; this.interruptInput('xr-end', { reset: false }); }
  noteReferenceReset() { this.voice?.noteReferenceReset(); this.desk.noteReferenceReset(); if (this.phone) this.phone.base = null; this.interruptInput('reference-reset', { reset: false }); }
  // R3 comparison mode: 'off' (every release stays) or 'assist' (a move
  // release pushes). Not a product default.
  setWindowPush(mode) { this.motion.setMode(mode); }
  // Each frame before hit testing, on the real monotonic clock (seconds).
  // A hidden Catalog or a desk placement stops a slide where it was drawn.
  stepMotion(time) {
    const catalog = this.view?.catalog;
    let shown = !!catalog;
    for (let o = catalog; o && shown; o = o.parent) shown = o.visible;
    if (this.motion.inertia.state === 'sliding' && !shown) this.motion.cancel('hide');
    else if (this.motion.inertia.state === 'sliding' && ['searching', 'attached', 'lost'].includes(this.desk.place.state)) this.motion.cancel('desk');
    return this.motion.step(time);
  }
  // Phone pointer for one frame: after input.update(), before update(). It
  // aims only from a live head (XR viewer pose, or the explicit 2D synthetic
  // immersive pose); otherwise it cancels and waits for a neutral sample.
  stepPhone(head, live, now) { this.phone?.step({ head, live: live && this.immersive && !this.suspended, now }); }
  replace(reason) {
    this.viewGen++;
    // Voice is reported last (below), after the fresh view's empty notice.
    this.interruptInput(reason === 'reset' ? 'reset' : 'replace', { voice: false });
    this.bar.cancel(); this.deskChrome.cancel();
    if (reason === 'reset') this.desk.cancel('reset'); // registration stays saved
    this.view?.dispose();
    const view = new RoomPlanner(this.T, this.mode, { showCloseButton: this.mode === 'contour', setBrightness: this.setBrightness, setMenuOpen: this.setMenuOpen });
    if (this.mode === 'contour') { installAppLampRay(view.slider); installClosingOcclusion(view.catalog); }
    this.view = view;
    this.scene.add(view);
    if (this.immersive) this.placeRoom(this.currentHead);
    this.desk.bindView();
    // Flat Dock menu, both ways: it hides or shows the Catalog (review 13).
    view.addEventListener('menu', () => this.interruptInput('menu'));
    this.motion.bindView();
    view.addEventListener('notice', event => {
      if (this.view === view) this.dispatchEvent({ type: 'notice', text: event.text });
    });
    this.bar.setMode(this.mode);
    try { this.storage?.setItem(MODE_KEY, this.mode); } catch { /* In-memory use still works. */ }
    this.dispatchEvent({ type: 'notice', text: '' });
    this.dispatchEvent({ type: 'mode', mode: this.mode });
    // Last: a replaced view retires open utterances and questions, and its
    // cancel message must not be cleared by the fresh view's empty notice.
    this.voice?.noteChange(reason ?? 'view');
  }
  setImmersive(active, head = this.currentHead) {
    this.currentHead = head;
    this.immersive = active;
    this.bar.visible = active;
    this.interruptInput('immersive');
    this.bar.cancel(); this.deskChrome.cancel();
    if (active) { this.bar.place(head); this.placeRoom(head); }
    this.syncDeskChrome();
  }
  syncDeskChrome() {
    this.deskChrome.visible = this.immersive && this.desk.available;
    if (this.deskChrome.visible) this.deskChrome.place(this.bar);
    if (this.voiceChrome) { this.voiceChrome.visible = this.immersive; if (this.immersive) this.voiceChrome.place(this.bar); }
  }
  placeRoom(head) {
    if (!this.view) return;
    // In XR a low, resting controller's ray otherwise intersects the Apps
    // bar on its way to the toolbar. Keep the bar lower for this app only.
    if (this.mode === 'flat') this.view.dock.rail.initial.height = -.30;
    this.view.placeForViewer(head);
  }
  prepareHead(head = this.camera) {
    this.currentHead = head;
    if (this.immersive) this.bar.place(head);
    this.syncDeskChrome();
  }
  // Desk anchor work for the active XRFrame. Call after prepareHead and
  // before input.update so the Catalog's current pose precedes hit testing.
  prepareXRFrame(frame, referenceSpace, head = this.currentHead) {
    this.desk.frame(frame, referenceSpace, head, {
      // A fresh select whose current ray hits the mode bar or desk row is UI:
      // undo the between-frame desk guard and sample the hit as an approach,
      // as HierarchyInput does at selectstart, so this frame presses it.
      claimChrome: source => {
        // A chrome button this source is already pressing (near poke or far)
        // owns its select: the desk never takes it from the button.
        if (this.chromeOwned(source)) return true;
        if (!this.chromeAim(source)) return false;
        if (source.deskGuarded) source.resetBlocked = false;
        source.deskGuarded = false;
        if (this.adapter.isFarPose(source)) this.adapter.primeRay(source, new THREE.Ray(
          new THREE.Vector3().setFromMatrixPosition(source.ray.matrixWorld),
          new THREE.Vector3(0, 0, -1).transformDirection(source.ray.matrixWorld)));
        return true;
      },
      releaseSource: source => {
        source.state = {};
        for (const item of this.input?.collect().items ?? [])
          if (item.probes?.length) item.probes = item.probes.filter(p => (p.sourceId ?? p.id) !== source.id);
      },
    });
    this.deskChrome.setMarkers(this.desk.reg.state === 'marking' ? this.desk.markers : [], yawOf(head));
  }
  chromeButtons() { return [...this.bar.buttons, ...this.deskChrome.buttons, ...(this.voiceChrome?.buttons ?? [])]; }
  chromeOwned(source) {
    return this.chromeButtons().some(b => b.press?.pressed && (b.pressOwner === source.id || String(b.pressOwner).startsWith(source.id + ':')));
  }
  chromeAim(source) {
    if (!source.ray.visible) return false;
    const meshes = [...(this.bar.visible ? this.bar.buttons : []), ...(this.deskChrome.visible ? this.deskChrome.buttons : []), ...(this.voiceChrome?.visible ? this.voiceChrome.buttons : [])].flatMap(b => b.hitMeshes);
    if (!meshes.length) return false;
    source.ray.updateMatrixWorld(true);
    this.raycaster.ray.origin.setFromMatrixPosition(source.ray.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).transformDirection(source.ray.matrixWorld);
    return this.raycaster.intersectObjects(meshes, false).length > 0;
  }
  update(dt, head = this.camera) {
    this.prepareHead(head);
    this.rowQA?.sample(); // read-only, before components consume this frame's probes
    this.adapter.update();
    this.view?.update(dt, head, this.input?.handPoints ?? []);
    if (this.bar.visible) this.bar.update(dt);
    if (this.deskChrome.visible) this.deskChrome.update(dt);
    if (this.voiceChrome?.visible) this.voiceChrome.update(dt);
    this.voice?.update();
    this.desk.afterUpdate();
    this.voice?.observe(); // a hold, push or visibility change no event reported
    if (this.pending) {
      const action = this.pending;
      this.pending = null;
      if (isMode(action)) this.mode = action;
      this.replace(action);
    }
    this.desk.guardSelects(source => this.chromeAim(source), source => this.chromeOwned(source));
  }
  dispose() {
    this.input?.reset(); this.pending = null;
    for (const off of this.unlisten ?? []) off(); this.unlisten = [];
    this.voice?.dispose(); this.desk.endSession({ silent: true }); this.phone?.dispose(); this.rowQA?.dispose(); this.motion.cancel('dispose');
    this.adapter.dispose(); this.shortTap?.dispose(); this.inputPolicy?.dispose(); // unwrap in reverse order
    this.view?.dispose(); this.view = null;
    disposeTree(this.bar); this.deskChrome.dispose(); disposeTree(this.deskChrome);
    if (this.voiceChrome) disposeTree(this.voiceChrome);
  }
}
