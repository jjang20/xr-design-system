// R4 Korean voice/text commands for the Room planner app (I3 scope).
// No microphone, network, language pack or paid call is used: text and a
// fake Web Speech recognizer drive the same VoiceCommands path. App wiring
// (Flat/Contour back, desk placement) is I1's and is not exercised here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretUtterance, DEFAULT_POLICY } from '../demo/app/voice/interpret.js';
import { VoiceCommands } from '../demo/app/voice/VoiceCommands.js';
import { probeLocalSpeech, LocalSpeechInput } from '../demo/app/voice/localSpeech.js';
import { VOICE_MESSAGES, messageFor } from '../demo/app/voice/messages.js';
import {
  UTTERANCES, ONE_DESK, TWO_DESKS, PLACE_FAILURE_STATUSES,
  catalogTarget, desk, roomContext, deepFreeze, fakeSpeechScope,
} from '../demo/app/voice/fixtures.js';

const BACK = { action: 'back', target: 'catalog' };
const openOn = place => ({ action: 'open', target: 'catalog', place });
const interpret = (text, context = roomContext(), policy) => interpretUtterance(text, deepFreeze(context), policy);

// Test double for I1's executor: records calls and applies the visible
// effect (depth −1, placement) so the next snapshot reflects it.
function fakeApp({ depth = 2, places = ONE_DESK, actions = {}, start = 0, openable = true } = {}) {
  const state = { depth, places, openable, mode: 'contour', placed: null, calls: [], time: start, outcome: null };
  return {
    state,
    now: () => state.time,
    getContext: () => deepFreeze(roomContext({ mode: state.mode, targets: [catalogTarget({ depth: state.depth, openable: state.openable })], places: state.places, actions })),
    execute(intent, meta) {
      state.calls.push({ intent, meta });
      if (state.outcome) return state.outcome;
      if (intent.action === 'back') state.depth--;
      if (intent.action === 'open') state.placed = intent.place;
      if (intent.action === 'mode') state.mode = intent.mode;
      return { ok: true };
    },
  };
}

test('three research phrasings of back, plus spacing and order variants, are one back intent', () => {
  for (const text of UTTERANCES.back) {
    assert.deepEqual(interpret(text, roomContext({ targets: [catalogTarget({ depth: 2 })] })), { type: 'intent', intent: BACK }, text);
  }
});

test('back runs nothing at the root, while held, hidden behind the Dock menu, or when not exposed', () => {
  const cases = [
    [{ targets: [catalogTarget({ depth: 0 })] }, 'at-root'],
    [{ targets: [catalogTarget({ depth: 2, busy: true })] }, 'busy'],
    [{ targets: [catalogTarget({ depth: 2, visible: false })] }, 'hidden'],
    [{ targets: [catalogTarget({ depth: 2 })], actions: { back: false } }, 'unavailable'],
  ];
  for (const [over, reason] of cases) {
    assert.deepEqual(interpret('뒤로 가 줘', roomContext(over)), { type: 'unsupported', reason });
  }
});

test('desk phrasings with the same meaning open the same Catalog on the same desk, with no question', () => {
  for (const text of UTTERANCES.openOnDesk) {
    assert.deepEqual(interpret(text), { type: 'intent', intent: openOn('desk-main') }, text);
  }
});

test('a named desk among two is chosen directly; an unnamed desk among two asks once which desk', () => {
  const two = roomContext({ places: TWO_DESKS });
  assert.deepEqual(interpret('창가 책상에 카탈로그 열어 줘', two), { type: 'intent', intent: openOn('desk-window') });
  assert.deepEqual(interpret('카탈로그를 벽 쪽 책상 위에 띄워 줘', two), { type: 'intent', intent: openOn('desk-wall') });
  assert.deepEqual(interpret('창가 쪽 책상에 카탈로그 열어 줘', two), { type: 'intent', intent: openOn('desk-window') });
  assert.deepEqual(interpret('창가에 카탈로그 열어 줘', two), { type: 'intent', intent: openOn('desk-window') });
  assert.deepEqual(interpret('카탈로그 벽 쪽에 띄워 줘', two), { type: 'intent', intent: openOn('desk-wall') });
  const asked = interpret('내 책상 위에 카탈로그 열어줘', two);
  assert.equal(asked.type, 'question');
  assert.equal(asked.slot, 'place');
  assert.equal(asked.prompt, '어느 책상에 열까요?');
  assert.deepEqual(asked.options.map(o => o.id), ['desk-window', 'desk-wall']);
  assert.deepEqual(asked.pending, { action: 'open', target: 'catalog' });
});

