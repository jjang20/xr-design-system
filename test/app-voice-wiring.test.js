import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createTokens } from '../src/tokens.js';
import { InputSystem } from '../src/core/InputSystem.js';
import { AppSession } from '../demo/app/AppSession.js';
import { DESK_KEY } from '../demo/app/DeskPlace.js';
import { LocalSpeechInput, VOICE_LANG } from '../demo/app/voice/index.js';
import { fakeSpeechScope } from '../demo/app/voice/fixtures.js';
import { applyVoiceCopy, VOICE_2D_COPY, voiceLogText } from '../demo/app/voiceCopy.js';
const T = createTokens(JSON.parse(readFileSync(new URL('../tokens.json', import.meta.url))));
globalThis.XRRigidTransform ??= class { constructor(position, orientation) { Object.assign(this, { position, orientation }); } };
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
const deferred = () => { let resolve; const promise = new Promise(a => { resolve = a; }); return { promise, resolve }; };
const pose = (x, y, z, yaw = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));

// R4 wiring through the real AppSession: typed text and the same VoiceCommands
// path speech uses. The app runs in VOICE_LANG (en-US, the 12/4 demo); one
// test keeps the Korean (ko-KR) path as a regression. Fake XR anchors: a saved desk in an origin-scoped store.
function fakeSession(store, refToRoom, { features = ['local-floor', 'anchors'] } = {}) {
  const s = { enabledFeatures: features, refToRoom, live: [], tracking: true, restoreGate: null, calls: 0,
    get persistentAnchors() { return [...store.keys()]; },
    restorePersistentAnchor(uuid) { s.calls++; if (s.restoreFail) return Promise.reject(Object.assign(new Error(s.restoreFail), { name: s.restoreFail })); const make = () => { const a = { room: store.get(uuid).clone(), anchorSpace: null, delete() { this.deleted = true; } }; a.anchorSpace = { anchor: a }; s.live.push(a); return a; }; return s.restoreGate ? s.restoreGate.promise.then(make) : Promise.resolve().then(make); },
    deletePersistentAnchor(uuid) { store.delete(uuid); return Promise.resolve(); },
    frame() { return { trackedAnchors: new Set(s.tracking ? s.live : []), getPose: space => ({ transform: { matrix: s.refToRoom.clone().invert().multiply(space.anchor.room).toArray() }, emulatedPosition: false }) }; } };
  return s;
}
function rig({ mode = 'contour', record = true, voiceLang } = {}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); camera.position.y = 1.6;
  const xr = { isPresenting: true, getController: () => new THREE.Group(), getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group() };
  const input = new InputSystem({ T, scene, camera, renderer: { xr, domElement: new THREE.EventDispatcher() } });
  for (const s of input.xr) { s.ray.visible = s.grip.visible = s.hand.visible = false; }
  const data = new Map([['contour.room-planner.mode.v1', mode]]), store = new Map();
  if (record) { store.set('uuid-1', pose(.2, .74, -.9, .3)); data.set(DESK_KEY, JSON.stringify({ version: 1, place: 'desk', handle: 'uuid-1', offset: { position: [-.1, .55, .05], quaternion: [0, 0, 0, 1] } })); }
  const app = new AppSession({ T, scene, camera, input, setBrightness() {}, storage: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }, ...(voiceLang ? { voiceLang } : {}) });
  const r = { app, scene, camera, store, data, session: null, ref: {} };
  r.tick = (n = 1) => { for (let i = 0; i < n; i++) { app.prepareHead(camera); scene.updateMatrixWorld(true); if (r.session) app.prepareXRFrame(r.session.frame(), r.ref, camera); input.update(); app.update(1 / 60, camera); } };
  r.enter = async (opts) => { r.session = fakeSession(store, pose(1.1, 0, -.3, .8), opts); app.setImmersive(true, camera); app.beginXRSession(r.session, 'immersive-ar'); await flush(); r.tick(2); };
  r.say = text => app.voice.submitText(text);
  r.path = () => (app.view.catalog.path ?? app.view.catalog.levels.map(l => l.item)).map(n => n.label).join('/');
  r.open = label => { const c = app.view.catalog, level = c.levels.at(-1); const i = level.item.items.findIndex(x => x.label === label); if (c.path) { c.path.push(level.item.items[i]); c.renderPage(); } else c.open(level.item.items[i], level.rows[i]); r.tick(60); };
  return r;
}
const roomPose = (r, o) => { r.scene.updateMatrixWorld(true); return r.session.refToRoom.clone().multiply(o.matrixWorld); };

