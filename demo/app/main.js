import * as THREE from 'three';
import tokenJson from '../../tokens.json';
import { createTokens, InputSystem, unlockAudio } from '../../src/index.js';
import { loadBackdrop } from '../backdrop.js';
import { fitRoomCamera } from '../study/viewport.js';
import { AppSession } from './AppSession.js';
import { applyVoiceCopy, voiceLogText } from './voiceCopy.js';
import { watchSessionVisibility, PoseGuard } from './xrLifecycle.js';

const $ = id => document.getElementById(id), T = createTokens(tokenJson);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.body.prepend(renderer.domElement);
renderer.domElement.setAttribute('aria-label', 'Interactive Room planner. Use Controls for input guidance.');
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, .02, 50);
camera.position.set(0, 1.6, 0); camera.rotation.order = 'YXZ';
const fitCamera = () => fitRoomCamera(camera, innerWidth, innerHeight);
fitCamera();
const look = { yaw: 0, pitch: -.13 }, keys = new Set();
const input = new InputSystem({ T, renderer, camera, scene });
let room;
try { room = await loadBackdrop(renderer, scene, { url: '/env/lebombo_1k.hdr' }); }
catch (error) { $('loading').textContent = 'Room could not load. Reload to try again.'; throw error; }
let storage;
try { storage = localStorage; } catch { /* Private browsing may deny storage. */ }
const app = new AppSession({ T, scene, input, camera, storage, setMenuOpen: open => room.setMenuOpen(open), setBrightness: value => room.setBrightness(value) });
const syncMode = () => {
  look.yaw = 0; look.pitch = -.13; keys.clear();
  $('current-mode').textContent = app.mode === 'flat' ? 'Flat' : 'Contour';
  for (const mode of ['contour', 'flat']) $(mode).setAttribute('aria-pressed', String(mode === app.mode));
  $('mode-help').textContent = app.mode === 'flat'
    ? 'Flat: use Apps on the lower bar to open the spatial menu. Press anywhere on the Lamp track and drag horizontally.'
    : 'Contour: select × on the front Catalog pane to go back one level. Look down for the seven Dock apps. Near the Lamp, push or pinch its knob along the stem. At a distance, hold select on the knob and drag up/down; mouse wheel also works.';
};
app.addEventListener('mode', syncMode);
app.addEventListener('notice', event => { $('log').textContent = event.text; });
app.addEventListener('desk', event => { if (event.text) $('log').textContent = event.text; });
app.addEventListener('phone', event => {
  const phoneUrl = `${location.origin}/phone/`;
  $('phone').textContent = event.state === 'off' ? 'Pair phone' : 'Unpair phone';
  $('log').textContent = event.state === 'code' && event.code ? `Phone code ${event.code}. On your phone open ${phoneUrl} and enter it.`
    : event.state === 'paired' ? 'Phone connected. In XR, drag on the phone to aim and tap to select.'
    : event.state === 'off' && event.error ? 'Phone pairing ended.' : event.error === 'PhoneClosed' ? 'Phone disconnected. A new code is coming.' : $('log').textContent;
});
// R5 local QA: /app/?qa=row or ?qa=row:Chairs keeps an in-memory log of one
// Catalog row (window.roomApp.session.rowQA). Off by default; no upload.
const qa = new URLSearchParams(location.search).get('qa');
if (qa === 'row' || qa?.startsWith('row:')) app.enableRowQA(qa.slice(4) || 'Chairs');
// R3 comparison only: /app/?push=assist turns a Catalog move release into a push.
if (new URLSearchParams(location.search).get('push') === 'assist') app.setWindowPush('assist');
// R4: typed commands share the voice path; Speak uses on-device recognition
// only, in the app's voice language (VOICE_LANG, en-US).
let voiceCopy = null; // set below, once the 2D copy is applied
app.addEventListener('voice', e => { if (e.text !== null) $('log').textContent = voiceCopy ? voiceLogText(e, voiceCopy) : e.text; });
$('voice-form').onsubmit = event => { event.preventDefault(); const text = $('voice-text').value.trim(); if (text) app.voice.submitText(text); $('voice-text').value = ''; };
$('speak').onclick = () => app.voice.listen();
voiceCopy = applyVoiceCopy($, app.voice.lang); // 2D copy follows the voice language
$('phone').onclick = () => app.phone.status.state === 'off' ? app.phone.pair() : app.phone.unpair();
syncMode();
for (const mode of ['contour', 'flat']) $(mode).onclick = () => app.request(mode);
$('reset').onclick = () => app.request('reset');
$('reload').onclick = () => location.reload(); // Same URL; no service-worker cache.
input.onLook = (dx, dy) => { look.yaw -= dx * .004; look.pitch = THREE.MathUtils.clamp(look.pitch - dy * .004, -1.2, 1.2); };
addEventListener('keydown', event => { if (event.target === document.body || event.target === renderer.domElement) keys.add(event.key); });
addEventListener('keyup', event => keys.delete(event.key));
addEventListener('blur', () => { app.voice.cancel(); app.motion.noteLoss('mouse'); keys.clear(); input.reset(); app.view?.catalog.resetInteraction(); app.view?.dock.resetPlacement(); });
addEventListener('pointerdown', unlockAudio);
addEventListener('resize', () => { fitCamera(); renderer.setSize(innerWidth, innerHeight); });