test('missing, untracked or otherwise unready desks fail placement without a question or viewer fallback', () => {
  for (const status of PLACE_FAILURE_STATUSES) {
    const result = interpret('내 책상 위에 카탈로그 열어줘', roomContext({ places: [desk('desk-main', '내 책상', { status })] }));
    assert.deepEqual(result, { type: 'failure', reason: `place-${status}`, place: 'desk-main' }, status);
  }
  assert.deepEqual(interpret('내 책상 위에 카탈로그 열어줘', roomContext({ places: [] })), { type: 'failure', reason: 'place-missing' });
  assert.deepEqual(interpret('부엌 책상에 카탈로그 열어 줘', roomContext({ places: TWO_DESKS })), { type: 'failure', reason: 'place-missing' });
  const bothLost = TWO_DESKS.map(d => ({ ...d, status: 'untracked' }));
  assert.deepEqual(interpret('내 책상에 카탈로그 열어 줘', roomContext({ places: bothLost })), { type: 'failure', reason: 'place-untracked' });
  assert.deepEqual(interpret('카탈로그 열어 줘', roomContext({ places: [] })), { type: 'failure', reason: 'place-missing' });
});

test('"there" or an omitted place asks where; the sole-candidate policy is kept for comparison', () => {
  assert.equal(DEFAULT_POLICY.unspecifiedPlace, 'ask');
  for (const text of ['거기 열어 줘', '카탈로그 열어 줘', '저기에 띄워 줘']) {
    const one = interpret(text);
    assert.equal(one.type, 'question', text);
    assert.equal(one.prompt, '어디에 열까요?');
    assert.deepEqual(one.options.map(o => o.id), ['desk-main']);
  }
  assert.deepEqual(interpret('거기 열어 줘', roomContext(), { unspecifiedPlace: 'sole' }), { type: 'intent', intent: openOn('desk-main') });
  assert.equal(interpret('거기 열어 줘', roomContext({ places: TWO_DESKS }), { unspecifiedPlace: 'sole' }).type, 'question');
  const twoTargets = roomContext({ targets: [catalogTarget(), { id: 'notes', label: '메모', aliases: ['메모'], depth: 0, visible: true, busy: false }] });
  const which = interpret('거기 열어 줘', twoTargets);
  assert.equal(which.slot, 'target');
  assert.equal(which.prompt, '무엇을 열까요?');
});

test('cancel, negation, quotation, compound, spatial-relation and unknown phrases never become an intent', () => {
  const contexts = [roomContext({ targets: [catalogTarget({ depth: 2 })] }), roomContext({ places: TWO_DESKS, targets: [catalogTarget({ depth: 2 })] })];
  const expected = {
    cancel: r => r.type === 'cancel' && r.reason === 'cancel',
    negated: r => r.type === 'cancel' && r.reason === 'negated',
    quoted: r => r.type === 'unsupported' && r.reason === 'quoted',
    compound: r => r.type === 'unsupported' && r.reason === 'compound',
    relation: r => r.type === 'unsupported' && r.reason === 'relation',
    unknown: r => r.type === 'unsupported' && r.reason === 'unknown',
  };
  for (const context of contexts) for (const [group, check] of Object.entries(expected)) {
    for (const text of UTTERANCES[group]) {
      const result = interpret(text, context);
      assert.ok(check(result), `${group}: ${text} → ${JSON.stringify(result)}`);
    }
  }
  assert.deepEqual(interpret('아니, 뒤로 가 줘', contexts[0]), { type: 'cancel', reason: 'correction' });
  for (const text of ['', '   ', '음']) assert.deepEqual(interpret(text), { type: 'unsupported', reason: 'empty' });
});

