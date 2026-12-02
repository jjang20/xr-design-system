import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
import { DESK_KEY } from '../demo/app/DeskPlace.js';
import { LocalSpeechInput } from '../demo/app/voice/index.js';
import { fakeSpeechScope } from '../demo/app/voice/fixtures.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));
globalThis.XRRigidTransform ??= class { constructor(position, orientation) { Object.assign(this, { position, orientation }); } };
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
const deferred = () => { let resolve; const promise = new Promise(a => { resolve = a; }); return { promise, resolve }; };
const pose = (x, y, z, yaw = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));

// R4 wiring through the real AppSession: typed text and the same VoiceCommands
// path speech uses. Fake XR anchors: a saved desk in an origin-scoped store.
function fakeSession(store, refToRoom, { features = ['local-floor', 'anchors'] } = {}) {
  const s = { enabledFeatures: features, refToRoom, live: [], tracking: true, restoreGate: null, calls: 0,
    get persistentAnchors() { return [...store.keys()]; },
    restorePersistentAnchor(uuid) { s.calls++; if (s.restoreFail) return Promise.reject(Object.assign(new Error(s.restoreFail), { name: s.restoreFail })); const make = () => { const a = { room: store.get(uuid).clone(), anchorSpace: null, delete() { this.deleted = true; } }; a.anchorSpace = { anchor: a }; s.live.push(a); return a; }; return s.restoreGate ? s.restoreGate.promise.then(make) : Promise.resolve().then(make); },
    deletePersistentAnchor(uuid) { store.delete(uuid); return Promise.resolve(); },
    frame() { return { trackedAnchors: new Set(s.tracking ? s.live : []), getPose: space => ({ transform: { matrix: s.refToRoom.clone().invert().multiply(space.anchor.room).toArray() }, emulatedPosition: false }) }; } };
  return s;
}
function rig({ mode = 'contour', record = true } = {}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const data = new Map([['contour.room-planner.mode.v1', mode]]), store = new Map();
  if (record) { store.set('uuid-1', pose(.2, .74, -.9, .3)); data.set(DESK_KEY, JSON.stringify({ version: 1, place: 'desk', handle: 'uuid-1', offset: { position: [-.1, .55, .05], quaternion: [0, 0, 0, 1] } })); }
  const app = new AppSession({ T, scene, camera, input, setBrightness() {}, storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) } });
  const r = { app, scene, camera, store, data, session: null, ref: {} };
  r.tick = (n = 1) => { for (let i = 0; i < n; i++) { app.prepareHead(camera); scene.updateMatrixWorld(true); if (r.session) app.prepareXRFrame(r.session.frame(), r.ref, camera); input.update(); app.update(1 / 60, camera); } };
  r.enter = async (opts) => { r.session = fakeSession(store, pose(1.1, 0, -.3, .8), opts); app.setImmersive(true, camera); app.beginXRSession(r.session, 'immersive-ar'); await flush(); r.tick(2); };
  r.say = text => app.voice.submitText(text);
  r.path = () => (app.view.catalog.path ?? app.view.catalog.levels.map(l => l.item)).map(n => n.label).join('/');
  r.open = label => { const c = app.view.catalog, level = c.levels.at(-1); const i = level.item.items.findIndex(x => x.label === label); if (c.path) { c.path.push(level.item.items[i]); c.renderPage(); } else c.open(level.item.items[i], level.rows[i]); r.tick(60); };
  return r;
}
const roomPose = (r, o) => { r.scene.updateMatrixWorld(true); return r.session.refToRoom.clone().multiply(o.matrixWorld); };

