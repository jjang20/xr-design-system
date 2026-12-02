// One path for typed text and recognized speech (R4). It owns utterance and
// question lifetimes and calls the app executor at most once per final
// utterance; it never touches the app itself.
//
//   const voice = new VoiceCommands({ getContext, execute, now, lang: 'en-US' });
//   voice.setScope({ session, view });     // on XR start/end and view swap
//   const u = voice.begin({ source: 'asr' });
//   voice.interim(u, text);                // display only, never executes
//   voice.final(u, text);                  // interpret, then execute once
//   voice.finalSegments(u, [a, b]);        // several finals at once: runs nothing
//   voice.error(u, code); voice.abort(u);  // technical stop / user cancel
//   voice.submitText(text);                // local text: begin + final
//
// `lang` picks the command grammar and question copy ('en-US' or 'ko-KR';
// omitted means 'ko-KR', the original behaviour). LocalSpeechInput built on
// this instance listens in the same language unless told otherwise.
//
// One rule for request lifetimes (README "Lifecycle table"): a request is
// bound once, when the user presses Speak (`claim()`) or submits text, to
// the scope, the pending question (or none: a new command) and the input
// count at that moment. Every later user input or cancel advances the input
// count: another press, typed text, abort/cancel, a scope change, and a
// question that is created, answered, cleared or expires. One check when
// the final arrives (#admit) runs it only if the count is unchanged and the
// bound question is still the pending, unexpired one; otherwise nothing runs
// ('superseded', silent; or 'expired' when the bound question is gone).
//
// Scope values compare by identity: two XRSession objects are two scopes
// even when they serialize alike; strings and numbers compare by value.
// `getContext()` returns a read-only snapshot (see fixtures.roomContext).
// `execute(intent, meta)` is synchronous and returns { ok, reason? }; it
// must re-check live app state before acting (I1).
import { interpretUtterance, interpretAnswer, DEFAULT_POLICY } from './interpret.js';
import { resolveLang } from './lang.js';
import { messageFor } from './messages.js';

const sameScope = (a, b) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && Object.is(a[k], b[k]));
};

// Claim → binding. Claims are opaque tokens, so callers cannot forge or edit one.
const CLAIMS = new WeakMap();

export class VoiceCommands {
  #getContext; #execute; #now; #timeout; #policy; #lang;
  #records = new WeakMap();
  #listeners = new Set();
  #open = null;
  #seq = 0;
  #generation = 0;
  #scope = {};
  #pending = null;
  #lastId = null;
  #closed = false;
  #inputs = 0; // advances on every user input or cancel; see #touch

  constructor({ getContext, execute, now = () => Date.now(), questionTimeoutMs = 10000, policy, lang } = {}) {
    this.#getContext = getContext;
    this.#execute = execute;
    this.#now = now;
    this.#timeout = questionTimeoutMs;
    this.#lang = resolveLang(lang ?? policy?.lang);
    this.#policy = { ...DEFAULT_POLICY, ...policy, lang: this.#lang };
  }