test('mode switching maps to the existing mode request only when exposed; Delete stays disabled', () => {
  assert.deepEqual(interpret('플랫 모드로 바꿔 줘'), { type: 'intent', intent: { action: 'mode', mode: 'flat' } });
  assert.deepEqual(interpret('컨투어로 전환해'), { type: 'intent', intent: { action: 'mode', mode: 'contour' } });
  assert.deepEqual(interpret('모드를 플랫으로 바꿔'), { type: 'intent', intent: { action: 'mode', mode: 'flat' } });
  assert.deepEqual(interpret('플랫 모드로 바꿔 줘', roomContext({ actions: { mode: false } })), { type: 'unsupported', reason: 'unavailable' });
  assert.deepEqual(interpret('플랫 모드'), { type: 'unsupported', reason: 'unknown' });
  for (const text of ['삭제해', '지워 줘']) assert.deepEqual(interpret(text), { type: 'unsupported', reason: 'disabled' });
});

test('interpretation only reads the snapshot and is deterministic', () => {
  const context = deepFreeze(roomContext({ places: TWO_DESKS, targets: [catalogTarget({ depth: 2 })] }));
  const before = JSON.stringify(context);
  for (const text of Object.values(UTTERANCES).flat()) {
    assert.deepEqual(interpretUtterance(text, context), interpretUtterance(text, context));
  }
  assert.equal(JSON.stringify(context), before);
});

test('local text and fake ASR go through one path and execute the same intent', async () => {
  const app = fakeApp({ depth: 3 });
  const voice = new VoiceCommands(app);
  const typed = voice.submitText('이전 화면으로 가 줘');
  const scope = fakeSpeechScope();
  const asr = new LocalSpeechInput({ voice, scope });
  assert.deepEqual(await asr.start(), { ok: true });
  scope.instances[0].emitFinal('한 단계 돌아가 줘');
  assert.equal(typed.type, 'intent');
  assert.deepEqual(app.state.calls.map(c => c.intent), [BACK, BACK]);
  assert.deepEqual(app.state.calls.map(c => c.meta.source), ['text', 'asr']);
  assert.equal(app.state.depth, 1);
});

test('interim text never executes; duplicate finals execute once; an independent repeat executes again', () => {
  const app = fakeApp({ depth: 3 });
  const voice = new VoiceCommands(app);
  const u = voice.begin({ source: 'asr' });
  assert.equal(voice.interim(u, '뒤로').type, 'interim');
  assert.equal(app.state.calls.length, 0);
  assert.equal(voice.final(u, '뒤로').type, 'intent');
  assert.deepEqual(voice.final(u, '뒤로'), { type: 'ignored', reason: 'duplicate', utteranceId: u.id });
  assert.equal(app.state.calls.length, 1);
  voice.submitText('뒤로');
  assert.equal(app.state.calls.length, 2);
  assert.equal(app.state.depth, 1);
});

test('superseded, aborted and stale-scope finals execute nothing, and the next utterance still works', () => {
  const app = fakeApp({ depth: 3 });
  const voice = new VoiceCommands(app);
  voice.setScope({ session: 's1', view: 'v1' });
  const a = voice.begin(), b = voice.begin();
  assert.equal(voice.final(a, '뒤로').reason, 'superseded');
  voice.abort(b);
  assert.equal(voice.final(b, '뒤로').reason, 'aborted');
  const c = voice.begin();
  voice.setScope({ session: 's1', view: 'v2' });
  assert.equal(voice.final(c, '뒤로').reason, 'stale');
  voice.setScope({ session: 's1', view: 'v2' }); // same scope again does not invalidate
  const d = voice.begin();
  voice.setScope({ session: 's1', view: 'v2' });
  assert.equal(voice.final(d, '뒤로').type, 'intent');
  assert.equal(app.state.calls.length, 1);
});

