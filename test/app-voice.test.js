// R4 voice/text commands for the Room planner app (I3 scope): the original
// Korean ('ko-KR', the default when no lang is given) and English ('en-US',
// the 2026-12-04 demo setting, tests at the end of this file).
// No microphone, network, language pack or paid call is used: text and a
// fake Web Speech recognizer drive the same VoiceCommands path. App wiring
// (Flat/Contour back, desk placement) is I1's and is not exercised here.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { interpretUtterance, interpretAnswer, DEFAULT_POLICY } from '../demo/app/voice/interpret.js';
import { VoiceCommands } from '../demo/app/voice/VoiceCommands.js';
import { probeLocalSpeech, LocalSpeechInput } from '../demo/app/voice/localSpeech.js';
import {
  VOICE_MESSAGES, VOICE_MESSAGES_EN, QUESTION_PROMPTS, QUESTION_PROMPTS_EN, VOICE_LABELS_EN,
  messageFor, questionPromptsFor, voiceLabelsFor,
} from '../demo/app/voice/messages.js';
import { VOICE_LANG, resolveLang } from '../demo/app/voice/lang.js';
import * as voiceIndex from '../demo/app/voice/index.js';
import {
  UTTERANCES, UTTERANCES_EN, ONE_DESK, TWO_DESKS, TWO_DESKS_EN, APP_DESK, PLACE_FAILURE_STATUSES,
  catalogTarget, desk, roomContext, deepFreeze, fakeSpeechScope,
} from '../demo/app/voice/fixtures.js';

const BACK = { action: 'back', target: 'catalog' };
const openOn = place => ({ action: 'open', target: 'catalog', place });
const interpret = (text, context = roomContext(), policy) => interpretUtterance(text, deepFreeze(context), policy);