for (const mode of ['contour', 'flat']) test(`${mode}: "Go back" goes back exactly one level on the same Catalog; root, busy and hidden change nothing`, () => {
  const r = rig({ mode });
  try {
    r.tick(); r.open('Sofas'); r.open('Modular');
    const catalog = r.app.view.catalog, backs = []; catalog.addEventListener('back', () => backs.push(1));
    assert.equal(r.say('Go back').type, 'intent'); r.tick(30);
    assert.equal(r.path(), 'Catalog/Sofas'); assert.equal(backs.length, 1); assert.equal(r.app.view.catalog, catalog, 'same Catalog');
    assert.equal(r.say('Back to the previous screen').type, 'intent'); r.tick(30); assert.equal(r.path(), 'Catalog');
    assert.equal(r.say('Go back').reason, 'at-root'); assert.equal(r.path(), 'Catalog');
    if (mode === 'flat') { r.app.view.dock.open(); r.tick(); r.open('Sofas'); r.app.view.dock.open(); r.tick(); assert.equal(r.say('Go back').reason, 'hidden'); assert.equal(r.path(), 'Catalog/Sofas'); r.app.view.dock.close(); r.tick(); }
    else { r.open('Sofas'); catalog.controls.held = { handle: catalog.levels[0].surface, id: 'x' }; assert.equal(r.say('Go back').reason, 'busy'); catalog.controls.held = null; assert.equal(r.path(), 'Catalog/Sofas'); }
  } finally { r.app.dispose(); }
});

