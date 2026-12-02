// On-device Korean speech input adapter (R4). Feeds VoiceCommands exactly
// like typed text. It listens only when the browser itself reports that
// ko-KR recognition is available with processLocally = true. It never calls
// install() (no language-pack download), never calls getUserMedia, and never
// falls back to default (possibly remote) Web Speech recognition.
//
// Device status: exercised only against a fake recognizer in Node. Whether
// Quest Browser exposes any of this, in 2D or immersive mode, is unverified.
export const LOCAL_LANG = 'ko-KR';

const AVAILABILITY = new Set(['unavailable', 'downloadable', 'downloading', 'available']);
const START_REASON = { unavailable: 'local-unavailable', downloadable: 'local-downloadable', downloading: 'local-downloading' };

// Read-only capability check: constructor exposure, a native processLocally
// option on the prototype (checked with `in`, never written), then the
// static availability query for on-device ko-KR.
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
  #voice; #scope; #lang; #probe;
  #ticket = 0;
  #active = null;
  #closed = false;

  constructor({ voice, scope = globalThis, lang = LOCAL_LANG, probe = probeLocalSpeech }) {
    this.#voice = voice;
    this.#scope = scope;
    this.#lang = lang;
    this.#probe = probe;
  }

  get listening() { return Boolean(this.#active); }

  // User-initiated. Resolves { ok:true } once recognition has started, or
  // { ok:false, reason } with a messages.js key. A new start supersedes the
  // previous one.
  async start() {
    if (this.#closed) return { ok: false, reason: 'closed' };
    this.cancel();
    const ticket = ++this.#ticket;
    const generation = this.#voice.generation; // the scope the user pressed in
    let probed;
    try { probed = await this.#probe(this.#scope, this.#lang); } catch { probed = { status: 'query-rejected' }; }
    if (this.#closed) return { ok: false, reason: 'closed' };
    if (ticket !== this.#ticket) return { ok: false, reason: 'cancelled' };
    if (this.#voice.generation !== generation) return { ok: false, reason: 'stale' };
    if (probed.status !== 'available') return { ok: false, reason: START_REASON[probed.status] ?? probed.status };

    let recognition;
    try { recognition = new this.#scope[probed.constructorName](); } catch { return { ok: false, reason: 'start-failed' }; }
    recognition.lang = this.#lang;
    recognition.processLocally = true;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    // A recognizer that accepts the write but does not keep it is not local.
    if (recognition.processLocally !== true || recognition.lang !== this.#lang) return { ok: false, reason: 'no-local-option' };

    const utterance = this.#voice.begin({ source: 'asr' });
    this.#active = { recognition, utterance, ticket };
    recognition.onresult = event => this.#result(ticket, event);
    recognition.onerror = event => this.#stopWith(ticket, event?.error ?? 'unknown');
    recognition.onend = () => this.#stopWith(ticket, 'no-result');
    try {
      recognition.start();
    } catch {
      this.#detach();
      this.#voice.error(utterance, 'start-failed');
      return { ok: false, reason: 'start-failed' };
    }
    return { ok: true };
  }

  // Stop capturing; a pending final result may still arrive.
  stop() { try { this.#active?.recognition.stop(); } catch { /* already ended */ } }

  // Discard: no result of this listen can execute.
  cancel() {
    this.#ticket++;
    const active = this.#active;
    if (!active) return;
    this.#detach();
    try { active.recognition.abort(); } catch { /* already ended */ }
    this.#voice.abort(active.utterance);
  }

  dispose() {
    this.cancel();
    this.#closed = true;
  }

  #result(ticket, event) {
    if (this.#active?.ticket !== ticket) return;
    const { utterance } = this.#active;
    const results = event?.results ?? [];
    for (let i = event?.resultIndex ?? 0; i < results.length; i++) {
      const text = results[i]?.[0]?.transcript ?? '';
      if (results[i].isFinal) this.#voice.final(utterance, text);
      else this.#voice.interim(utterance, text);
    }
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