// Test double for I1's executor: records calls and applies the visible
// effect (depth −1, placement) so the next snapshot reflects it.
function fakeApp({ depth = 2, places = ONE_DESK, actions = {}, start = 0, openable = true, lang } = {}) {
  const state = { depth, places, openable, mode: 'contour', placed: null, calls: [], time: start, outcome: null };
  return {
    state,
    ...(lang ? { lang } : {}),
    now: () => state.time,
    getContext: () => deepFreeze(roomContext({ mode: state.mode, targets: [catalogTarget({ depth: state.depth, openable: state.openable })], places: state.places, actions })),
    execute(intent, meta) {
      state.calls.push({ intent, meta });
      // Test hook: runs once, inside the executor, for the first speech call.
      if (state.onExecute && meta.source === 'asr') { const hook = state.onExecute; state.onExecute = null; hook(intent, meta); }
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


// ---------------------------------------------------------------------------
// English ('en-US'), the language of the 2026-12-04 demo. Same module, same
// VoiceCommands path and safety rules; only `lang` differs.

const EN = { lang: 'en-US' };
const interpretEn = (text, context = roomContext(), policy) => interpretUtterance(text, deepFreeze(context), { ...policy, ...EN });
const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]/;
// The snapshot AppVoice.context() builds today: Korean labels, English
// aliases 'catalog' and 'desk'. Only `lang` changes for the demo.
const appContext = ({ depth = 2, status = 'ready' } = {}) => roomContext({ targets: [catalogTarget({ depth })], places: [{ ...APP_DESK, status }] });

test('en: the language is a setting; the demo value is en-US and omitting it keeps Korean', () => {
  assert.equal(VOICE_LANG, 'en-US');
  assert.equal(voiceIndex.VOICE_LANG, 'en-US');
  assert.equal(resolveLang(), 'ko-KR');
  assert.equal(new VoiceCommands(fakeApp()).lang, 'ko-KR');
  assert.equal(new VoiceCommands(fakeApp({ lang: 'en-US' })).lang, 'en-US');
  assert.equal(new VoiceCommands({ ...fakeApp(), policy: { lang: 'en-US' } }).lang, 'en-US');
  assert.throws(() => new VoiceCommands({ ...fakeApp(), lang: 'fr-FR' }), RangeError);
  // The grammar follows the setting: each language's phrase is unknown in the
  // other. (The Korean grammar has always accepted a bare "back"/"go back".)
  assert.equal(interpret('Open the catalog on my desk').reason, 'unknown');
  assert.equal(interpret('Back to the previous screen', roomContext({ targets: [catalogTarget({ depth: 2 })] })).reason, 'unknown');
  assert.equal(interpretEn('뒤로', roomContext({ targets: [catalogTarget({ depth: 2 })] })).reason, 'unknown');
  assert.deepEqual(interpret('뒤로', roomContext({ targets: [catalogTarget({ depth: 2 })] }), { lang: 'ko-KR' }), { type: 'intent', intent: BACK });
});

test('en: the two demo open phrasings and their case, punctuation and article variants open the Catalog on the desk with no question', () => {
  assert.ok(UTTERANCES_EN.openOnDesk.includes('Open the catalog on my desk'));
  assert.ok(UTTERANCES_EN.openOnDesk.includes('Bring up the catalog on my desk'));
  for (const text of UTTERANCES_EN.openOnDesk) {
    assert.deepEqual(interpretEn(text), { type: 'intent', intent: openOn('desk-main') }, text);
    assert.deepEqual(interpretEn(text, appContext()), { type: 'intent', intent: openOn('desk') }, `app snapshot: ${text}`);
  }
});

test('en: the two demo back phrasings and their variants are one back intent; root, held, hidden and unexposed run nothing', () => {
  assert.ok(UTTERANCES_EN.back.includes('Go back'));
  assert.ok(UTTERANCES_EN.back.includes('Back to the previous screen'));
  for (const text of UTTERANCES_EN.back) {
    assert.deepEqual(interpretEn(text, roomContext({ targets: [catalogTarget({ depth: 2 })] })), { type: 'intent', intent: BACK }, text);
    assert.deepEqual(interpretEn(text, appContext()), { type: 'intent', intent: BACK }, `app snapshot: ${text}`);
  }
  const cases = [
    [{ targets: [catalogTarget({ depth: 0 })] }, 'at-root'],
    [{ targets: [catalogTarget({ depth: 2, busy: true })] }, 'busy'],
    [{ targets: [catalogTarget({ depth: 2, visible: false })] }, 'hidden'],
    [{ targets: [catalogTarget({ depth: 2 })], actions: { back: false } }, 'unavailable'],
  ];
  for (const [over, reason] of cases) assert.deepEqual(interpretEn('Go back', roomContext(over)), { type: 'unsupported', reason });
});

test('en: a named desk is chosen directly; an ambiguous desk, an omitted place or two targets ask once, in English', () => {
  const two = roomContext({ places: TWO_DESKS_EN });
  assert.deepEqual(interpretEn('Open the catalog on the window desk', two), { type: 'intent', intent: openOn('desk-window') });
  assert.deepEqual(interpretEn('bring up the catalog on the wall side desk', two), { type: 'intent', intent: openOn('desk-wall') });
  assert.deepEqual(interpretEn('open the catalog on the window one', two), { type: 'intent', intent: openOn('desk-window') });
  assert.deepEqual(interpretEn('open the catalog on the kitchen desk', two), { type: 'failure', reason: 'place-missing' });
  const asked = interpretEn('Open the catalog on my desk', two);
  assert.equal(asked.type, 'question');
  assert.equal(asked.slot, 'place');
  assert.equal(asked.prompt, 'Which desk?');
  assert.deepEqual(asked.options.map(o => o.id), ['desk-window', 'desk-wall']);
  assert.deepEqual(asked.pending, { action: 'open', target: 'catalog' });
  for (const text of ['Open the catalog', 'open the catalog there', 'Put the catalog over there']) {
    const where = interpretEn(text);
    assert.equal(where.prompt, 'Where should I open it?', text);
    assert.deepEqual(where.options.map(o => o.id), ['desk-main'], text);
  }
  assert.deepEqual(interpretEn('open the catalog', roomContext(), { unspecifiedPlace: 'sole' }), { type: 'intent', intent: openOn('desk-main') });
  const twoTargets = roomContext({ targets: [catalogTarget(), { id: 'notes', label: 'Notes', aliases: ['notes'], depth: 0, visible: true, busy: false }] });
  assert.equal(interpretEn('open it on my desk', twoTargets).prompt, 'What should I open?');
  assert.deepEqual(interpretEn('open the notes on my desk', twoTargets), { type: 'intent', intent: { action: 'open', target: 'notes', place: 'desk-main' } });
  for (const status of PLACE_FAILURE_STATUSES) {
    assert.deepEqual(interpretEn('Open the catalog on my desk', appContext({ status })), { type: 'failure', reason: `place-${status}`, place: 'desk' }, status);
  }
});

test('en: cancel, negation, quotation, compound, spatial-relation and unknown phrases never become an intent', () => {
  const contexts = [roomContext({ targets: [catalogTarget({ depth: 2 })] }), roomContext({ places: TWO_DESKS_EN, targets: [catalogTarget({ depth: 2 })] })];
  const expected = {
    cancel: r => r.type === 'cancel' && r.reason === 'cancel',
    negated: r => r.type === 'cancel' && r.reason === 'negated',
    quoted: r => r.type === 'unsupported' && r.reason === 'quoted',
    compound: r => r.type === 'unsupported' && r.reason === 'compound',
    relation: r => r.type === 'unsupported' && r.reason === 'relation',
    unknown: r => r.type === 'unsupported' && r.reason === 'unknown',
  };
  for (const context of contexts) for (const [group, check] of Object.entries(expected)) {
    for (const text of UTTERANCES_EN[group]) {
      const result = interpretEn(text, context);
      assert.ok(check(result), `${group}: ${text} → ${JSON.stringify(result)}`);
    }
  }
  assert.deepEqual(interpretEn('No, go back', contexts[0]), { type: 'cancel', reason: 'correction' });
  assert.deepEqual(interpretEn('no wait, open the catalog on my desk', contexts[0]), { type: 'cancel', reason: 'correction' });
  for (const text of ['', '   ', 'um', 'Uh...']) assert.deepEqual(interpretEn(text), { type: 'unsupported', reason: 'empty' }, text);
  const context = deepFreeze(contexts[1]);
  const before = JSON.stringify(context);
  for (const text of Object.values(UTTERANCES_EN).flat()) {
    assert.deepEqual(interpretUtterance(text, context, EN), interpretUtterance(text, context, EN));
  }
  assert.equal(JSON.stringify(context), before);
});

test('en: mode switching maps to the existing mode request only when exposed; Delete stays disabled', () => {
  assert.deepEqual(interpretEn('Switch to flat mode'), { type: 'intent', intent: { action: 'mode', mode: 'flat' } });
  assert.deepEqual(interpretEn('change to Contour'), { type: 'intent', intent: { action: 'mode', mode: 'contour' } });
  assert.deepEqual(interpretEn('switch back to contour mode'), { type: 'intent', intent: { action: 'mode', mode: 'contour' } });
  assert.deepEqual(interpretEn('Switch to flat mode', roomContext({ actions: { mode: false } })), { type: 'unsupported', reason: 'unavailable' });
  for (const text of ['Delete it', 'remove the catalog']) assert.deepEqual(interpretEn(text), { type: 'unsupported', reason: 'disabled' }, text);
});

test('en: typed text and fake en-US speech take one path; the recognizer is asked for on-device en-US only', async () => {
  const app = fakeApp({ depth: 3, lang: 'en-US' });
  const voice = new VoiceCommands(app);
  assert.equal(voice.submitText('Back to the previous screen').type, 'intent');
  const scope = fakeSpeechScope();
  const asr = new LocalSpeechInput({ voice, scope });
  assert.equal(asr.lang, 'en-US', 'inherits the VoiceCommands language');
  assert.deepEqual(await asr.start(), { ok: true });
  assert.deepEqual(scope.calls.available, [{ langs: ['en-US'], processLocally: true }]);
  assert.equal(scope.instances[0].lang, 'en-US');
  assert.equal(scope.instances[0].processLocally, true);
  assert.equal(scope.calls.install, 0);
  scope.instances[0].emitFinal('Go back');
  assert.deepEqual(app.state.calls.map(c => [c.intent, c.meta.source]), [[BACK, 'text'], [BACK, 'asr']]);
  assert.equal(app.state.depth, 1);
  assert.equal(new LocalSpeechInput({ voice, scope, lang: 'ko-KR' }).lang, 'ko-KR', 'an explicit lang wins');
  const open = fakeApp({ lang: 'en-US' });
  assert.deepEqual(new VoiceCommands(open).submitText('Open the catalog on my desk').outcome, { ok: true });
  assert.deepEqual(open.state.calls.map(c => c.intent), [openOn('desk-main')]);
});

test('en: interim never executes; a duplicate final executes once; an independent repeat executes again', () => {
  const app = fakeApp({ depth: 3, lang: 'en-US' });
  const voice = new VoiceCommands(app);
  const u = voice.begin({ source: 'asr' });
  assert.equal(voice.interim(u, 'Go back').type, 'interim');
  assert.equal(app.state.calls.length, 0);
  assert.equal(voice.final(u, 'Go back').type, 'intent');
  assert.deepEqual(voice.final(u, 'Go back'), { type: 'ignored', reason: 'duplicate', utteranceId: u.id });
  assert.deepEqual(voice.final(u, 'Open the catalog on my desk'), { type: 'ignored', reason: 'duplicate', utteranceId: u.id });
  assert.equal(app.state.calls.length, 1);
  voice.submitText('Go back');
  assert.equal(app.state.calls.length, 2);
});

test('en: cancelled, superseded, stale-scope and late finals execute nothing; the next utterance still works', async () => {
  const app = fakeApp({ depth: 3, lang: 'en-US' });
  const voice = new VoiceCommands(app);
  voice.setScope({ session: 's1', view: 'v1' });
  const a = voice.begin(), b = voice.begin();
  assert.equal(voice.final(a, 'Go back').reason, 'superseded');
  voice.abort(b);
  assert.equal(voice.final(b, 'Open the catalog on my desk').reason, 'aborted');
  const c = voice.begin();
  voice.setScope({ session: 's1', view: 'v2' });
  assert.equal(voice.final(c, 'Go back').reason, 'stale');
  const d = voice.begin({ source: 'asr' });
  voice.error(d, 'no-speech');
  assert.equal(voice.final(d, 'Go back').reason, 'closed', 'a result after the recognizer error');
  assert.equal(app.state.calls.length, 0);

  // Through the adapter: cancel during the probe, cancel while listening,
  // a final after the recognizer ended, and a final after the XR session ended.
  const scope = fakeSpeechScope();
  const asr = new LocalSpeechInput({ voice, scope });
  const pending = asr.start(); asr.cancel();
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' });
  await asr.start();
  scope.instances[0].emitInterim('Go back'); asr.cancel();
  scope.instances[0].emitFinal('Go back');
  await asr.start();
  scope.instances[1].emitEnd();
  scope.instances[1].emitFinal('Open the catalog on my desk');
  await asr.start();
  voice.setScope({ session: null });
  scope.instances[2].emitFinal('Go back');
  assert.equal(app.state.calls.length, 0);
  assert.equal(app.state.placed, null);
  await asr.start();
  scope.instances[3].emitFinal('Go back');
  assert.deepEqual(app.state.calls.map(c => c.intent), [BACK]);
});

test('en: a question executes nothing; an answer is re-validated and runs once; bad, late or cancelled answers run nothing', () => {
  const app = fakeApp({ places: TWO_DESKS_EN, depth: 2, lang: 'en-US' });
  const voice = new VoiceCommands({ ...app, questionTimeoutMs: 8000 });
  const ask = () => { assert.equal(voice.submitText('Open the catalog on my desk').prompt, 'Which desk?'); };
  ask();
  assert.equal(app.state.calls.length, 0);
  assert.deepEqual(voice.submitText('The window one').intent, openOn('desk-window'));
  assert.equal(voice.pendingQuestion, null);
  ask();
  assert.deepEqual(voice.submitText('on the wall desk, please').intent, openOn('desk-wall'));
  ask();
  assert.deepEqual(voice.submitText('Open the catalog on the window desk').intent, openOn('desk-window'));
  assert.equal(app.state.calls.length, 3);
  ask();
  assert.deepEqual(voice.submitText('Never mind'), { type: 'cancel', reason: 'cancel', utteranceId: voice.lastUtteranceId, source: 'text' });
  ask();
  assert.equal(voice.submitText('Go back').reason, 'unrelated-answer');
  ask();
  assert.equal(voice.submitText('desk').reason, 'unresolved-answer');
  ask();
  assert.equal(voice.submitText('that one').reason, 'unrelated-answer');
  ask();
  app.state.places = [TWO_DESKS_EN[1]];
  assert.equal(voice.submitText('window desk').reason, 'candidate-gone');
  app.state.places = TWO_DESKS_EN;
  ask();
  app.state.places = [{ ...TWO_DESKS_EN[0], status: 'untracked' }, TWO_DESKS_EN[1]];
  assert.equal(voice.submitText('window desk').reason, 'place-untracked');
  app.state.places = TWO_DESKS_EN;
  ask();
  app.state.time = 8001;
  assert.equal(voice.submitText('window desk').reason, 'expired');
  assert.equal(voice.pendingQuestion, null);
  assert.equal(app.state.calls.length, 3);
  assert.equal(voice.submitText('Go back').type, 'intent', 'the next independent command runs');
});

test('en: the sole offered desk can be chosen as "my desk" or "desk"; modifier or pointing words alone cannot', () => {
  for (const answer of ['my desk', 'Desk.', 'on my desk', 'the desk', 'desk please']) {
    const app = fakeApp({ places: [APP_DESK], lang: 'en-US' });
    const voice = new VoiceCommands(app);
    assert.equal(voice.submitText('Open the catalog').prompt, 'Where should I open it?');
    assert.deepEqual(voice.submitText(answer).intent, openOn('desk'), answer);
    assert.equal(app.state.calls.length, 1, answer);
  }
  for (const answer of ['that', 'there', 'the usual', 'the sofa']) {
    const app = fakeApp({ lang: 'en-US' });
    const voice = new VoiceCommands(app);
    voice.submitText('Open the catalog');
    assert.equal(voice.submitText(answer).reason, 'unrelated-answer', answer);
    assert.equal(app.state.calls.length, 0, answer);
  }
  const twoTargets = roomContext({ targets: [catalogTarget(), { id: 'notes', label: 'Notes', aliases: ['notes'], depth: 0, visible: true, busy: false }] });
  const which = interpretUtterance('open it on my desk', twoTargets, EN);
  assert.deepEqual(interpretAnswer('the catalog window', which, twoTargets, EN), { type: 'intent', intent: openOn('desk-main') });
  assert.equal(interpretAnswer('the sofa', which, twoTargets, EN).reason, 'unrelated-answer');
});

test('en: every reason, question and voice label has short English copy; Korean stays the default', () => {
  const reasons = ['at-root', 'busy', 'hidden', 'unavailable', 'disabled', 'quoted', 'compound', 'relation', 'unknown', 'empty',
    'not-found', 'unrelated-answer', 'unresolved-answer', 'candidate-gone', 'expired', 'execute-failed', 'execute-error', 'context-error',
    'place-missing', ...PLACE_FAILURE_STATUSES.map(s => `place-${s}`), 'asr-not-allowed', 'asr-no-speech', 'asr-no-result', 'asr-start-failed',
    'asr-audio-capture', 'asr-network', 'no-recognizer', 'no-local-option', 'no-availability-query', 'query-rejected', 'unknown-availability',
    'local-unavailable', 'local-downloadable', 'local-downloading', 'start-failed', 'cancelled', 'closed', 'stale', 'cancel', 'negated', 'correction'];
  assert.deepEqual(Object.keys(VOICE_MESSAGES_EN).sort(), Object.keys(VOICE_MESSAGES).sort(), 'same reasons in both languages');
  for (const reason of reasons) {
    const line = messageFor(reason, 'en-US');
    assert.ok(line && !HANGUL.test(line) && line.length <= 100, `${reason}: ${line}`);
    assert.equal(messageFor(reason), VOICE_MESSAGES[reason] ?? messageFor(reason, 'ko-KR'), `default stays Korean: ${reason}`);
  }
  assert.ok(!HANGUL.test(messageFor('asr-some-new-code', 'en-US')));
  assert.equal(messageFor('constructor', 'en-US'), null);
  for (const prompts of [QUESTION_PROMPTS_EN, questionPromptsFor('en-US')]) {
    for (const line of Object.values(prompts)) assert.ok(!HANGUL.test(line) && line.endsWith('?'), line);
  }
  assert.equal(questionPromptsFor(), QUESTION_PROMPTS);
  assert.deepEqual(voiceLabelsFor('en-US'), VOICE_LABELS_EN);
  assert.deepEqual(VOICE_LABELS_EN, { speak: 'Speak', listening: 'Listening…', answerHint: 'Press Speak to answer.' });
  assert.equal(voiceLabelsFor().listening, '듣는 중…');
  const voice = new VoiceCommands(fakeApp({ lang: 'en-US' }));
  assert.equal(voice.message('cancelled'), 'Stopped listening.');
  assert.equal(voice.message('local-unavailable'), 'English speech recognition isn’t available on this device. Use your hands or controllers instead.');
  assert.equal(new VoiceCommands(fakeApp()).message('cancelled'), '듣기를 취소했어요.');
});


// ---------------------------------------------------------------------------
// Review fixes, 2026-12-02 (coordination/docs/validation/december-english-2026-12-02/3-review-report.md).
// Lifetime fixes run in both languages.

const LIFE = {
  'en-US': { ask: 'Open the catalog', full: 'Open the catalog on my desk', answer: 'my desk', cancel: 'no wait cancel that' },
  'ko-KR': { ask: '카탈로그 열어 줘', full: '내 책상에 카탈로그 열어 줘', answer: '내 책상', cancel: '아니 취소' },
};
const notAllowed = () => (typeof DOMException === 'function' ? new DOMException('denied', 'NotAllowedError') : Object.assign(new Error('denied'), { name: 'NotAllowedError' }));

// Review blocker 2.
test('review 2: a listen begun for a question that then expires or clears executes nothing; a listen begun after it runs once', async () => {
  for (const [lang, say] of Object.entries(LIFE)) for (const frame of [true, false]) {
    const label = `${lang} update:${frame}`;
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    const results = [];
    voice.subscribe(e => { if (e.type === 'result') results.push(e.result); });
    const scope = fakeSpeechScope();
    const asr = new LocalSpeechInput({ voice, scope });
    assert.equal(voice.submitText(say.ask).type, 'question', label);
    await asr.start();
    app.state.time = 11000;
    if (frame) voice.update();
    scope.instances[0].emitFinal(say.full);
    assert.equal(app.state.calls.length, 0, `old listen: ${label}`);
    assert.equal(results.at(-1).reason, 'expired', label);
    assert.equal(voice.pendingQuestion, null, label);
    await asr.start();
    scope.instances[1].emitFinal(say.full);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], `new listen: ${label}`);
  }
  // A listen begun during the question and finished in time still answers it, once.
  for (const [lang, say] of Object.entries(LIFE)) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    const scope = fakeSpeechScope();
    voice.submitText(say.ask);
    await new LocalSpeechInput({ voice, scope }).start();
    app.state.time = 9000;
    scope.instances[0].emitFinal(say.answer);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], lang);
  }
});