for (const mode of ['contour', 'flat']) test(`${mode}: two phrasings open the same Catalog on the tracked desk of this session, once each; never at the viewer`, async () => {
  for (const phrase of ['Open the catalog on my desk', 'Bring up the catalog on my desk']) {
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
      const result = r.say('Open the catalog on my desk');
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
    assert.equal(r.app.voice.voice.final(u, 'Open the catalog on my desk').reason, 'stale'); assert.equal(r.app.desk.place.state, 'off');
    u = r.app.voice.voice.begin({ source: 'asr' });
    r.app.noteReferenceReset(); r.tick();
    assert.equal(r.app.voice.voice.final(u, 'Go back').reason, 'stale');
    assert.equal(r.say('Switch to contour mode').type, 'intent'); r.tick(); assert.equal(r.app.mode, 'contour');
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
      const res = r.say('Open the catalog on my desk');
      assert.equal(res.reason, 'place-restoring', `${mode}: ${JSON.stringify(res)}`);
      r.tick(2); assert.equal(c.visible, true); assert.ok(c.matrixWorld.equals(m)); assert.equal(r.app.desk.placements, placements);
      r.session.restoreGate.resolve(); await flush(); r.tick(2);
      assert.equal(r.say('Open the catalog on my desk').outcome?.ok, true, 'ready once B tracks it');
    } finally { r.app.dispose(); }
  }
  const r = rig();
  try {
    r.session = fakeSession(r.store, pose(1.1, 0, -.3, .8)); r.session.restoreFail = 'NotAllowedError';
    r.app.setImmersive(true, r.camera); r.app.beginXRSession(r.session, 'immersive-ar'); await flush(); r.tick(2);
    assert.equal(r.app.desk.restoring.size, 0); assert.equal(r.app.desk.voicePlaces()[0].status, 'denied');
    assert.equal(r.say('Open the catalog on my desk').reason, 'place-denied');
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
      r.tick(); r.say('Go back');
      r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope: fakeSpeechScope({ available: 'unavailable' }) });
      const res = await r.app.voice.listen();
      assert.equal(res.ok, false); assert.equal(texts.at(-1), 'English speech recognition isn’t available on this device. Use your hands or controllers instead.');
      assert.equal(r.app.voiceChrome.statusText.text, texts.at(-1), 'the 3D status shows it too');
      // A question (registered desk, no place said) stays on screen after its result.
      await r.enter();
      r.say('Open the catalog');
      assert.equal(r.app.voice.voice.pendingQuestion?.prompt, 'Where should I open it?');
      assert.equal(r.app.voiceChrome.statusText.text, 'Where should I open it?\nPress Speak to answer.');
      // Listening, then a mode switch: the old capture ends and its indication clears.
      const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
      await r.app.voice.listen();
      assert.equal(r.app.voice.speech.listening, true); assert.equal(r.app.voiceChrome.statusText.text, 'Listening…');
      r.app.request(mode === 'flat' ? 'contour' : 'flat'); r.tick();
      assert.equal(r.app.voice.speech.listening, false); assert.equal(scope.instances[0].aborted, true);
      assert.notEqual(r.app.voiceChrome.statusText.text, 'Listening…');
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
        await r.app.voice.listen(); assert.equal(r.app.voiceChrome.statusText.text, 'Listening…');
        if (change === 'mode') { r.app.request(r.app.mode === 'flat' ? 'contour' : 'flat'); r.tick(); } else r.app.noteReferenceReset();
        assert.equal(r.app.voice.speech.listening, false);
        assert.equal(r.app.voiceChrome.statusText.text, 'The view changed, so I stopped listening. Please try again.', change);
        assert.equal(texts.at(-1), r.app.voiceChrome.statusText.text, '2D and 3D agree');
      }
      // Speak A waits on availability; Speak B starts listening; A's late answer is ignored.
      let releaseA; const slow = new Promise(res => { releaseA = res; });
      const scope = fakeSpeechScope(); let first = true;
      r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope, probe: async (...args) => { if (first) { first = false; await slow; } return { status: 'available', constructorName: 'SpeechRecognition' }; } });
      const a = r.app.voice.listen(); await flush();
      await r.app.voice.listen(); assert.equal(r.app.voice.speech.listening, true);
      releaseA(); await a; await flush();
      assert.equal(r.app.voiceChrome.statusText.text, 'Listening…', 'B still listening is what is shown');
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
      await r.app.voice.listen(); assert.equal(log, 'Listening…');
      r.app.request(mode === 'flat' ? 'contour' : 'flat'); r.tick();
      const stale = 'The view changed, so I stopped listening. Please try again.';
      assert.equal(log, stale, '2D keeps the cancel message'); assert.equal(r.app.voiceChrome.statusText.text, stale);
      // A plain switch with no voice clears an old notice as before.
      r.app.view.dispatchEvent({ type: 'notice', text: 'Place' }); log = 'Place';
      r.app.request(mode); r.tick();
      assert.equal(log, '', 'plain switch clears the old notice');
    } finally { r.app.dispose(); }
  }
});

test('English is the app setting: recognizer, Speak label, status lines and the labels a question shows are English', async () => {
  const r = rig();
  try {
    assert.equal(VOICE_LANG, 'en-US'); assert.equal(r.app.voice.voice.lang, 'en-US');
    assert.equal(r.app.voiceChrome.button.label.text, 'Speak', '3D Speak button');
    await r.enter();
    const ctx = r.app.voice.context();
    assert.equal(ctx.targets[0].label, 'Catalog'); assert.equal(ctx.places[0].label, 'My desk');
    const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
    await r.app.voice.listen();
    assert.deepEqual(scope.calls.available.at(-1), { langs: ['en-US'], processLocally: true });
    assert.equal(scope.instances[0].lang, 'en-US'); assert.equal(scope.calls.install, 0);
    assert.equal(r.app.voiceChrome.statusText.text, 'Listening…');
    r.app.voice.cancel();
    assert.equal(r.say('Delete the catalog').reason, 'disabled');
    assert.equal(r.app.voiceChrome.statusText.text, 'Delete isn’t available yet.');
    assert.equal(r.say('Go back').reason, 'at-root');
    assert.equal(r.app.voiceChrome.statusText.text, 'You’re already on the first screen.');
    // A Korean sentence is not a command in the English setting.
    assert.equal(r.say('뒤로').reason, 'unknown'); assert.match(r.app.voiceChrome.statusText.text, /^Sorry, I didn’t get that\./);
  } finally { r.app.dispose(); }
});