test('a question executes nothing; an answer is re-validated and runs once', () => {
  const app = fakeApp({ places: TWO_DESKS });
  const voice = new VoiceCommands(app);
  assert.equal(voice.submitText('내 책상 위에 카탈로그 열어줘').type, 'question');
  assert.equal(app.state.calls.length, 0);
  assert.equal(voice.pendingQuestion.slot, 'place');
  const answer = voice.submitText('창가 책상');
  assert.deepEqual(answer.intent, openOn('desk-window'));
  assert.equal(voice.pendingQuestion, null);
  assert.equal(app.state.calls.length, 1);
  assert.equal(app.state.placed, 'desk-window');
  voice.submitText('카탈로그 내 책상에 올려 줘');
  assert.deepEqual(voice.submitText('벽 쪽에요').intent, openOn('desk-wall'));
  voice.submitText('내 책상에 카탈로그 열어 줘');
  assert.deepEqual(voice.submitText('창가 책상에 카탈로그 열어 줘').intent, openOn('desk-window'));
  assert.equal(app.state.calls.length, 3);
});

test('cancel, unrelated, unresolved, vanished, unready and expired answers run nothing; the next independent command does', () => {
  const ask = (app, voice) => { voice.submitText('내 책상에 카탈로그 열어 줘'); assert.ok(voice.pendingQuestion); };
  const app = fakeApp({ places: TWO_DESKS, depth: 2 });
  const voice = new VoiceCommands({ ...app, questionTimeoutMs: 8000 });
  ask(app, voice);
  assert.equal(voice.submitText('취소').type, 'cancel');
  ask(app, voice);
  assert.deepEqual(voice.submitText('뒤로').reason, 'unrelated-answer');
  assert.equal(voice.pendingQuestion, null);
  assert.equal(voice.submitText('뒤로').type, 'intent');
  ask(app, voice);
  assert.equal(voice.submitText('책상').reason, 'unresolved-answer');
  ask(app, voice);
  app.state.places = [TWO_DESKS[1]];
  assert.deepEqual(voice.submitText('창가 책상').reason, 'candidate-gone');
  app.state.places = TWO_DESKS;
  ask(app, voice);
  app.state.places = [{ ...TWO_DESKS[0], status: 'untracked' }, TWO_DESKS[1]];
  assert.deepEqual(voice.submitText('창가 책상'), { type: 'failure', reason: 'place-untracked', place: 'desk-window', utteranceId: voice.lastUtteranceId, source: 'text' });
  app.state.places = TWO_DESKS;
  ask(app, voice);
  app.state.time = 8001;
  assert.equal(voice.submitText('창가 책상').reason, 'expired');
  assert.equal(voice.pendingQuestion, null);
  assert.equal(app.state.calls.length, 1); // only the independent "뒤로"
});

test('scope change and per-frame update drop a pending question', () => {
  const app = fakeApp({ places: TWO_DESKS });
  const events = [];
  const voice = new VoiceCommands({ ...app, questionTimeoutMs: 5000 });
  voice.subscribe(e => events.push(e.type === 'question-cleared' ? `cleared:${e.reason}` : e.type));
  voice.submitText('내 책상에 카탈로그 열어 줘');
  voice.setScope({ session: 's2' });
  assert.equal(voice.pendingQuestion, null);
  assert.equal(voice.submitText('창가 책상').reason, 'unknown');
  voice.submitText('내 책상에 카탈로그 열어 줘');
  app.state.time = 5001; voice.update();
  assert.equal(voice.pendingQuestion, null);
  assert.ok(events.includes('cleared:scope') && events.includes('cleared:expired'));
  assert.ok(events.includes('question'));
  assert.equal(app.state.calls.length, 0);
});