// Review blocker 3.
test('review 3: one result event with two final segments, or a final followed by more speech, executes nothing', async () => {
  for (const [lang, say] of Object.entries(LIFE)) {
    for (const segments of [[[say.full, true], [say.cancel, true]], [[say.full, true], [say.full, true]], [[say.full, true], [say.cancel, false]]]) {
      const app = fakeApp({ lang });
      const voice = new VoiceCommands(app);
      const results = [];
      voice.subscribe(e => { if (e.type === 'result') results.push(e.result); });
      const scope = fakeSpeechScope();
      const asr = new LocalSpeechInput({ voice, scope });
      await asr.start();
      scope.instances[0].emitResults(segments);
      assert.equal(app.state.calls.length, 0, `${lang} ${JSON.stringify(segments)}`);
      assert.equal(results.length, 1);
      assert.equal(results[0].reason, 'segmented');
      assert.ok(messageFor('segmented', lang));
      scope.instances[0].emitFinal(say.full); // a later event for the same listen stays closed
      assert.equal(app.state.calls.length, 0);
      await asr.start();
      scope.instances[1].emitResults([['', false], [say.full, true]]);
      assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], `${lang}: one final among empty interims runs once`);
    }
  }
});

test('review: a phrasal verb without the Catalog named never opens it; "it" asks what to open first', () => {
  for (const text of ['show up on my desk', 'get out on my desk', 'move over to my desk', 'Put up on my desk', 'open on my desk', 'bring over to my desk']) {
    assert.deepEqual(interpretEn(text, appContext()), { type: 'unsupported', reason: 'unknown' }, text);
    const app = fakeApp({ lang: 'en-US' });
    new VoiceCommands(app).submitText(text);
    assert.equal(app.state.calls.length, 0, text);
  }
  const app = fakeApp({ lang: 'en-US' });
  const voice = new VoiceCommands(app);
  const asked = voice.submitText('open it on my desk');
  assert.equal(asked.prompt, 'What should I open?');
  assert.equal(app.state.calls.length, 0);
  assert.deepEqual(voice.submitText('the catalog').intent, openOn('desk-main'));
  assert.equal(app.state.calls.length, 1);
});