test('Korean regression: with voiceLang ko-KR the original Korean commands, labels and copy still work', async () => {
  const r = rig({ voiceLang: 'ko-KR' });
  try {
    assert.equal(r.app.voice.voice.lang, 'ko-KR');
    assert.equal(r.app.voiceChrome.button.label.text, '말하기');
    r.tick(); r.open('Sofas');
    assert.equal(r.say('뒤로').type, 'intent'); r.tick(30); assert.equal(r.path(), 'Catalog');
    assert.equal(r.say('뒤로').reason, 'at-root'); assert.equal(r.app.voiceChrome.statusText.text, '이미 첫 화면이에요.');
    await r.enter();
    const ctx = r.app.voice.context();
    assert.equal(ctx.targets[0].label, '카탈로그'); assert.equal(ctx.places[0].label, '내 책상');
    assert.deepEqual(r.say('내 책상 위에 카탈로그 열어줘').outcome, { ok: true }); assert.equal(r.app.desk.place.state, 'attached');
    const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
    await r.app.voice.listen();
    assert.equal(scope.instances[0].lang, 'ko-KR'); assert.equal(r.app.voiceChrome.statusText.text, '듣는 중…');
  } finally { r.app.dispose(); }
});

// Review 3, item 1: a capture that began on one Catalog page never runs on
// another. Navigation by row (event), by a direct page change (no event) and
// away-and-back all retire it; a fresh Speak afterwards runs once.
for (const mode of ['contour', 'flat']) test(`${mode}: a final "go back" from a capture begun on the root page runs nothing after the Catalog moved to Sofas`, async () => {
  const navigations = {
    'row select': r => { const c = r.app.view.catalog, level = c.levels.at(-1), i = level.item.items.findIndex(x => x.label === 'Sofas'); level.rows[i].dispatchEvent({ type: 'select' }); r.tick(60); },
    'direct page change': r => r.open('Sofas'),
    'there and back': r => { r.open('Sofas'); r.app.view.catalog.back(); r.tick(30); r.open('Sofas'); },
  };
  for (const [how, navigate] of Object.entries(navigations)) {
    const r = rig({ mode });
    try {
      r.tick();
      const catalog = r.app.view.catalog, backs = []; catalog.addEventListener('back', () => backs.push(1));
      const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
      await r.app.voice.listen(); assert.equal(r.app.voice.speech.listening, true, how);
      const rec = scope.instances[0];
      rec.emitInterim('go back');
      navigate(r); assert.equal(r.path(), 'Catalog/Sofas', `${how}: navigated`);
      const before = backs.length;
      rec.emitFinal('go back'); r.tick(30);
      assert.equal(r.path(), 'Catalog/Sofas', `${how}: the late final changed nothing`);
      assert.equal(backs.length, before, `${how}: Back ran 0 times`);
      assert.notEqual(r.app.voice.last?.outcome?.ok, true, `${how}: no success reported`);
      // A fresh Speak on the Sofas page goes back exactly once.
      const fresh = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope: fresh });
      await r.app.voice.listen(); fresh.instances[0].emitFinal('go back'); r.tick(30);
      assert.equal(r.path(), 'Catalog', `${how}: fresh Speak runs`); assert.equal(backs.length, before + 1, `${how}: once`);
      assert.deepEqual(r.app.voice.last?.outcome, { ok: true }, `${how}: reported once as a success`);
      assert.equal(r.app.voiceChrome.statusText.text, '', `${how}: its own Back does not show the stale line`);
    } finally { r.app.dispose(); }
  }
});

