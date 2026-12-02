// On-device speech input adapter (R4). Feeds VoiceCommands exactly like
// typed text. The language is `lang` when given, else the VoiceCommands
// instance's `lang` ('en-US' for the demo, 'ko-KR' when nothing is set). It
// listens only when the browser itself reports that this language is
// available for recognition with processLocally = true. It never calls
// install() (no language-pack download), never calls getUserMedia, and never
// falls back to default (possibly remote) Web Speech recognition.
//
// Device status: exercised only against a fake recognizer in Node. Whether
// Quest Browser exposes any of this, in 2D or immersive mode, is unverified.
import { resolveLang } from './lang.js';

export const LOCAL_LANG = 'ko-KR'; // default when neither lang nor voice.lang is given

const TRACE_LIMIT = 200;

function traceRequested(scope) {
  try { if (/(?:^|[?&])voiceTrace=1(?:&|$)/.test(String(scope?.location?.search ?? ''))) return true; } catch { /* no location */ }
  try { return scope?.localStorage?.getItem?.('contour.voiceTrace') === '1'; } catch { return false; }
}

const AVAILABILITY = new Set(['unavailable', 'downloadable', 'downloading', 'available']);
const START_REASON = { unavailable: 'local-unavailable', downloadable: 'local-downloadable', downloading: 'local-downloading' };

// Read-only capability check: constructor exposure, a native processLocally
// option on the prototype (checked with `in`, never written), then the
// static availability query for on-device recognition of `lang`.
export async function probeLocalSpeech(scope = globalThis, lang = LOCAL_LANG) {
  const constructorName = ['SpeechRecognition', 'webkitSpeechRecognition'].find(name => typeof scope?.[name] === 'function') ?? null;
  if (!constructorName) return { status: 'no-recognizer', constructorName };
  const Recognizer = scope[constructorName];
  if (!(Recognizer.prototype && 'processLocally' in Recognizer.prototype)) return { status: 'no-local-option', constructorName };
  if (typeof Recognizer.available !== 'function') return { status: 'no-availability-query', constructorName };
  let availability;
  try {
    availability = await Recognizer.available({ langs: [lang], processLocally: true });
  } catch (error) {
    return { status: 'query-rejected', constructorName, detail: error?.name ?? 'Error' };
  }
  return { status: AVAILABILITY.has(availability) ? availability : 'unknown-availability', constructorName };
}

export class LocalSpeechInput {
  #voice; #scope; #lang; #probe; #trace;
  #traceLog = [];
  #ticket = 0;
  #active = null;
  #closed = false;

  // trace: off by default. true keeps a log in `traceLog` and prints each
  // entry with console.info('[voice-trace]', …); a function receives each
  // entry. It is also switched on by `?voiceTrace=1` in the page URL or
  // localStorage 'contour.voiceTrace' = '1', for device checks without a
  // code change. Entries hold segment counts, final flags and lengths, never
  // the words.
  constructor({ voice, scope = globalThis, lang, probe = probeLocalSpeech, trace }) {
    this.#voice = voice;
    this.#scope = scope;
    this.#lang = resolveLang(lang ?? voice?.lang ?? LOCAL_LANG);
    this.#probe = probe;
    this.#trace = trace ?? traceRequested(scope);
  }