test('review: single-quoted commands with closing punctuation are quotations and run nothing', () => {
  for (const text of ["'Go back!'", "'go back.'", "'Open the catalog on my desk!'", "‘Go back?’", "If I say 'go back!', what happens"]) {
    assert.deepEqual(interpretEn(text, appContext()), { type: 'unsupported', reason: 'quoted' }, text);
  }
  assert.equal(interpretEn("Let's go back", appContext()).type, 'intent', 'an apostrophe inside a word is not a quote');
});

test('review: trailing fillers and polite tails are ignored like leading ones', () => {
  const backs = ['go back um', 'Um, go back, uh', 'go back, if you could', "go back if you don't mind", 'go back to the screen before this one', 'go back to the previous screen, would you?'];
  for (const text of backs) assert.deepEqual(interpretEn(text, appContext()), { type: 'intent', intent: BACK }, text);
  const opens = ['open the catalog on my desk if you could', 'Open the catalog on my desk, um', 'bring up the catalog on my desk if you can', 'open the catalog on my desk, could you?'];
  for (const text of opens) assert.deepEqual(interpretEn(text, appContext()), { type: 'intent', intent: openOn('desk') }, text);
  assert.equal(interpretEn("don't go back if you could", appContext()).reason, 'negated', 'a polite tail never hides a negation');
});