test('review 3: catalog names are per language; the English extra is not accepted in Korean', () => {
  const ko = rig({ voiceLang: 'ko-KR' }), en = rig();
  try {
    ko.tick(); en.tick(); ko.open('Sofas'); en.open('Sofas');
    assert.ok(!ko.app.voice.context().targets[0].aliases.includes('furniture catalog'));
    assert.notEqual(ko.say('furniture catalog에서 뒤로 가 줘').type, 'intent'); assert.equal(ko.path(), 'Catalog/Sofas');
    assert.equal(ko.say('카탈로그에서 뒤로 가 줘').type, 'intent', 'original Korean names still work');
    assert.equal(en.say('Go back in the furniture catalog').type, 'intent'); en.tick(30); assert.equal(en.path(), 'Catalog');
  } finally { ko.app.dispose(); en.app.dispose(); }
});

test('review 3: the 2D voice copy (input lang, label, example, Speak title and help) follows the voice language', () => {
  const page = () => { const els = Object.fromEntries(['voice-text', 'voice-text-label', 'speak', 'voice-help'].map(id => [id, { id }])); return { els, $: id => els[id] }; };
  for (const [voiceLang, want] of [[undefined, { lang: 'en', placeholder: 'Try “Go back”', speak: 'Speak', title: /English/, help: /in English, e\.g\. “Go back”/ }], ['ko-KR', { lang: 'ko', placeholder: '예: 뒤로', speak: '말하기', title: /Korean/, help: /“뒤로”/ }]]) {
    const r = rig(voiceLang ? { voiceLang } : {});
    try {
      const { els, $ } = page(); applyVoiceCopy($, r.app.voice.lang);
      assert.equal(els['voice-text'].lang, want.lang); assert.equal(els['voice-text'].placeholder, want.placeholder);
      assert.equal(els.speak.textContent, want.speak); assert.equal(els.speak.textContent, r.app.voiceChrome.button.label.text, '2D and 3D Speak agree');
      assert.match(els.speak.title, want.title); assert.match(els['voice-help'].textContent, want.help);
    } finally { r.app.dispose(); }
  }
  // The static page (before main.js runs) carries the English copy verbatim.
  const html = readFileSync(new URL('../demo/app/index.html', import.meta.url), 'utf8'), en = VOICE_2D_COPY.en;
  for (const text of [`lang="${en.inputLang}"`, `placeholder="${en.placeholder}"`, `title="${en.speakTitle}"`, `>${en.inputLabel}</label>`, `<p id="voice-help">${en.help}</p>`]) assert.ok(html.includes(text), text);
});

// Re-review 6: while a question waits, XR says to press Speak again to answer
// (line 2, quieter, under the Speak button); 2D says to type or press Speak.
for (const [voiceLang, want] of [
  ['en-US', { prompt: 'Where should I open it?', xr: 'Press Speak to answer.', twoD: 'Type your answer or press Speak.', answer: 'My desk' }],
  ['ko-KR', { prompt: '어디에 열까요?', xr: '말하기를 눌러 답해 주세요.', twoD: '답을 입력하거나 말하기를 눌러 주세요.', answer: '내 책상' }],
]) test(`${voiceLang}: a waiting question shows how to answer in XR and in 2D; the hint leaves with the question`, async () => {
  const r = rig({ voiceLang });
  try {
    const copy = VOICE_2D_COPY[voiceLang.slice(0, 2)]; let log = '';
    r.app.addEventListener('voice', e => { if (e.text !== null) log = voiceLogText(e, copy); }); // main.js
    await r.enter();
    const chrome = r.app.voiceChrome;
    assert.equal(r.say(voiceLang === 'en-US' ? 'Open the catalog' : '카탈로그 열어 줘').type, 'question');
    assert.equal(chrome.statusText.text, `${want.prompt}\n${want.xr}`, 'XR: question, then the hint');
    assert.equal(chrome.answering, true); assert.equal(chrome.statusText.colorRanges[want.prompt.length], 0xb3bcc7, 'hint is the quieter line');
    assert.equal(log, `${want.prompt} ${want.twoD}`, '2D: type or Speak');
    assert.ok(!log.includes(want.xr), '2D never says the XR-only hint');
    // Pressing Speak replaces it with Listening…; the spoken answer runs once.
    const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
    await r.app.voice.listen();
    assert.equal(chrome.answering, false); assert.ok(!chrome.statusText.text.includes(want.xr));
    scope.instances[0].emitFinal(want.answer);
    assert.deepEqual(r.app.voice.last?.outcome, { ok: true }); assert.equal(r.app.desk.place.state, 'attached');
    assert.equal(chrome.statusText.text, ''); assert.equal(chrome.answering, false); assert.equal(log, '');
    // A question cleared by a view change takes its hint with it.
    r.say(voiceLang === 'en-US' ? 'Open the catalog' : '카탈로그 열어 줘'); assert.equal(chrome.answering, true);
    r.app.request(r.app.mode === 'flat' ? 'contour' : 'flat'); r.tick();
    assert.equal(chrome.answering, false); assert.ok(!chrome.statusText.text.includes(want.xr), 'cleared with the question');
  } finally { r.app.dispose(); }
});

