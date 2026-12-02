import { VoiceCommands, LocalSpeechInput, messageFor } from './voice/index.js';

// R4 app wiring (I1) for I3's voice/text module (unchanged). Typed text and
// on-device speech reach the same VoiceCommands path. The executor re-checks
// the live app before acting and acts at most once:
// - back: the current, visible, idle Catalog's own back(), one level.
// - open on the desk: only the live place id 'desk', and only while R2 has
//   that desk's anchor tracked in this session's latest frame; the same
//   Catalog is placed from that pose and shown. Anything else changes nothing
//   and reports the module's reason. A started search is never a success.
// - mode: the existing app.request(mode).
// Scope: XR session, current view and reference-space generation. Not used
// by the blind study. Speech is on-device only (module rule); no remote fallback.
export const CATALOG_ALIASES = Object.freeze(['카탈로그', '목록', '목록 창', '카탈로그 창', '가구 목록', '가구 카탈로그', 'catalog']);

export class AppVoice {
  constructor({ app, scope = globalThis, now = () => Date.now(), probe } = {}) {
    this.app = app; this.session = null; this.space = 0;
    this.voice = new VoiceCommands({ getContext: () => this.context(), execute: intent => this.execute(intent), now });
    this.speech = new LocalSpeechInput({ voice: this.voice, scope, ...(probe ? { probe } : {}) });
    this.last = null;
    this.voice.subscribe(event => {
      // text: what the status line shows now; null keeps the current line.
      let text = null;
      if (event.type === 'listening') text = event.source === 'asr' ? '듣는 중…' : null;
      else if (event.type === 'interim') text = event.text;
      else if (event.type === 'question') text = event.question.prompt;
      else if (event.type === 'question-cleared') text = event.reason === 'expired' ? messageFor('expired') : event.reason === 'scope' ? messageFor('stale') : null;
      else if (event.type === 'aborted') text = messageFor('cancelled') ?? '';
      else if (event.type === 'result') {
        this.last = event.result;
        const r = event.result;
        text = r.type === 'question' ? null : r.type === 'intent' ? '' : messageFor(r.reason) ?? '';
      }
      app.dispatchEvent({ type: 'voice', event, text });
    });
    this.syncScope();
  }

  catalogState() {
    const view = this.app.view, catalog = view?.catalog;
    let visible = !!catalog;
    for (let o = catalog; o && visible; o = o.parent) visible = o.visible;
    if (this.app.desk.holding) visible = false;
    return { view, catalog, visible, busy: !!(catalog?.controls?.held || catalog?.palmPush), depth: catalog?.active ?? 0 };
  }

  context() {
    const { catalog, visible, busy, depth } = this.catalogState();
    const places = this.app.desk.voicePlaces();
    return {
      mode: this.app.mode,
      targets: catalog ? [{ id: 'catalog', label: '카탈로그', aliases: CATALOG_ALIASES, depth, visible, busy }] : [],
      places,
      actions: { back: true, open: true, mode: true, delete: false }, // open exists; the place status gives the reason
    };
  }

  execute(intent) {
    const { view, catalog, visible, busy, depth } = this.catalogState();
    if (intent.action === 'back') {
      if (intent.target !== 'catalog' || !catalog) return { ok: false, reason: 'not-found' };
      if (!visible) return { ok: false, reason: 'hidden' };
      if (busy) return { ok: false, reason: 'busy' };
      if (!(depth > 0)) return { ok: false, reason: 'at-root' };
      catalog.back(); // one level: Contour default index, Flat page
      return catalog.active === depth - 1 && this.app.view === view ? { ok: true } : { ok: false, reason: 'execute-failed' };
    }
    if (intent.action === 'open') {
      if (intent.target !== 'catalog' || !catalog) return { ok: false, reason: 'not-found' };
      const placeId = intent.place?.id ?? intent.place;
      if (placeId !== 'desk') return { ok: false, reason: 'candidate-gone' };
      if (busy) return { ok: false, reason: 'busy' };
      if (!visible && !this.app.desk.holding) return { ok: false, reason: 'hidden' };
      const status = this.app.desk.voicePlaces()[0]?.status ?? 'missing';
      if (status !== 'ready') return { ok: false, reason: `place-${status}` };
      if (!this.app.desk.openNow()) return { ok: false, reason: 'place-unavailable' };
      // Success only once the same Catalog is shown at the tracked desk pose.
      const shown = this.catalogState();
      return shown.catalog === catalog && shown.visible && this.app.desk.place.state === 'attached' ? { ok: true } : { ok: false, reason: 'place-unavailable' };
    }
    if (intent.action === 'mode') {
      if (intent.mode !== 'flat' && intent.mode !== 'contour') return { ok: false, reason: 'unavailable' };
      this.app.request(intent.mode); // the same mode stays a no-op, as in the UI
      return { ok: true };
    }
    return { ok: false, reason: 'unavailable' };
  }

  // Session, view and reference space identify the scope (by identity).
  // A changed scope ends any capture of the old one (and its indication).
  syncScope() {
    const listening = this.speech?.listening;
    if (!this.voice.setScope({ session: this.session, view: this.app.view ?? null, space: this.space })) return;
    this.listenSeq = (this.listenSeq ?? 0) + 1; // a start still pending belongs to the old scope
    this.speech?.cancel();
    if (listening) this.app.dispatchEvent({ type: 'voice', event: { type: 'scope-ended' }, text: messageFor('stale') ?? '' });
  }
  setSession(session) { this.session = session ?? null; if (!session) this.speech.cancel(); this.syncScope(); }
  noteReferenceReset() { this.space++; this.syncScope(); }
  submitText(text) { return this.voice.submitText(text); }
  // Speak: a refused or unavailable start is shown with the module's reason.
  // Only the latest Speak (in the current scope) may report its start result.
  async listen() {
    const seq = this.listenSeq = (this.listenSeq ?? 0) + 1;
    const result = await this.speech.start();
    if (seq !== this.listenSeq) return result; // superseded by a newer Speak or a scope change
    if (result && result.ok === false) this.app.dispatchEvent({ type: 'voice', event: { type: 'unavailable', reason: result.reason }, text: messageFor(result.reason) ?? '' });
    return result;
  }
  cancel() { this.speech.cancel(); }
  update() { this.voice.update(); }
  dispose() { this.speech.dispose(); this.voice.dispose(); }
}