test('review: a microphone refusal thrown synchronously by start() gets the same permission message as an async refusal', async () => {
  for (const lang of ['en-US', 'ko-KR']) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands(app);
    const results = [];
    voice.subscribe(e => { if (e.type === 'result') results.push(e.result.reason); });
    const asr = new LocalSpeechInput({ voice, scope: fakeSpeechScope({ startThrows: notAllowed() }) });
    const started = await asr.start();
    assert.deepEqual(started, { ok: false, reason: 'asr-not-allowed' }, lang);
    assert.deepEqual(results, ['asr-not-allowed'], lang);
    assert.equal(messageFor(started.reason, lang), messageFor('asr-not-allowed', lang));
    const busy = await new LocalSpeechInput({ voice, scope: fakeSpeechScope({ startThrows: new Error('busy') }) }).start();
    assert.deepEqual(busy, { ok: false, reason: 'start-failed' }, 'other start errors keep the retry message');
  }
});

test('review: after a cleared question the copy asks for the whole command again, which is what works', () => {
  for (const reason of ['unresolved-answer', 'unrelated-answer']) {
    assert.match(messageFor(reason, 'en-US'), /whole command/, reason);
    assert.doesNotMatch(messageFor(reason, 'en-US'), /desk’s name/, reason);
    assert.match(messageFor(reason, 'ko-KR'), /처음부터/, reason);
  }
  const app = fakeApp({ places: TWO_DESKS_EN, lang: 'en-US' });
  const voice = new VoiceCommands(app);
  voice.submitText('Open the catalog on my desk');
  assert.equal(voice.submitText('desk').reason, 'unresolved-answer');
  assert.equal(voice.submitText('window desk').reason, 'unknown', 'a bare name after the question is gone does nothing');
  assert.deepEqual(voice.submitText('Open the catalog on the window desk').intent, openOn('desk-window'), 'the whole command works');
});


// ---------------------------------------------------------------------------
// Re-review fixes, 2026-12-03 (coordination/docs/validation/december-english-2026-12-02/6-rereview-report.md).

const SPLIT = { 'en-US': ['open the catalog', 'on my desk'], 'ko-KR': ['카탈로그 열어 줘', '내 책상에'] };

// Re-review blocker 1.
test('rereview 1: a Speak pressed for a question that expires while availability is checked never listens; a later Speak runs once', async () => {
  for (const [lang, say] of Object.entries(LIFE)) for (const frame of [true, false]) {
    const label = `${lang} update:${frame}`;
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    assert.equal(voice.submitText(say.ask).type, 'question', label);
    app.state.time = 9950;
    let release;
    const scope = fakeSpeechScope({ available: new Promise(resolve => { release = resolve; }) });
    const pressed = new LocalSpeechInput({ voice, scope }).start();
    app.state.time = 10050;
    if (frame) voice.update();
    release('available');
    assert.deepEqual(await pressed, { ok: false, reason: 'expired' }, label);
    assert.equal(scope.instances.length, 0, `no recognizer: ${label}`);
    assert.ok(messageFor('expired', lang));
    assert.equal(app.state.calls.length, 0, label);
    const again = fakeSpeechScope();
    assert.deepEqual(await new LocalSpeechInput({ voice, scope: again }).start(), { ok: true }, label);
    again.instances[0].emitFinal(say.full);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], `new Speak: ${label}`);
  }
  // Pressed in time and still pending after the check: the listen answers the question.
  for (const [lang, say] of Object.entries(LIFE)) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    voice.submitText(say.ask);
    const scope = fakeSpeechScope();
    assert.deepEqual(await new LocalSpeechInput({ voice, scope }).start(), { ok: true });
    scope.instances[0].emitFinal(say.answer);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], lang);
  }
});