// Review 13: every app transition that changes what a voice command acts on,
// or whether it is shown, goes through one seam (AppSession.interruptInput,
// the Catalog's page events, desk events, AppVoice.observe). For each one,
// while listening: the earlier request runs 0 times, also when the change is
// undone before the final arrives (round trip), and a new Speak afterwards
// runs once on its first try. Both modes, both languages.
const goBack = { 'en-US': 'go back', 'ko-KR': '뒤로' };
const holdWindow = r => { const c = r.app.view.catalog; let held = null; Object.defineProperty(c.controls, 'held', { get: () => held, set() {}, configurable: true }); return v => { held = v; }; };
const TRANSITIONS = [
  { name: 'Catalog page (by hand)', apply: r => { r.app.view.catalog.back(); r.tick(30); }, undo: r => r.open('Sofas') },
  { name: 'Flat Dock menu', modes: ['flat'], apply: r => { r.app.view.dock.open(); r.tick(); }, undo: r => { r.app.view.dock.close(); r.tick(); } },
  { name: 'Flat Dock menu, open when Speak was pressed', modes: ['flat'], before: r => { r.app.view.dock.open(); r.tick(); }, apply: r => { r.app.view.dock.close(); r.tick(); } },
  { name: 'window held', apply: r => { (r.hold = holdWindow(r))({ id: 'hand', handle: r.app.view.catalog.levels[0].surface }); r.tick(); }, undo: r => { r.hold(null); r.tick(); } },
  { name: 'mode switch', apply: r => { r.app.request(r.app.mode === 'flat' ? 'contour' : 'flat'); r.tick(); }, undo: r => { r.app.request(r.startMode); r.tick(); } },
  { name: 'Reset room', apply: r => { r.app.request('reset'); r.tick(); } },
  { name: 'XR end / start', apply: r => { r.app.endXRSession(); r.tick(); }, undo: async r => { await r.enter(); } },
  { name: 'reference-space reset', apply: r => { r.app.noteReferenceReset(); r.tick(); } },
  { name: 'immersive off / on', apply: r => { r.app.setImmersive(false); r.tick(); }, undo: r => { r.app.setImmersive(true, r.camera); r.tick(); } },
  { name: 'session hidden / shown', apply: r => { r.app.suspendInput('hidden'); r.tick(); }, undo: r => { r.app.resumeInput('hidden'); r.tick(); } },
  { name: 'viewer pose lost / back', apply: r => { r.app.suspendInput('pose'); r.tick(); }, undo: r => { r.app.resumeInput('pose'); r.tick(); } },
  { name: 'desk registration started / cancelled', apply: r => { r.app.command({ action: 'register', place: 'desk' }); r.tick(); }, undo: r => { r.app.command({ action: 'cancel', place: 'desk' }); r.tick(); } },
  { name: 'Open on desk (button)', apply: async r => { r.app.command({ action: 'open', target: 'catalog', place: 'desk' }); await flush(); r.tick(3); } },
  { name: 'desk forgotten', apply: async r => { r.app.command({ action: 'forget', place: 'desk' }); await flush(); r.tick(); } },
];
for (const mode of ['contour', 'flat']) for (const lang of ['en-US', 'ko-KR']) test(`${mode} ${lang}: every app transition while listening voids the earlier request (one way and round trip); a new Speak runs once`, async () => {
  const rows = [];
  for (const t of TRANSITIONS) {
    if (t.modes && !t.modes.includes(mode)) continue;
    for (const roundTrip of t.undo ? [false, true] : [false]) {
      const label = `${t.name}${roundTrip ? ' (round trip)' : ''}`;
      const r = rig({ mode, voiceLang: lang }); r.startMode = mode;
      try {
        await r.enter(); r.open('Sofas');
        if (t.before) await t.before(r);
        const scope = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope });
        await r.app.voice.listen(); assert.equal(r.app.voice.speech.listening, true, `${label}: listening`);
        const rec = scope.instances[0]; rec.emitInterim(goBack[lang]);
        await t.apply(r);
        if (roundTrip) await t.undo(r);
        const before = r.path(), last = r.app.voice.last, backs = []; r.app.view.catalog.addEventListener('back', () => backs.push(1));
        rec.emitFinal(goBack[lang]); r.tick(30);
        assert.equal(r.path(), before, `${label}: the earlier request ran 0 times`); assert.equal(backs.length, 0, `${label}: no Back`);
        assert.ok(r.app.voice.last === last || r.app.voice.last?.outcome?.ok !== true, `${label}: no success reported`);
        // Back to a page with somewhere to go back to, then a new Speak.
        if (!roundTrip && t.undo) await t.undo(r);
        if (r.app.view.dock.opened) { r.app.view.dock.close(); r.tick(); }
        if (r.path() === 'Catalog') r.open('Sofas');
        const at = r.path(), fresh = fakeSpeechScope(); r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope: fresh });
        await r.app.voice.listen(); assert.equal(r.app.voice.speech.listening, true, `${label}: new Speak listens`);
        fresh.instances[0].emitFinal(goBack[lang]); r.tick(30);
        assert.deepEqual(r.app.voice.last?.outcome, { ok: true }, `${label}: new Speak runs on its first try (${JSON.stringify(r.app.voice.last)})`);
        assert.equal(r.path(), at.split('/').slice(0, -1).join('/'), `${label}: exactly one level`);
        rows.push(label);
      } finally { r.app.dispose(); }
    }
  }
  assert.equal(rows.length, mode === 'flat' ? 23 : 20, `cases run: ${rows.length}`);
});

test('review 13: a Speak still starting never covers a newer typed question with its late "Stopped listening."', async () => {
  for (const lang of ['en-US', 'ko-KR']) {
    const r = rig({ voiceLang: lang });
    try {
      await r.enter();
      let release; const gate = new Promise(res => { release = res; });
      r.app.voice.speech = new LocalSpeechInput({ voice: r.app.voice.voice, scope: fakeSpeechScope(), probe: async () => { await gate; return { status: 'available', constructorName: 'SpeechRecognition' }; } });
      const pending = r.app.voice.listen(); await flush();
      assert.equal(r.say(lang === 'en-US' ? 'Open the catalog' : '카탈로그 열어 줘').type, 'question');
      const shown = r.app.voiceChrome.statusText.text;
      assert.match(shown, lang === 'en-US' ? /^Where should I open it\?\nPress Speak to answer\.$/ : /^어디에 열까요\?\n말하기를 눌러 답해 주세요\.$/);
      release(); await pending; await flush();
      assert.ok(r.app.voice.voice.pendingQuestion, `${lang}: the question still waits`);
      assert.equal(r.app.voiceChrome.statusText.text, shown, `${lang}: and is still what the status line shows`);
    } finally { r.app.dispose(); }
  }
});