let needsPlacement = false, xrMode = null;
const poseGuard = new PoseGuard(app);
const xrHead = new THREE.Object3D(); xrHead.matrixAutoUpdate = false;
(async () => {
  try {
    if (navigator.xr) xrMode = await navigator.xr.isSessionSupported('immersive-ar') ? 'immersive-ar'
      : await navigator.xr.isSessionSupported('immersive-vr') ? 'immersive-vr' : null;
  } catch { /* Keep the 2D app available. */ }
  if (!xrMode) { $('xr').textContent = 'XR unavailable'; return; }
  $('xr').disabled = false; $('xr').textContent = 'Enter XR';
  $('xr').onclick = async () => {
    try {
      // Desk memory asks for anchors only as an optional AR feature. A refusal
      // keeps the normal session; the desk commands then report it.
      const optionalFeatures = xrMode === 'immersive-ar' ? ['hand-tracking', 'anchors'] : ['hand-tracking'];
      let session;
      try { session = await navigator.xr.requestSession(xrMode, { requiredFeatures: ['local-floor'], optionalFeatures }); }
      catch (error) {
        if (error?.name !== 'NotSupportedError' || !optionalFeatures.includes('anchors')) throw error;
        session = await navigator.xr.requestSession(xrMode, { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'] });
      }
      room.show(xrMode !== 'immersive-ar');
      await renderer.xr.setSession(session);
      input.reset(); needsPlacement = true;
      app.beginXRSession(session, xrMode);
      document.body.classList.add('xr-active');
      renderer.xr.getReferenceSpace()?.addEventListener('reset', () => { input.reset(); needsPlacement = true; app.noteReferenceReset(); });
      const stopWatching = watchSessionVisibility(session, app);
      poseGuard.reset();
      session.addEventListener('end', () => {
        stopWatching(); poseGuard.reset();
        app.endXRSession();
        app.view?.dock.close?.();
        room.show(true); document.body.classList.remove('xr-active');
        app.setImmersive(false, camera); app.request('reset');
      });
    } catch (error) {
      room.show(true); document.body.classList.remove('xr-active');
      $('log').textContent = `XR could not start: ${error.message}`;
    }
  };
})();
const timer = new THREE.Timer();
renderer.setAnimationLoop((time, frame) => {
  timer.update(time); const dt = Math.min(timer.getDelta(), .05);
  if (keys.has('ArrowLeft')) look.yaw += dt * 1.6;
  if (keys.has('ArrowRight')) look.yaw -= dt * 1.6;
  if (!renderer.xr.isPresenting) camera.rotation.set(look.pitch, look.yaw, 0);
  scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
  let head = camera;
  const pose = frame?.getViewerPose(renderer.xr.getReferenceSpace());
  poseGuard.frame(frame, pose);
  if (pose) {
    xrHead.matrix.fromArray(pose.transform.matrix); xrHead.updateMatrixWorld(true); head = xrHead;
    if (needsPlacement) { app.setImmersive(true, head); needsPlacement = false; }
  }
  app.prepareHead(head); // Current chrome transform must precede hit testing.
  if (frame) app.prepareXRFrame(frame, renderer.xr.getReferenceSpace(), head); // Desk Catalog pose, same rule.
  app.stepMotion(performance.now() / 1000); // R3 slide on the real clock, before hit testing
  input.update();
  app.stepPhone(head, renderer.xr.isPresenting ? !!pose : true, time); // after other sources, before components
  app.update(dt, head);
  renderer.render(scene, camera);
});
$('loading').hidden = true;
// Inspection handles for finite verification, not a participant/test protocol.
window.roomApp = { session: app, input, camera, renderer, look, scene, command: cmd => app.command(cmd),
  screenOf(object, point = new THREE.Vector3()) {
    const v = object.localToWorld(point.clone()).project(camera);
    return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight };
  }
};