for (const mode of ['contour', 'flat']) test(`${mode}: "뒤로" goes back exactly one level on the same Catalog; root, busy and hidden change nothing`, () => {
  const r = rig({ mode });
  try {
    r.tick(); r.open('Sofas'); r.open('Modular');
    const catalog = r.app.view.catalog, backs = []; catalog.addEventListener('back', () => backs.push(1));
    assert.equal(r.say('뒤로').type, 'intent'); r.tick(30);
    assert.equal(r.path(), 'Catalog/Sofas'); assert.equal(backs.length, 1); assert.equal(r.app.view.catalog, catalog, 'same Catalog');
    assert.equal(r.say('한 단계 돌아가 줘').type, 'intent'); r.tick(30); assert.equal(r.path(), 'Catalog');
    assert.equal(r.say('뒤로').reason, 'at-root'); assert.equal(r.path(), 'Catalog');
    if (mode === 'flat') { r.app.view.dock.open(); r.tick(); r.open('Sofas'); r.app.view.dock.open(); r.tick(); assert.equal(r.say('뒤로').reason, 'hidden'); assert.equal(r.path(), 'Catalog/Sofas'); r.app.view.dock.close(); r.tick(); }
    else { r.open('Sofas'); catalog.controls.held = { handle: catalog.levels[0].surface, id: 'x' }; assert.equal(r.say('뒤로').reason, 'busy'); catalog.controls.held = null; assert.equal(r.path(), 'Catalog/Sofas'); }
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) test(`${mode}: two phrasings open the same Catalog on the tracked desk of this session, once each; never at the viewer`, async () => {
  for (const phrase of ['내 책상 위에 카탈로그 열어줘', '카탈로그를 내 책상에 띄워 줘']) {
    const r = rig({ mode });
    try {
      await r.enter();
      const catalog = r.app.view.catalog, before = r.app.desk.placements;
      const result = r.say(phrase);
      assert.equal(result.type, 'intent', JSON.stringify(result)); assert.deepEqual(result.outcome, { ok: true });
      assert.equal(result.intent.place?.id ?? result.intent.place, 'desk', 'the live place id');
      assert.equal(r.app.view.catalog, catalog); assert.equal(catalog.visible, true); assert.equal(r.app.desk.place.state, 'attached');
      assert.equal(r.app.desk.placements - before, 1, 'placed once');
      const offset = new THREE.Matrix4().compose(new THREE.Vector3(-.1, .55, .05), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
      const want = r.store.get('uuid-1').clone().multiply(offset), got = roomPose(r, catalog);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), wp = new THREE.Vector3(), wq = new THREE.Quaternion();
      got.decompose(p, q, s); want.decompose(wp, wq, s);
      assert.ok(p.distanceTo(wp) < 1e-6 && q.angleTo(wq) < 1e-6, 'at the desk anchor pose x offset');
    } finally { r.app.dispose(); }
  }
});

test('desk not ready, searching, unregistered or refused: the module reason is returned and the existing window stays exactly as it was', async () => {
  const cases = [
    ['untracked', async r => { await r.enter(); r.session.tracking = false; r.tick(); }, 'place-untracked'],
    ['restoring', async r => { r.session = fakeSession(r.store, pose(1.1, 0, -.3, .8)); r.session.restoreGate = deferred(); r.app.setImmersive(true, r.camera); r.app.beginXRSession(r.session, 'immersive-ar'); r.tick(2); }, 'place-restoring'],
    ['unregistered', async r => { r.data.delete(DESK_KEY); r.store.clear(); await r.enter(); }, 'place-missing'],
    ['refused', async r => { await r.enter({ features: ['local-floor'] }); }, 'place-denied'],
    ['not in XR', async r => { r.tick(); }, 'place-untracked'],
  ];
  for (const [name, arrange, reason] of cases) {
    const r = rig();
    try {
      await arrange(r);
      const catalog = r.app.view.catalog, matrix = catalog.matrixWorld.clone(), placements = r.app.desk.placements;
      const result = r.say('내 책상 위에 카탈로그 열어줘');
      assert.notEqual(result.outcome?.ok, true, `${name}: not a success`);
      assert.equal(result.reason, reason, `${name}: ${JSON.stringify(result)}`);
      r.tick(3);
      assert.equal(catalog.visible, true, `${name}: not hidden`); assert.ok(catalog.matrixWorld.equals(matrix), `${name}: not moved`);
      assert.equal(r.app.desk.placements, placements); assert.equal(r.app.desk.place.state, 'off', `${name}: no search started`);
    } finally { r.app.dispose(); }
  }
});

test('lifetimes: an utterance begun before a mode switch or a reference-space reset runs nothing; mode commands use the app request', async () => {
  const r = rig();
  try {
    await r.enter(); r.open('Sofas');
    let u = r.app.voice.voice.begin({ source: 'asr' });
    r.app.request('flat'); r.tick();
    assert.equal(r.app.voice.voice.final(u, '내 책상 위에 카탈로그 열어줘').reason, 'stale'); assert.equal(r.app.desk.place.state, 'off');
    u = r.app.voice.voice.begin({ source: 'asr' });
    r.app.noteReferenceReset(); r.tick();
    assert.equal(r.app.voice.voice.final(u, '뒤로').reason, 'stale');
    assert.equal(r.say('컨투어 모드로 바꿔줘').type, 'intent'); r.tick(); assert.equal(r.app.mode, 'contour');
    // Speech in an environment without on-device recognition: reported, nothing runs, no remote fallback.
    const listened = await r.app.voice.listen();
    assert.equal(listened.ok, false); assert.equal(listened.reason, 'no-recognizer');
  } finally { r.app.dispose(); }
});

test('PB R4 return 2: a desk tracked in an earlier session is never ready in the next; a failed quiet restore is not "restoring"; Open retries', async () => {
  for (const mode of ['contour', 'flat']) {
    const r = rig({ mode });
    try {
      await r.enter(); assert.equal(r.app.desk.voicePlaces()[0].status, 'ready');
      r.app.endXRSession(); r.app.setImmersive(false); r.app.request('reset'); r.tick();
      // Session B, other origin and yaw; restore still pending; frame 0.
      r.session = fakeSession(r.store, pose(-.4, 0, .6, -1.2)); r.session.restoreGate = deferred();
      r.app.setImmersive(true, r.camera); r.app.beginXRSession(r.session, 'immersive-ar');
      const c = r.app.view.catalog, m = c.matrixWorld.clone(), placements = r.app.desk.placements;
      const res = r.say('내 책상 위에 카탈로그 열어줘');
      assert.equal(res.reason, 'place-restoring', `${mode}: ${JSON.stringify(res)}`);
      r.tick(2); assert.equal(c.visible, true); assert.ok(c.matrixWorld.equals(m)); assert.equal(r.app.desk.placements, placements);
      r.session.restoreGate.resolve(); await flush(); r.tick(2);
      assert.equal(r.say('내 책상 위에 카탈로그 열어줘').outcome?.ok, true, 'ready once B tracks it');
    } finally { r.app.dispose(); }
  }
  const r = rig();
  try {
    r.session = fakeSession(r.store, pose(1.1, 0, -.3, .8)); r.session.restoreFail = 'NotAllowedError';
    r.app.setImmersive(true, r.camera); r.app.beginXRSession(r.session, 'immersive-ar'); await flush(); r.tick(2);
    assert.equal(r.app.desk.restoring.size, 0); assert.equal(r.app.desk.voicePlaces()[0].status, 'denied');
    assert.equal(r.say('내 책상 위에 카탈로그 열어줘').reason, 'place-denied');
    r.session.restoreFail = null; const calls = r.session.calls;
    r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); await flush(); r.tick(3);
    assert.equal(r.session.calls, calls + 1, 'Open on desk retries the restore'); assert.equal(r.app.desk.place.state, 'attached');
  } finally { r.app.dispose(); }
});

test('PB R4 return 3: Speak shows unavailable reasons and listening; a question stays shown; a scope change ends capture; dispose removes the chrome', async () => {
  for (const mode of ['contour', 'flat']) {
    const r = rig({ mode });
    try {
      const texts = []; r.app.addEventListener('voice', e => { if (e.text !== null) texts.push(e.text); });
      r.tick(); r.say('뒤로');
      r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope: fakeSpeechScope({ available: 'unavailable' }) });
      const res = await r.app.voice.listen();
      assert.equal(res.ok, false); assert.equal(texts.at(-1), '이 기기에서는 한국어 음성 인식을 쓸 수 없어요. 손이나 컨트롤러로 조작해 주세요.');
      assert.equal(r.app.voiceChrome.statusText.text, texts.at(-1), 'the 3D status shows it too');
      // A question (registered desk, no place said) stays on screen after its result.
      await r.enter();
      r.say('카탈로그 열어 줘');
      assert.equal(r.app.voice.voice.pendingQuestion?.prompt, '어디에 열까요?');
      assert.equal(r.app.voiceChrome.statusText.text, '어디에 열까요?');
      // Listening, then a mode switch: the old capture ends and its indication clears.
      const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
      await r.app.voice.listen();
      assert.equal(r.app.voice.speech.listening, true); assert.equal(r.app.voiceChrome.statusText.text, '듣는 중…');
      r.app.request(mode === 'flat' ? 'contour' : 'flat'); r.tick();
      assert.equal(r.app.voice.speech.listening, false); assert.equal(scope.instances[0].aborted, true);
      assert.notEqual(r.app.voiceChrome.statusText.text, '듣는 중…');
      const id = r.app.voiceChrome.id, scene = r.scene;
      r.app.dispose();
      assert.equal(scene.getObjectById(id), undefined, 'voice chrome removed');
    } finally { if (!r.app.disposed) try { r.app.dispose(); } catch {} }
  }
});