test('executor refusal, executor error and unreadable context are failures with exactly one attempt', () => {
  const app = fakeApp();
  app.state.outcome = { ok: false, reason: 'pose-stale' };
  const voice = new VoiceCommands(app);
  const refused = voice.submitText('내 책상 위에 카탈로그 열어줘');
  assert.equal(refused.type, 'failure'); assert.equal(refused.reason, 'pose-stale');
  assert.deepEqual(refused.intent, openOn('desk-main'));
  assert.equal(app.state.calls.length, 1);
  const throwing = new VoiceCommands({ getContext: app.getContext, execute() { throw new Error('boom'); } });
  assert.equal(throwing.submitText('뒤로').reason, 'execute-error');
  const blind = new VoiceCommands({ getContext() { throw new Error('gone'); }, execute: app.execute });
  assert.equal(blind.submitText('뒤로').reason, 'context-error');
  assert.equal(app.state.calls.length, 1);
  blind.dispose();
  assert.equal(blind.submitText('뒤로').reason, 'closed');
});

test('probe reports each recognizer state without writing to it, downloading, or creating a recognizer', async () => {
  assert.equal((await probeLocalSpeech({})).status, 'no-recognizer');
  const noLocal = fakeSpeechScope({ processLocally: false });
  const ownBefore = Object.getOwnPropertyNames(noLocal.SpeechRecognition.prototype);
  assert.equal((await probeLocalSpeech(noLocal)).status, 'no-local-option');
  assert.deepEqual(Object.getOwnPropertyNames(noLocal.SpeechRecognition.prototype), ownBefore);
  assert.equal((await probeLocalSpeech(fakeSpeechScope({ noAvailabilityQuery: true }))).status, 'no-availability-query');
  assert.equal((await probeLocalSpeech(fakeSpeechScope({ availableThrows: new Error('denied') }))).status, 'query-rejected');
  for (const status of ['unavailable', 'downloadable', 'downloading', 'available']) {
    const scope = fakeSpeechScope({ available: status });
    assert.equal((await probeLocalSpeech(scope)).status, status);
    assert.deepEqual(scope.calls.available, [{ langs: ['ko-KR'], processLocally: true }]);
    assert.equal(scope.calls.install, 0);
    assert.equal(scope.instances.length, 0);
  }
  const prefixed = fakeSpeechScope({ prefixed: true });
  assert.deepEqual(await probeLocalSpeech(prefixed), { status: 'available', constructorName: 'webkitSpeechRecognition' });
});

test('adapter refuses to listen without guaranteed on-device ko-KR, and never falls back to default recognition', async () => {
  for (const options of [{ available: 'downloadable' }, { available: 'downloading' }, { available: 'unavailable' }, { processLocally: false }]) {
    const scope = fakeSpeechScope(options);
    const app = fakeApp();
    const asr = new LocalSpeechInput({ voice: new VoiceCommands(app), scope });
    const started = await asr.start();
    assert.equal(started.ok, false);
    assert.equal(scope.instances.length, 0, JSON.stringify(options));
    assert.equal(scope.calls.install, 0);
    assert.ok(messageFor(started.reason), started.reason);
  }
  const lying = fakeSpeechScope({ ignoresLocalFlag: true });
  const app = fakeApp();
  const started = await new LocalSpeechInput({ voice: new VoiceCommands(app), scope: lying }).start();
  assert.deepEqual(started, { ok: false, reason: 'no-local-option' });
  assert.equal(lying.instances[0].started, false);
});

test('adapter maps start failure, permission denial, silence and end-without-result to failures with no action', async () => {
  const app = fakeApp({ depth: 3 });
  const voice = new VoiceCommands(app);
  const results = [];
  voice.subscribe(e => { if (e.type === 'result') results.push(e.result.reason ?? e.result.type); });
  const broken = new LocalSpeechInput({ voice, scope: fakeSpeechScope({ startThrows: new Error('busy') }) });
  assert.deepEqual(await broken.start(), { ok: false, reason: 'start-failed' });
  const scope = fakeSpeechScope();
  const asr = new LocalSpeechInput({ voice, scope });
  for (const [drive, reason] of [[r => r.emitError('not-allowed'), 'asr-not-allowed'], [r => r.emitError('no-speech'), 'asr-no-speech'], [r => r.emitEnd(), 'asr-no-result']]) {
    await asr.start();
    const rec = scope.instances.at(-1);
    drive(rec);
    rec.emitFinal('뒤로'); // a late result after the error is closed
    assert.equal(results.at(-1) === 'closed' ? results.at(-2) : results.at(-1), reason);
  }
  assert.deepEqual(results.slice(0, 1), ['asr-start-failed']);
  assert.equal(app.state.calls.length, 0);
});