  // Last TRACE_LIMIT trace entries (empty while tracing is off).
  get traceLog() { return [...this.#traceLog]; }

  get listening() { return Boolean(this.#active); }
  get lang() { return this.#lang; }

  // User-initiated. Resolves { ok:true } once recognition has started, or
  // { ok:false, reason } with a messages.js key. A new start supersedes the
  // previous one.
  async start() {
    if (this.#closed) return { ok: false, reason: 'closed' };
    this.cancel();
    const ticket = ++this.#ticket;
    // Bound once, here at the press: the scope and the question this listen
    // answers (or none). The token carries it to the final, where
    // VoiceCommands decides whether it may still run.
    const claim = this.#voice.claim();
    let probed;
    try { probed = await this.#probe(this.#scope, this.#lang); } catch { probed = { status: 'query-rejected' }; }
    if (this.#closed) return { ok: false, reason: 'closed' };
    if (ticket !== this.#ticket) return { ok: false, reason: 'cancelled' };
    // Early exit only (saves the microphone); safety does not depend on it.
    const live = this.#voice.claimState(claim);
    if (live !== 'live') { this.#log({ type: 'refused', reason: live }); return { ok: false, reason: live }; }
    if (probed.status !== 'available') return { ok: false, reason: START_REASON[probed.status] ?? probed.status };

    let recognition;
    try { recognition = new this.#scope[probed.constructorName](); } catch { return { ok: false, reason: 'start-failed' }; }
    // Cancelled or replaced while the recognizer was created: do not open the
    // microphone. (Early exit only; VoiceCommands would refuse the final.)
    if (this.#closed) return { ok: false, reason: 'closed' };
    if (ticket !== this.#ticket) return { ok: false, reason: 'cancelled' };
    const stillLive = this.#voice.claimState(claim);
    if (stillLive !== 'live') { this.#log({ type: 'refused', reason: stillLive }); return { ok: false, reason: stillLive }; }
    recognition.lang = this.#lang;
    recognition.processLocally = true;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    // A recognizer that accepts the write but does not keep it is not local.
    if (recognition.processLocally !== true || recognition.lang !== this.#lang) return { ok: false, reason: 'no-local-option' };

    const utterance = this.#voice.begin({ source: 'asr', claim });
    this.#active = { recognition, utterance, ticket };
    this.#log({ type: 'start', utteranceId: utterance.id });
    recognition.onresult = event => this.#result(ticket, event);
    recognition.onerror = event => { this.#log({ type: 'error', error: String(event?.error ?? 'unknown') }); this.#stopWith(ticket, event?.error ?? 'unknown'); };
    recognition.onend = () => { this.#log({ type: 'end' }); this.#stopWith(ticket, 'no-result'); };
    try {
      recognition.start();
    } catch (error) {
      // Some engines refuse the microphone by throwing from start() instead
      // of firing onerror('not-allowed'); both get the permission message.
      const code = error?.name === 'NotAllowedError' ? 'not-allowed' : 'start-failed';
      this.#detach();
      this.#voice.error(utterance, code);
      return { ok: false, reason: code === 'not-allowed' ? 'asr-not-allowed' : 'start-failed' };
    }
    return { ok: true };
  }

  // Stop capturing; a pending final result may still arrive.
  stop() { try { this.#active?.recognition.stop(); } catch { /* already ended */ } }

  // Discard: no result of this listen can execute.
  cancel() {
    this.#ticket++;
    const active = this.#active;
    if (!active) { this.#voice.invalidate?.(); return; } // a press still starting is void too
    this.#detach();
    try { active.recognition.abort(); } catch { /* already ended */ }
    this.#voice.abort(active.utterance);
  }

  dispose() {
    this.cancel();
    this.#closed = true;
  }

  // One event may carry several segments (from resultIndex on). Only a final
  // segment with words can run, and only when it is the event's only segment
  // with words. A final with no words is ignored: it confirms nothing, and
  // the speech next to it is still unconfirmed, so that speech only updates
  // the display. Two worded finals, or a worded final next to other speech,
  // run nothing (VoiceCommands.finalSegments → 'segmented').
  #result(ticket, event) {
    if (this.#active?.ticket !== ticket) return;
    const { utterance } = this.#active;
    const results = event?.results ?? [];
    const segments = [];
    for (let i = event?.resultIndex ?? 0; i < results.length; i++) {
      segments.push({ text: String(results[i]?.[0]?.transcript ?? ''), isFinal: Boolean(results[i]?.isFinal) });
    }
    this.#log({ type: 'result', utteranceId: utterance.id, resultIndex: event?.resultIndex ?? 0, total: results.length,
      segments: segments.map(s => ({ final: s.isFinal, chars: s.text.trim().length })) });
    // A segment with no letter or digit ("", " ", ".", "…?!") says nothing
    // and is ignored. A bracketed tag ("[noise]", "<unk>") has letters and
    // counts as speech: it may stand for words the recognizer could not
    // transcribe, such as a spoken cancel, so the event is refused.
    const worded = segments.filter(s => /[\p{L}\p{N}]/u.test(s.text));
    const finals = worded.filter(s => s.isFinal);
    if (!finals.length) {
      for (const s of worded) this.#voice.interim(utterance, s.text);
      return;
    }
    if (worded.length === 1) this.#voice.final(utterance, finals[0].text);
    else this.#voice.finalSegments(utterance, worded.map(s => s.text));
  }

  #log(entry) {
    if (!this.#trace) return;
    const record = { t: Date.now(), lang: this.#lang, ...entry };
    if (typeof this.#trace === 'function') { try { this.#trace(record); } catch { /* tracing never breaks listening */ } return; }
    this.#traceLog.push(record);
    if (this.#traceLog.length > TRACE_LIMIT) this.#traceLog.shift();
    try { globalThis.console?.info?.('[voice-trace]', JSON.stringify(record)); } catch { /* no console */ }
  }

  // Error, or end before any final result. A late end after a final is a
  // no-op because the utterance is no longer open.
  #stopWith(ticket, code) {
    if (this.#active?.ticket !== ticket) return;
    const { utterance } = this.#active;
    this.#detach();
    if (this.#voice.isOpen(utterance)) this.#voice.error(utterance, code);
  }

  #detach() {
    const recognition = this.#active?.recognition;
    if (recognition) recognition.onresult = recognition.onerror = recognition.onend = null;
    this.#active = null;
  }
}
