// Synthetic fixtures for R4 voice/text commands: context snapshots, Korean
// utterance sets and a fake Web Speech recognizer. Test support only; no
// app module imports this file. I1 can reuse these in Flat/Contour app tests.

export const CATALOG_ALIASES = Object.freeze(['카탈로그', '목록', '목록 창', '카탈로그 창', '가구 목록', '가구 카탈로그', 'catalog']);

// Place states a placement must refuse (R2 boundary). 'ready' is the only
// state that may be placed; there is no viewer-relative fallback.
export const PLACE_FAILURE_STATUSES = Object.freeze(['missing', 'untracked', 'restoring', 'other-room', 'denied', 'invalid']);

export function catalogTarget(overrides = {}) {
  return { id: 'catalog', label: '카탈로그', aliases: CATALOG_ALIASES, depth: 1, visible: true, busy: false, ...overrides };
}

export function desk(id, label, { status = 'ready', aliases = [] } = {}) {
  return { id, kind: 'desk', label, aliases, status };
}

export const ONE_DESK = Object.freeze([desk('desk-main', '내 책상')]);
export const TWO_DESKS = Object.freeze([desk('desk-window', '창가 책상'), desk('desk-wall', '벽 쪽 책상')]);

// The snapshot I1 builds from the live app just before interpretation.
export function roomContext({ mode = 'contour', targets = [catalogTarget()], places = ONE_DESK, actions = {} } = {}) {
  return { mode, targets, places, actions: { back: true, open: true, mode: true, delete: false, ...actions } };
}

export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

export const UTTERANCES = Object.freeze({
  back: ['뒤로', '한 단계 돌아가 줘', '이전 화면으로 가 줘', '뒤로 가 줘', '뒤로가기', '돌아가', '이전으로 가자', '카탈로그에서 뒤로 가 줘'],
  openOnDesk: ['내 책상 위에 카탈로그 열어줘', '카탈로그를 내 책상에 띄워 줘', '내 책상 위로 목록 창 좀 열어 줄래', '같은 책상에 카탈로그 열어 줘',
    '아까 그 카탈로그를 같은 책상에 다시 띄워 줄래?', '내책상위에카탈로그열어줘', '카탈로그 내 책상에 올려 줘'],
  cancel: ['취소', '아니, 됐어', '그만', '취소해 줘', '됐어요'],
  negated: ['열지 마', '뒤로 가지 마', '카탈로그 안 열어도 돼', '책상에 열지 말아 줘', '카탈로그 열면 안 돼'],
  quoted: ["'뒤로'라고 말하면 돼?", '“뒤로”', '뒤로라고 했어', '카탈로그 열어 달라고 했잖아'],
  compound: ['뒤로 가고 카탈로그 열어 줘', '카탈로그 열고 플랫 모드로 바꿔', '뒤로 간 다음에 책상에 열어 줘', '뒤로 가서 카탈로그 보여 줘'],
  relation: ['책상 뒤로 카탈로그 옮겨', '카탈로그를 책상 옆에 열어 줘', '목록 창 뒤로 가 줘'],
  unknown: ['소파 열어 줘', '뒤로 미뤄 줘', '책상', '뒤로 넘겨', '측정 앱 열어 줘', '카탈로그'],
});

// A Web Speech-shaped recognizer driven by the test. `processLocally` is a
// prototype accessor when supported, like a real implementation; when
// `ignoresLocalFlag` is set it accepts the write but keeps false.
export function fakeSpeechScope({
  available = 'available', processLocally = true, prefixed = false, ignoresLocalFlag = false,
  startThrows = null, availableThrows = null, noAvailabilityQuery = false,
} = {}) {
  const instances = [];
  const calls = { available: [], install: 0 };
  const result = (text, isFinal) => Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal });
  class FakeSpeechRecognition {
    constructor() {
      Object.assign(this, { lang: '', interimResults: false, continuous: false, maxAlternatives: 1, started: false, stopped: false, aborted: false });
      this.onresult = this.onerror = this.onend = this.onstart = null;
      instances.push(this);
    }
    start() { if (startThrows) throw startThrows; this.started = true; }
    stop() { this.stopped = true; }
    abort() { this.aborted = true; }
    emitInterim(text) { this.onresult?.({ resultIndex: 0, results: [result(text, false)] }); }
    emitFinal(text) { this.onresult?.({ resultIndex: 0, results: [result(text, true)] }); }
    emitError(error) { this.onerror?.({ error }); }
    emitEnd() { this.onend?.({}); }
  }
  if (processLocally) {
    Object.defineProperty(FakeSpeechRecognition.prototype, 'processLocally', {
      get() { return this.localFlag ?? false; },
      set(value) { if (!ignoresLocalFlag) this.localFlag = Boolean(value); },
      enumerable: true, configurable: true,
    });
  }
  if (!noAvailabilityQuery) {
    FakeSpeechRecognition.available = options => {
      calls.available.push(options);
      return availableThrows ? Promise.reject(availableThrows) : Promise.resolve(available);
    };
  }
  FakeSpeechRecognition.install = () => { calls.install++; return Promise.resolve(true); };
  return { [prefixed ? 'webkitSpeechRecognition' : 'SpeechRecognition']: FakeSpeechRecognition, instances, calls };
}