test('adapter cancel, a cancel during the probe, and session end retire results; the next listen still works', async () => {
  const app = fakeApp({ depth: 3 });
  const voice = new VoiceCommands(app);
  const scope = fakeSpeechScope();
  const asr = new LocalSpeechInput({ voice, scope });
  const pending = asr.start(); asr.cancel();
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' });
  assert.equal(scope.instances.length, 0);
  await asr.start();
  const first = scope.instances[0];
  first.emitInterim('뒤로'); asr.cancel();
  assert.equal(first.aborted, true);
  first.emitFinal('뒤로');
  voice.setScope({ session: 'xr-1' });
  await asr.start();
  const second = scope.instances[1];
  voice.setScope({ session: null }); // XR session ended
  second.emitFinal('뒤로');
  assert.equal(app.state.calls.length, 0);
  await asr.start();
  scope.instances[2].emitFinal('뒤로');
  assert.equal(app.state.calls.length, 1);
  asr.dispose();
  assert.deepEqual(await asr.start(), { ok: false, reason: 'closed' });
});

test('every reason the module can report has Korean copy', () => {
  const reasons = ['at-root', 'busy', 'hidden', 'unavailable', 'disabled', 'quoted', 'compound', 'relation', 'unknown', 'empty',
    'not-found', 'unrelated-answer', 'unresolved-answer', 'candidate-gone', 'expired', 'execute-failed', 'execute-error', 'context-error',
    'place-missing', ...PLACE_FAILURE_STATUSES.map(s => `place-${s}`), 'asr-not-allowed', 'asr-no-speech', 'asr-no-result', 'asr-start-failed',
    'asr-audio-capture', 'asr-network', 'no-recognizer', 'no-local-option', 'no-availability-query', 'query-rejected', 'unknown-availability',
    'local-unavailable', 'local-downloadable', 'local-downloading', 'start-failed', 'cancelled', 'closed', 'stale', 'cancel', 'negated', 'correction'];
  for (const reason of reasons) assert.ok(messageFor(reason), reason);
  assert.ok(messageFor('asr-some-new-code')); // unknown recognizer codes still get a generic line
  assert.equal(typeof VOICE_MESSAGES['place-untracked'], 'string');
});

// PB review 2026-11-29, counterexample 1.
test('the sole offered desk can be chosen by its shown label or as "책상", after re-validation', () => {
  for (const answer of ['내 책상', '내 책상에요', '책상']) {
    const app = fakeApp();
    const voice = new VoiceCommands(app);
    const asked = voice.submitText('카탈로그 열어 줘');
    assert.equal(asked.prompt, '어디에 열까요?');
    assert.deepEqual(asked.options.map(o => o.label), ['내 책상']);
    assert.deepEqual(voice.submitText(answer).intent, openOn('desk-main'), answer);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], answer);
  }
  const lost = fakeApp();
  const voice = new VoiceCommands(lost);
  voice.submitText('카탈로그 열어 줘');
  lost.state.places = [desk('desk-main', '내 책상', { status: 'denied' })];
  assert.deepEqual(voice.submitText('내 책상').reason, 'place-denied');
  lost.state.places = ONE_DESK;
  assert.equal(voice.submitText('카탈로그 열어 줘').type, 'question');
  lost.state.places = [];
  assert.equal(voice.submitText('내 책상').reason, 'candidate-gone');
  const many = fakeApp({ places: TWO_DESKS });
  const several = new VoiceCommands(many);
  several.submitText('카탈로그 열어 줘');
  assert.equal(several.submitText('책상').reason, 'unresolved-answer');
  assert.equal(lost.state.calls.length + many.state.calls.length, 0);
  assert.equal(DEFAULT_POLICY.unspecifiedPlace, 'ask');
});