// Re-review blocker 2.
test('rereview 2: an empty final next to unconfirmed speech runs nothing; only a final with words can run', async () => {
  for (const [lang, say] of Object.entries(LIFE)) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands(app);
    const results = [];
    voice.subscribe(e => { if (e.type === 'result') results.push(e.result.reason ?? e.result.type); });
    const scope = fakeSpeechScope();
    const asr = new LocalSpeechInput({ voice, scope });
    for (const segments of [[['', true], [say.full, false]], [[' ', true], ['', true], [say.full, false]], [[say.full, false], ['', true]]]) {
      await asr.start();
      const rec = scope.instances.at(-1);
      rec.emitResults(segments);
      assert.equal(app.state.calls.length, 0, `${lang} ${JSON.stringify(segments)}`);
      rec.emitEnd();
      assert.equal(app.state.calls.length, 0, `${lang} after end`);
    }
    assert.ok(results.every(r => r !== 'intent'), JSON.stringify(results));
    await asr.start();
    scope.instances.at(-1).emitResults([['', true], [say.full, true]]);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], `${lang}: one worded final among empty ones runs once`);
  }
});

test('rereview: one command split into two finals is refused with a line that says to repeat it in one go', async () => {
  for (const [lang, parts] of Object.entries(SPLIT)) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands(app);
    const results = [];
    voice.subscribe(e => { if (e.type === 'result') results.push(e.result); });
    const scope = fakeSpeechScope();
    await new LocalSpeechInput({ voice, scope }).start();
    scope.instances[0].emitResults(parts.map(text => [text, true]));
    assert.equal(app.state.calls.length, 0, lang);
    assert.equal(results.at(-1).reason, 'segmented', lang);
    const line = messageFor('segmented', lang);
    assert.notEqual(line, messageFor('compound', lang), lang);
    assert.ok(line.length <= (lang === 'en-US' ? 38 : 24), `one 0.20 m line: ${line}`);
    voice.subscribe(() => {});
  }
  assert.match(messageFor('segmented', 'en-US'), /again/);
  assert.match(messageFor('segmented', 'ko-KR'), /다시/);
});

test('rereview: an opt-in trace records segment counts and final flags per result event, without words; it is off by default', async () => {
  const drive = async options => {
    const app = fakeApp({ lang: 'en-US' });
    const voice = new VoiceCommands(app);
    const scope = fakeSpeechScope();
    Object.assign(scope, options.scope ?? {});
    const asr = new LocalSpeechInput({ voice, scope, ...(options.trace === undefined ? {} : { trace: options.trace }) });
    await asr.start();
    scope.instances[0].emitResults([['open the catalog', true], ['on my desk', false]], 0);
    scope.instances[0].emitEnd();
    return asr;
  };
  assert.deepEqual((await drive({})).traceLog, [], 'off by default');
  const on = await drive({ trace: true });
  const result = on.traceLog.find(e => e.type === 'result');
  assert.deepEqual(result.segments, [{ final: true, chars: 16 }, { final: false, chars: 10 }]);
  assert.equal(result.resultIndex, 0);
  assert.equal(result.lang, 'en-US');
  assert.ok(on.traceLog.some(e => e.type === 'start') && on.traceLog.some(e => e.type === 'end'));
  assert.doesNotMatch(JSON.stringify(on.traceLog), /catalog|desk/, 'no transcript text');
  const byUrl = await drive({ scope: { location: { search: '?voiceTrace=1' } } });
  assert.ok(byUrl.traceLog.length > 0, 'URL flag ?voiceTrace=1');
  const seen = [];
  await drive({ trace: entry => seen.push(entry) });
  assert.ok(seen.some(e => e.type === 'result'), 'a function receives entries');
});

test('rereview: single-quoted commands with an apostrophe inside are quotations', () => {
  for (const text of ["'Let's go back!'", "‘Let’s go back!’", "'Let's open the catalog on my desk.'", "say 'don't go back'"]) {
    assert.equal(interpretEn(text, appContext()).reason, 'quoted', text);
  }
  assert.equal(interpretEn("Let's go back", appContext()).type, 'intent', 'an apostrophe inside a word is not a quote');
  assert.equal(interpretEn('Let’s go back', appContext()).type, 'intent');
});

test('rereview: someone else’s desk is not my desk', () => {
  for (const text of ['open the catalog on your desk', 'Open the catalog on her desk', 'bring up the catalog on their desk']) {
    assert.deepEqual(interpretEn(text, appContext()), { type: 'failure', reason: 'place-missing' }, text);
    const app = fakeApp({ lang: 'en-US' });
    new VoiceCommands(app).submitText(text);
    assert.equal(app.state.calls.length, 0, text);
  }
  const app = fakeApp({ lang: 'en-US' });
  const voice = new VoiceCommands(app);
  voice.submitText('Open the catalog');
  assert.equal(voice.submitText('your desk').reason, 'unrelated-answer');
  assert.equal(app.state.calls.length, 0);
  assert.equal(interpretEn('open the catalog on our desk', appContext()).type, 'intent', 'a shared desk is still mine');
});


// ---------------------------------------------------------------------------
// Third review, 2026-12-03 (coordination/docs/validation/december-english-2026-12-02/9-rereview2-report.md).
// A Speak press decides once, at the press, which question it answers (or
// that it is a new command); execution checks once that this exact question
// is still the pending one. Every moment between press and final is covered.

const PRESS_STAGES = ['before the availability check', 'during the availability check', 'after the check, before the recognizer',
  'inside the recognizer constructor', 'inside recognition.start()', 'while listening'];

// Press Speak at `pressAt`; move the clock to `later` (and optionally run the
// frame update) at `stage`; deliver `text` as that listen's final.
async function pressThenAdvance({ voice, app, stage, frame, pressAt, later, text }) {
  const advance = () => { app.state.time = later; if (frame) voice.update(); };
  let release = null;
  const hooks = {};
  if (stage === PRESS_STAGES[1]) hooks.available = new Promise(resolve => { release = resolve; });
  if (stage === PRESS_STAGES[3]) hooks.onConstruct = advance;
  if (stage === PRESS_STAGES[4]) hooks.onStart = advance;
  const scope = fakeSpeechScope(hooks);
  const probe = async (s, lang) => {
    if (stage === PRESS_STAGES[0]) advance();
    const probed = await probeLocalSpeech(s, lang);
    if (stage === PRESS_STAGES[2]) advance();
    return probed;
  };
  app.state.time = pressAt;
  const pressed = new LocalSpeechInput({ voice, scope, probe }).start();
  if (release) { advance(); release('available'); }
  const started = await pressed;
  if (stage === PRESS_STAGES[5]) advance();
  scope.instances[0]?.emitFinal(text);
  return { started, recognizers: scope.instances.length };
}