test('PB R4 return 2/3: listening ends visibly on a scope change; an older Speak result never overwrites a newer listen; dispose ends the view', async () => {
  for (const mode of ['contour', 'flat']) {
    const r = rig({ mode });
    try {
      r.tick();
      const texts = []; r.app.addEventListener('voice', e => { if (e.text !== null) texts.push(e.text); });
      for (const change of ['mode', 'recenter']) {
        const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
        await r.app.voice.listen(); assert.equal(r.app.voiceChrome.statusText.text, '듣는 중…');
        if (change === 'mode') { r.app.request(r.app.mode === 'flat' ? 'contour' : 'flat'); r.tick(); } else r.app.noteReferenceReset();
        assert.equal(r.app.voice.speech.listening, false);
        assert.equal(r.app.voiceChrome.statusText.text, '화면이 바뀌어 듣기를 취소했어요. 다시 시도해 주세요.', change);
        assert.equal(texts.at(-1), r.app.voiceChrome.statusText.text, '2D and 3D agree');
      }
      // Speak A waits on availability; Speak B starts listening; A's late answer is ignored.
      let releaseA; const slow = new Promise(res => { releaseA = res; });
      const scope = fakeSpeechScope(); let first = true;
      r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope, probe: async (...args) => { if (first) { first = false; await slow; } return { status: 'available', constructorName: 'SpeechRecognition' }; } });
      const a = r.app.voice.listen(); await flush();
      await r.app.voice.listen(); assert.equal(r.app.voice.speech.listening, true);
      releaseA(); await a; await flush();
      assert.equal(r.app.voiceChrome.statusText.text, '듣는 중…', 'B still listening is what is shown');
      // dispose ends the view: no targets, no relayed notices.
      const view = r.app.view, notices = []; r.app.addEventListener('notice', e => notices.push(e.text));
      r.app.dispose();
      assert.equal(r.app.view, null); assert.equal(view.disposed, true);
      assert.equal(r.app.input.collect().items.length, 0, 'no live targets remain');
      view.dispatchEvent({ type: 'notice', text: 'late' }); assert.deepEqual(notices, []);
    } finally { if (r.app.view) r.app.dispose(); }
  }
});

test('PB R4 return: after a 2D mode switch while listening, the cancel message stays in both displays; a plain switch still clears the old notice', async () => {
  for (const mode of ['contour', 'flat']) {
    const r = rig({ mode });
    try {
      r.tick();
      let log = ''; r.app.addEventListener('notice', e => { log = e.text; }); r.app.addEventListener('voice', e => { if (e.text !== null) log = e.text; }); // main.js order
      r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope: fakeSpeechScope() });
      await r.app.voice.listen(); assert.equal(log, '듣는 중…');
      r.app.request(mode === 'flat' ? 'contour' : 'flat'); r.tick();
      const stale = '화면이 바뀌어 듣기를 취소했어요. 다시 시도해 주세요.';
      assert.equal(log, stale, '2D keeps the cancel message'); assert.equal(r.app.voiceChrome.statusText.text, stale);
      // A plain switch with no voice clears an old notice as before.
      r.app.view.dispatchEvent({ type: 'notice', text: 'Place' }); log = 'Place';
      r.app.request(mode); r.tick();
      assert.equal(log, '', 'plain switch clears the old notice');
    } finally { r.app.dispose(); }
  }
});