// PB review 2026-11-29, counterexample 2a.
test('distinct session objects with equal JSON are different scopes; the same object is not', () => {
  const app = fakeApp({ depth: 3 });
  const voice = new VoiceCommands(app);
  const sessionA = {}, sessionB = {};
  assert.equal(voice.setScope({ session: sessionA, view: 'v1', space: 0 }), true);
  const late = voice.begin({ source: 'asr' });
  assert.equal(voice.setScope({ session: sessionB, view: 'v1', space: 0 }), true);
  assert.equal(voice.final(late, '뒤로').reason, 'stale');
  assert.equal(voice.setScope({ session: sessionB, view: 'v1', space: 0 }), false);
  const kept = voice.begin({ source: 'asr' });
  voice.setScope({ session: sessionB, view: 'v1', space: 0 });
  assert.equal(voice.final(kept, '뒤로').type, 'intent');
  assert.equal(app.state.calls.length, 1);
});

// PB review 2026-11-29, counterexample 2b.
test('a listen pressed in one scope never starts a recognizer after the scope changes', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const scope = fakeSpeechScope({ available: gate });
  const app = fakeApp({ depth: 3 });
  const voice = new VoiceCommands(app);
  voice.setScope({ session: 'A' });
  const asr = new LocalSpeechInput({ voice, scope });
  const pressed = asr.start();
  voice.setScope({ session: 'B' });
  release('available');
  assert.deepEqual(await pressed, { ok: false, reason: 'stale' });
  assert.equal(scope.instances.length, 0);
  assert.equal(app.state.calls.length, 0);
  assert.deepEqual(await asr.start(), { ok: true });
  scope.instances[0].emitFinal('뒤로');
  assert.deepEqual(app.state.calls.map(c => c.intent), [BACK]);
});

// PB review 2026-11-29, counterexample 3.
test('a target that cannot open stays closed when named, and when an answer arrives after it stops being openable', () => {
  const closed = fakeApp({ openable: false });
  const voice = new VoiceCommands(closed);
  for (const text of ['내 책상에 열어 줘', '내 책상에 카탈로그 열어 줘', '목록 창을 내 책상 위에 띄워 줘']) {
    assert.deepEqual(voice.submitText(text).reason, 'unavailable', text);
  }
  assert.equal(closed.state.calls.length, 0);
  const later = fakeApp({ places: TWO_DESKS });
  const asking = new VoiceCommands(later);
  asking.submitText('내 책상에 카탈로그 열어 줘');
  later.state.openable = false;
  assert.equal(asking.submitText('창가 책상').reason, 'unavailable');
  asking.submitText('내 책상에 카탈로그 열어 줘');
  assert.equal(asking.submitText('창가 책상에 카탈로그 열어 줘').reason, 'unavailable');
  assert.equal(later.state.calls.length, 0);
  const open = fakeApp();
  new VoiceCommands(open).submitText('내 책상에 카탈로그 열어 줘');
  assert.deepEqual(open.state.calls.map(c => c.intent), [openOn('desk-main')]);
});

// PB review 2026-11-29, follow-up: modifier or pointing words alone are not a desk answer.
test('a sole offered desk is not chosen by modifier or pointing words without its name or the desk noun', () => {
  for (const answer of ['아까', '평소', '우리 집', '그', '거기', '소파']) {
    const app = fakeApp();
    const voice = new VoiceCommands(app);
    assert.equal(voice.submitText('카탈로그 열어 줘').type, 'question');
    const result = voice.submitText(answer);
    assert.equal(result.reason, 'unrelated-answer', answer);
    assert.equal(voice.pendingQuestion, null, answer);
    assert.equal(app.state.calls.length, 0, answer);
  }
});