test('fix 3: the reviewer repro — Speak at 9,999 ms, 2 ms pass inside the recognizer constructor — runs nothing; a new Speak runs once', async () => {
  for (const [lang, say] of Object.entries(LIFE)) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    assert.equal(voice.submitText(say.ask).type, 'question');
    const results = [];
    voice.subscribe(e => { if (e.type === 'result') results.push(e.result.reason ?? e.result.type); });
    const { started } = await pressThenAdvance({ voice, app, stage: PRESS_STAGES[3], frame: false, pressAt: 9999, later: 10001, text: say.full });
    assert.equal(app.state.calls.length, 0, lang);
    // Refused before the microphone opens (fix 4 early exit), or at the final.
    assert.ok(started.reason === 'expired' || results.at(-1) === 'expired', `${lang}: ${JSON.stringify(started)} ${results.at(-1)}`);
    const again = fakeSpeechScope();
    assert.deepEqual(await new LocalSpeechInput({ voice, scope: again }).start(), { ok: true });
    again.instances[0].emitFinal(say.full);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], lang);
  }
});

test('fix 3: a question that expires at any moment between the Speak press and the final runs nothing; the next Speak runs once', async () => {
  for (const [lang, say] of Object.entries(LIFE)) for (const stage of PRESS_STAGES) for (const frame of [true, false]) {
    const label = `${lang} · ${stage} · update:${frame}`;
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    assert.equal(voice.submitText(say.ask).type, 'question', label);
    const { started } = await pressThenAdvance({ voice, app, stage, frame, pressAt: 9999, later: 10001, text: say.full });
    assert.equal(app.state.calls.length, 0, `old press: ${label} (start ${JSON.stringify(started)})`);
    assert.equal(voice.pendingQuestion, null, label);
    const again = fakeSpeechScope();
    assert.deepEqual(await new LocalSpeechInput({ voice, scope: again }).start(), { ok: true }, label);
    again.instances[0].emitFinal(say.full);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], `new press: ${label}`);
  }
});

test('fix 3: a question answered in time at every stage still runs once', async () => {
  for (const [lang, say] of Object.entries(LIFE)) for (const stage of PRESS_STAGES) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    voice.submitText(say.ask);
    await pressThenAdvance({ voice, app, stage, frame: true, pressAt: 1000, later: 9000, text: say.answer });
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], `${lang} · ${stage}`);
  }
});

test('fix 3: an ordinary command with no question is never refused by the press binding, at any stage', async () => {
  for (const [lang, say] of Object.entries(LIFE)) for (const stage of PRESS_STAGES) for (const frame of [true, false]) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    const { started } = await pressThenAdvance({ voice, app, stage, frame, pressAt: 9999, later: 60000, text: say.full });
    assert.deepEqual(started, { ok: true }, `${lang} · ${stage}`);
    assert.deepEqual(app.state.calls.map(c => c.intent), [openOn('desk-main')], `${lang} · ${stage} · update:${frame}`);
  }
});

test('fix 3: a question that appears after a plain Speak press is not answered by that press', async () => {
  for (const [lang, say] of Object.entries(LIFE)) {
    const app = fakeApp({ lang });
    const voice = new VoiceCommands(app);
    const scope = fakeSpeechScope({ onConstruct: () => voice.submitText(say.ask) }); // typed while the recognizer is created
    await new LocalSpeechInput({ voice, scope }).start();
    assert.ok(voice.pendingQuestion, lang);
    scope.instances[0].emitFinal(say.answer);
    assert.equal(app.state.calls.length, 0, lang);
  }
});


// ---------------------------------------------------------------------------
// Fourth review, 2026-12-03 (coordination/docs/validation/december-english-2026-12-02/11-rereview3-report.md).
// The lifecycle table in demo/app/voice/README.md is the specification: this
// test parses it and runs every cell in both languages.

