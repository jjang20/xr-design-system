// One path for typed text and recognized speech (R4). It owns utterance and
// question lifetimes and calls the app executor at most once per final
// utterance; it never touches the app itself.
//
//   const voice = new VoiceCommands({ getContext, execute, now });
//   voice.setScope({ session, view });     // on XR start/end and view swap
//   const u = voice.begin({ source: 'asr' });
//   voice.interim(u, text);                // display only, never executes
//   voice.final(u, text);                  // interpret, then execute once
//   voice.error(u, code); voice.abort(u);  // technical stop / user cancel
//   voice.submitText(text);                // local text: begin + final
//
// Scope values compare by identity: two XRSession objects are two scopes
// even when they serialize alike; strings and numbers compare by value.
// `getContext()` returns a read-only snapshot (see fixtures.roomContext).
// `execute(intent, meta)` is synchronous and returns { ok, reason? }; it
// must re-check live app state before acting (I1).
import { interpretUtterance, interpretAnswer, DEFAULT_POLICY } from './interpret.js';

const sameScope = (a, b) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && Object.is(a[k], b[k]));
};

export class VoiceCommands {
  #getContext; #execute; #now; #timeout; #policy;
  #records = new WeakMap();
  #listeners = new Set();
  #open = null;
  #seq = 0;
  #generation = 0;
  #scope = {};
  #pending = null;
  #lastId = null;
  #closed = false;

  constructor({ getContext, execute, now = () => Date.now(), questionTimeoutMs = 10000, policy } = {}) {
    this.#getContext = getContext;
    this.#execute = execute;
    this.#now = now;
    this.#timeout = questionTimeoutMs;
    this.#policy = { ...DEFAULT_POLICY, ...policy };
  }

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
    if (this.#open) { this.#open.state = 'stale'; this.#open = null; }
    this.#clearPending('scope');
    return true;
  }

  begin({ source = 'text' } = {}) {
    const token = Object.freeze({ id: `u${++this.#seq}`, source });
    if (this.#closed) { this.#records.set(token, { token, state: 'closed', generation: -1 }); return token; }
    if (this.#open) this.#open.state = 'superseded';
    const record = { token, state: 'open', generation: this.#generation };
    this.#records.set(token, record);
    this.#open = record;
    this.#emit({ type: 'listening', utteranceId: token.id, source });
    return token;
  }

  isOpen(token) {
    const record = this.#records.get(token);
    return !this.#closed && record?.state === 'open' && record.generation === this.#generation;
  }

  interim(token, text) {
    const closed = this.#check(token);
    if (closed) return closed;
    const event = { type: 'interim', utteranceId: token.id, text: String(text ?? '') };
    this.#emit(event);
    return event;
  }

  final(token, text) {
    const closed = this.#check(token, true);
    if (closed) return closed;
    const record = this.#records.get(token);
    record.state = 'final';
    if (this.#open === record) this.#open = null;
    this.#lastId = token.id;
    return this.#finish(token, this.#decide(String(text ?? '')));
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

  #decide(text) {
    let context;
    try { context = this.#getContext(); } catch { return { type: 'failure', reason: 'context-error' }; }
    const pending = this.#pending;
    if (pending && this.#expired(pending)) {
      this.#clearPending('expired');
      const fresh = interpretUtterance(text, context, this.#policy);
      return fresh.type === 'unsupported' && fresh.reason === 'unknown' ? { type: 'unsupported', reason: 'expired' } : fresh;
    }
    if (!pending) return interpretUtterance(text, context, this.#policy);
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
    this.#emit({ type: 'question-cleared', reason });
  }

  #emit(event) {
    for (const listener of [...this.#listeners]) {
      try { listener(event); } catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }
}