  get lang() { return this.#lang; }
  // Copy for a result or lifecycle reason, in this instance's language.
  message(reason) { return messageFor(reason, this.#lang); }
  get scope() { return { ...this.#scope }; }
  // Increments whenever the scope changes; adapters bind a listen to it.
  get generation() { return this.#generation; }
  get pendingQuestion() { return this.#pending?.question ?? null; }
  get lastUtteranceId() { return this.#lastId; }
  get openUtterance() { return this.#open?.token ?? null; }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // Changing session, view or space retires the open utterance and any
  // pending question. Repeating the same scope is a no-op.
  setScope(scope = {}) {
    if (sameScope(scope, this.#scope)) return false;
    this.#scope = { ...scope };
    this.#generation++;
    this.#touch();
    if (this.#open) { this.#open.state = 'stale'; this.#open = null; }
    this.#clearPending('scope');
    return true;
  }

  // `claim`: the binding taken when the user pressed Speak (LocalSpeechInput
  // passes it); omitted, the request is bound now (typed text).
  begin({ source = 'text', claim = null } = {}) {
    const token = Object.freeze({ id: `u${++this.#seq}`, source });
    if (this.#closed) { this.#records.set(token, { token, state: 'closed', generation: -1 }); return token; }
    if (this.#open) this.#open.state = 'superseded';
    // Typed text is new input: it voids earlier requests, then binds itself.
    const bound = claim && CLAIMS.has(claim) ? CLAIMS.get(claim) : (this.#touch(), this.#bind());
    // A press from an earlier scope is born stale (#check compares generations).
    const record = { token, state: 'open', generation: bound.generation, question: bound.question, afterExpiry: bound.afterExpiry, inputs: bound.inputs };
    this.#records.set(token, record);
    this.#open = record;
    this.#emit({ type: 'listening', utteranceId: token.id, source });
    return token;
  }

  // Bind a Speak press now, before the recognizer is checked and started.
  // Pass the result to begin({ claim }). An expired question is cleared
  // first, so a press after expiry is a new command.
  claim() {
    const claim = Object.freeze({});
    this.#touch(); // a press is new input: it voids earlier presses that have not run
    CLAIMS.set(claim, this.#bind());
    return claim;
  }

  // A cancel that happens outside any utterance (Speak cancelled while the
  // recognizer is still being checked or created): voids earlier requests.
  invalidate() { this.#touch(); }

  // Whether a press could still run if its listen began now: 'live',
  // 'stale' (scope changed, or a question appeared) or 'expired' (the bound
  // question is gone). Only an early exit that saves opening the microphone;
  // execution does not rely on it, because #decide makes the same comparison
  // when the final arrives.
  claimState(claim) {
    this.update();
    const bound = CLAIMS.get(claim);
    if (this.#closed || !bound || bound.generation !== this.#generation) return 'stale';
    if (bound.question && bound.question !== this.#pending) return 'expired';
    if (bound.inputs !== this.#inputs) return 'cancelled';
    return bound.question === this.#pending ? 'live' : 'stale';
  }

  #bind() {
    let afterExpiry = false;
    if (this.#pending && this.#expired(this.#pending)) { this.#clearPending('expired'); afterExpiry = true; }
    return { generation: this.#generation, question: this.#pending, afterExpiry, inputs: this.#inputs };
  }

  #touch() { this.#inputs++; }

  // The one check before a final may be interpreted. null: admitted.
  // { ignored } : later input replaced this request; it ends silently.
  // { result }  : it ends with a reason the user sees.
  #admit(record) {
    const pending = this.#pending;
    if (record.question && (record.question !== pending || this.#expired(pending))) {
      if (pending === record.question) this.#clearPending('expired');
      return { result: { type: 'unsupported', reason: 'expired' } };
    }
    if (record.inputs !== this.#inputs) return { ignored: 'superseded' };
    if (pending && record.question !== pending) return { result: { type: 'unsupported', reason: 'stale' } };
    return null;
  }

  #retire(record, reason) {
    record.state = reason;
    if (this.#open === record) this.#open = null;
    return { type: 'ignored', reason, utteranceId: record.token.id };
  }

  isOpen(token) {
    const record = this.#records.get(token);
    return !this.#closed && record?.state === 'open' && record.generation === this.#generation;
  }

  interim(token, text) {
    const closed = this.#check(token);
    if (closed) return closed;
    if (this.#records.get(token).inputs !== this.#inputs) return this.#retire(this.#records.get(token), 'superseded');
    const event = { type: 'interim', utteranceId: token.id, text: String(text ?? '') };
    this.#emit(event);
    return event;
  }

  final(token, text) {
    const closed = this.#check(token, true);
    if (closed) return closed;
    const record = this.#records.get(token);
    const refused = this.#admit(record);
    if (refused?.ignored) return this.#retire(record, refused.ignored);
    record.state = 'final';
    if (this.#open === record) this.#open = null;
    this.#lastId = token.id;
    this.#touch(); // this final is input too: requests bound before it are void
    return this.#finish(token, refused?.result ?? this.#decide(String(text ?? ''), record));
  }

  // A recognizer result that carries more than one final segment, or a final
  // next to more speech, is several pieces at once: "open the catalog on my
  // desk" + "no wait cancel that", or one command split as "open the
  // catalog" + "on my desk". Running the first and dropping the rest could
  // run something the user already took back, and joining them could build
  // a command nobody said, so none of it runs ('segmented': say it again in
  // one go). Kept until Quest's real segmentation is measured.
  finalSegments(token, segments) {
    const texts = [...segments].map(t => String(t ?? '')).filter(t => t.trim());
    if (texts.length <= 1) return this.final(token, texts[0] ?? '');
    const closed = this.#check(token, true);
    if (closed) return closed;
    const record = this.#records.get(token);
    const refused = this.#admit(record);
    if (refused?.ignored) return this.#retire(record, refused.ignored);
    record.state = 'final';
    if (this.#open === record) this.#open = null;
    this.#lastId = token.id;
    this.#touch();
    this.#clearPending('answered');
    return this.#finish(token, { type: 'unsupported', reason: 'segmented' });
  }

  error(token, code = 'unknown') {
    const closed = this.#check(token);
    if (closed) return closed;
    const record = this.#records.get(token);
    record.state = 'error';
    if (this.#open === record) this.#open = null;
    return this.#finish(token, { type: 'failure', reason: `asr-${code}` });
  }

  abort(token) {
    const closed = this.#check(token);
    if (closed) return closed;
    const record = this.#records.get(token);
    record.state = 'aborted';
    if (this.#open === record) this.#open = null;
    this.#touch();
    const result = { type: 'ignored', reason: 'aborted', utteranceId: token.id };
    this.#emit({ type: 'aborted', utteranceId: token.id });
    return result;
  }

  submitText(text) {
    return this.final(this.begin({ source: 'text' }), text);
  }

  // Call per frame (or on a timer) so an expired question disappears.
  update() {
    if (this.#pending && this.#expired(this.#pending)) this.#clearPending('expired');
  }

  dispose() {
    if (this.#closed) return;
    if (this.#open) { this.#open.state = 'aborted'; this.#open = null; }
    this.#clearPending('closed');
    this.#closed = true;
    this.#listeners.clear();
  }

  #check(token, finalizing = false) {
    const record = this.#records.get(token);
    const ignored = reason => ({ type: 'ignored', reason, utteranceId: token?.id ?? null });
    if (this.#closed) return ignored('closed');
    if (!record) return ignored('unknown-utterance');
    if (record.state === 'open' && record.generation !== this.#generation) record.state = 'stale';
    switch (record.state) {
      case 'open': return null;
      case 'final': return ignored(finalizing ? 'duplicate' : 'closed');
      case 'error': return ignored('closed');
      default: return ignored(record.state); // superseded, aborted, stale, closed
    }
  }

  // Interpretation only; #admit has already decided that this final may run.
  #decide(text, record) {
    const pending = this.#pending;
    const expired = { type: 'unsupported', reason: 'expired' };
    let context;
    try { context = this.#getContext(); } catch { return { type: 'failure', reason: 'context-error' }; }
    if (!pending) {
      const fresh = interpretUtterance(text, context, this.#policy);
      return record.afterExpiry && fresh.type === 'unsupported' && fresh.reason === 'unknown' ? expired : fresh;
    }
    const answer = interpretAnswer(text, pending.question, context, this.#policy);
    if (answer.type !== 'question') this.#clearPending(answer.type === 'cancel' ? 'cancel' : 'answered');
    return answer;
  }

  #finish(token, decided) {
    let result = decided;
    if (result.type === 'question') {
      this.#pending = { question: result, askedAt: this.#now(), generation: this.#generation };
      this.#emit({ type: 'question', utteranceId: token.id, question: result });
    } else if (result.type === 'intent') {
      result = this.#run(token, result);
    }
    result = { ...result, utteranceId: token.id, source: token.source };
    this.#emit({ type: 'result', utteranceId: token.id, result });
    return result;
  }

  #run(token, result) {
    const meta = { utteranceId: token.id, source: token.source, scope: this.scope };
    let outcome;
    try {
      outcome = this.#execute ? this.#execute(result.intent, meta) : { ok: false, reason: 'execute-failed' };
    } catch {
      return { type: 'failure', reason: 'execute-error', intent: result.intent };
    }
    if (outcome === true || outcome?.ok === true) return { ...result, outcome: { ok: true } };
    return { type: 'failure', reason: outcome?.reason ?? 'execute-failed', intent: result.intent };
  }

  #expired(pending) {
    return pending.generation !== this.#generation || this.#now() - pending.askedAt > this.#timeout;
  }

  #clearPending(reason) {
    if (!this.#pending) return;
    this.#pending = null;
    this.#touch();
    this.#emit({ type: 'question-cleared', reason });
  }

  #emit(event) {
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }
}