const LIFECYCLE = (() => {
  const md = readFileSync(new URL('../demo/app/voice/README.md', import.meta.url), 'utf8');
  const block = md.split('<!-- lifecycle:start -->')[1].split('<!-- lifecycle:end -->')[0];
  const rows = block.split('\n').map(l => l.trim()).filter(l => l.startsWith('|')).map(l => l.slice(1, -1).split('|').map(c => c.trim()));
  const states = rows[0].slice(1).map(c => c.match(/`([^`]+)`/)[1]);
  const cells = [];
  for (const row of rows.slice(2)) {
    const event = row[0].match(/`([^`]+)`(?!.*`)/)[1];
    row.slice(1).forEach((cell, i) => {
      if (cell === 'n/a') return;
      const [old, fresh] = cell.split('/').map(c => c.trim());
      cells.push({ event, state: states[i], old: old === '—' ? null : Number(old), fresh: Number(fresh) });
    });
  }
  return { states, events: rows.slice(2).map(r => r[0].match(/`([^`]+)`(?!.*`)/)[1]), cells };
})();

const WORDS = {
  'en-US': { ...LIFE['en-US'], cancelWord: 'Cancel', back: 'Go back', mode: 'Switch to flat mode', unrelated: 'Go back' },
  'ko-KR': { ...LIFE['ko-KR'], cancelWord: '취소', back: '뒤로', mode: '플랫 모드로 바꿔 줘', unrelated: '뒤로' },
};

// Each event, as the app would cause it. `c.other` is a second Speak input
// (see the README note); `c.speech` is the request's own Speak button.
const LIFECYCLE_EVENTS = {
  'cancel-button': c => c.speech.cancel(),
  'cancel-text': c => { c.voice.submitText(c.w.cancelWord); },
  'cancel-voice': async c => { const s = await c.other.start(); if (s.ok) c.otherScope.instances.at(-1).emitFinal(c.w.cancelWord); },
  'text-command': c => { c.voice.submitText(c.w.back); },
  'new-speak': async c => { await c.other.start(); },
  'question-created': c => { c.voice.submitText(c.w.ask); },
  'question-answered': c => { if (!c.voice.pendingQuestion) c.voice.submitText(c.w.ask); c.voice.submitText(c.w.answer); },
  'question-expired': c => { if (!c.voice.pendingQuestion) c.voice.submitText(c.w.ask); c.app.state.time += 11000; c.voice.update(); },
  'question-cleared': c => { if (!c.voice.pendingQuestion) c.voice.submitText(c.w.ask); c.voice.submitText(c.w.unrelated); },
  'scope-change': c => { c.voice.setScope({ ...c.voice.scope, view: {} }); },
  'mode-switch': c => { c.voice.submitText(c.w.mode); c.voice.setScope({ ...c.voice.scope, view: {} }); },
  'xr-end': c => { c.speech.cancel(); c.voice.setScope({ ...c.voice.scope, session: null }); },
  'asr-error': c => { c.old()?.emitError('network'); },
  'asr-end': c => { c.old()?.emitEnd(); },
  'blur': c => c.speech.cancel(),
  'dispose': c => { c.speech.dispose(); c.other.dispose(); c.voice.dispose(); },
};

async function runLifecycleCell(lang, state, event) {
  const w = WORDS[lang];
  const app = fakeApp({ lang, depth: 5 });
  const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
  voice.setScope({ session: {}, view: {}, space: 0 });
  let release = null, fired = false, pending = null, oldInstance = null;
  const c = { voice, app, w, old: () => oldInstance };
  const fire = () => { if (!fired) { fired = true; pending = LIFECYCLE_EVENTS[event](c); } };
  const scope = fakeSpeechScope({
    ...(state === 'pressed' ? { available: new Promise(resolve => { release = resolve; }) } : {}),
    onConstruct: inst => { oldInstance ??= inst; if (state === 'creating') fire(); },
  });
  c.speech = new LocalSpeechInput({ voice, scope });
  c.otherScope = fakeSpeechScope();
  c.other = new LocalSpeechInput({ voice, scope: c.otherScope });
  const speechCalls = () => app.state.calls.filter(call => call.meta.source === 'asr').length;
  let old = null;
  if (state === 'idle') {
    fire(); await pending;
  } else {
    if (state === 'answering') assert.equal(voice.submitText(w.ask).type, 'question');
    const oldText = state === 'answering' ? w.answer : w.full;
    if (state === 'deciding') app.state.onExecute = fire;
    const pressed = c.speech.start();
    if (state === 'pressed') { fire(); release('available'); }
    await pressed;
    if (state === 'listening' || state === 'answering') fire();
    await pending;
    const before = speechCalls();
    oldInstance?.emitFinal(oldText);
    oldInstance?.emitFinal(oldText); // a duplicate of the same request
    await pending;
    old = speechCalls() - before;
    app.state.onExecute = null;
  }
  const before = speechCalls();
  const started = await c.speech.start();
  if (started.ok) scope.instances.at(-1).emitFinal(w.full);
  return { old, fresh: speechCalls() - before };
}

test('lifecycle table: every cell in demo/app/voice/README.md holds in both languages', async () => {
  assert.deepEqual(LIFECYCLE.states, ['idle', 'pressed', 'creating', 'listening', 'deciding', 'answering']);
  assert.deepEqual(new Set(LIFECYCLE.events), new Set(Object.keys(LIFECYCLE_EVENTS)), 'every table row has a driver and back');
  assert.ok(LIFECYCLE.cells.length >= 90, `${LIFECYCLE.cells.length} cells`);
  const failures = [];
  for (const lang of Object.keys(WORDS)) for (const cell of LIFECYCLE.cells) {
    let got;
    try { got = await runLifecycleCell(lang, cell.state, cell.event); } catch (error) { got = { error: String(error?.message ?? error) }; }
    if (got.error || got.old !== cell.old || got.fresh !== cell.fresh) failures.push(`${lang} ${cell.event} × ${cell.state}: expected ${cell.old ?? '—'}/${cell.fresh}, got ${got.error ?? `${got.old ?? '—'}/${got.fresh}`}`);
  }
  assert.deepEqual(failures, []);
});

test('fix 4: the reviewer repro — plain Speak, typed question then "Cancel" during the check — runs nothing; the next Speak runs once', async () => {
  for (const [lang, w] of Object.entries(WORDS)) for (const tail of [[w.cancelWord], [w.answer], ['expire'], []]) {
    const app = fakeApp({ lang, depth: 3 });
    const voice = new VoiceCommands({ ...app, questionTimeoutMs: 10000 });
    let release;
    const scope = fakeSpeechScope({ available: new Promise(resolve => { release = resolve; }) });
    const speech = new LocalSpeechInput({ voice, scope });
    const pressed = speech.start();
    if (tail.length || true) voice.submitText(tail.length ? w.ask : w.cancelWord);
    for (const t of tail) { if (t === 'expire') { app.state.time += 11000; voice.update(); } else voice.submitText(t); }
    release('available');
    await pressed;
    for (const inst of scope.instances) { inst.emitFinal('Bring up the catalog on my desk'); inst.emitFinal(w.back); inst.emitFinal(w.full); }
    const label = `${lang} ${JSON.stringify(tail)}`;
    assert.equal(app.state.calls.filter(call => call.meta.source === 'asr').length, 0, label);
    const again = await speech.start();
    assert.deepEqual(again, { ok: true }, label);
    scope.instances.at(-1).emitFinal(w.full);
    assert.equal(app.state.calls.filter(call => call.meta.source === 'asr').length, 1, label);
  }
});

test('fix 4: segments with no letters or digits are ignored; bracketed tags still refuse the event', async () => {
  for (const [lang, w] of Object.entries(WORDS)) {
    const run = async segments => {
      const app = fakeApp({ lang });
      const voice = new VoiceCommands(app);
      const scope = fakeSpeechScope();
      await new LocalSpeechInput({ voice, scope }).start();
      scope.instances[0].emitResults(segments);
      return app.state.calls.length;
    };
    assert.equal(await run([[w.full, true], ['.', false]]), 1, `${lang} final + "."`);
    assert.equal(await run([[w.full, true], ['…?!', true]]), 1, `${lang} final + punctuation final`);
    assert.equal(await run([['.', true], [w.full, false]]), 0, `${lang} punctuation final + interim`);
    assert.equal(await run([[w.full, true], ['[noise]', true]]), 0, `${lang} final + [noise]`);
    assert.equal(await run([[w.full, true], ['<unk>', false]]), 0, `${lang} final + <unk>`);
    assert.equal(await run([[w.full, true], [w.cancel, true]]), 0, `${lang} final + cancel`);
  }
});
