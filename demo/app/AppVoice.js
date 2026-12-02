import { VoiceCommands, LocalSpeechInput, VOICE_LANG, voiceLabelsFor } from './voice/index.js';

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
// Language: VOICE_LANG (en-US, the 12/4 demo) unless `lang` is given; the
// grammar, recognizer, copy and the labels shown in questions follow it.
// Names per language: the Korean list is the original one; English adds only
// its own words, so neither setting accepts the other's extras.
export const CATALOG_ALIASES = Object.freeze(['카탈로그', '목록', '목록 창', '카탈로그 창', '가구 목록', '가구 카탈로그', 'catalog']);
export const CATALOG_ALIASES_EN = Object.freeze(['catalog', 'furniture catalog']);
const isEn = lang => String(lang ?? '').toLowerCase().startsWith('en');
export const catalogLabel = lang => (isEn(lang) ? 'Catalog' : '카탈로그');
export const catalogAliases = lang => (isEn(lang) ? CATALOG_ALIASES_EN : CATALOG_ALIASES);
// The Catalog page path (item identities, root first) and its comparison.
const pathOf = catalog => (catalog ? [...(catalog.path ?? catalog.levels?.map(l => l.item) ?? [])] : []);
const samePath = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export class AppVoice {
  constructor({ app, scope = globalThis, now = () => Date.now(), probe, lang = VOICE_LANG } = {}) {
    this.app = app; this.session = null; this.space = 0;
    // Every app change that can affect a voice target is part of the scope:
    // `changes` counts them (noteChange). AppSession.interruptInput reports
    // the transitions, the Catalog reports page moves, and observe() catches
    // per frame what the voice context sees (page, shown, held). Each
    // utterance also remembers that state, re-checked just before it runs.
    this.changes = 0; this.boundCatalog = null; this.starts = new Map(); this.seen = null;
    this.onNavigate = () => this.noteChange('catalog');
    this.voice = new VoiceCommands({ getContext: () => this.context(), execute: (intent, meta) => this.execute(intent, meta), now, lang });
    this.lang = this.voice.lang;
    const say = reason => this.voice.message(reason), labels = voiceLabelsFor(this.lang);
    this.speech = new LocalSpeechInput({ voice: this.voice, scope, ...(probe ? { probe } : {}) });
    this.last = null;
    this.voice.subscribe(event => {
      // text: what the status line shows now; null keeps the current line.
      let text = null;
      if (event.type === 'listening') this.noteStart(event.utteranceId);
      else if (event.type === 'result' || event.type === 'aborted') this.starts.delete(event.utteranceId);
      if (event.type === 'listening') text = event.source === 'asr' ? labels.listening : null;
      else if (event.type === 'interim') text = event.text;
      else if (event.type === 'question') text = event.question.prompt;
      else if (event.type === 'question-cleared') text = event.reason === 'expired' ? say('expired') : event.reason === 'scope' ? say('stale') : null;
      else if (event.type === 'aborted') text = say('cancelled') ?? '';
      else if (event.type === 'result') {
        this.last = event.result;
        const r = event.result;
        text = r.type === 'question' ? null : r.type === 'intent' ? '' : say(r.reason) ?? '';
      }
      // awaitingAnswer: a question is now on screen; each display adds its
      // own answer hint (XR: press Speak; 2D: type or press Speak).
      app.dispatchEvent({ type: 'voice', event, text, ...(event.type === 'question' ? { awaitingAnswer: true } : {}) });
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
    const places = this.app.desk.voicePlaces(this.lang);
    return {
      mode: this.app.mode,
      targets: catalog ? [{ id: 'catalog', label: catalogLabel(this.lang), aliases: catalogAliases(this.lang), depth, visible, busy }] : [],
      places,
      actions: { back: true, open: true, mode: true, delete: false }, // open exists; the place status gives the reason
    };
  }

  // What a voice command acts on, as the user sees it: the view, the Catalog
  // page, and whether the Catalog is shown and free (not held or pushed).
  // Desk tracking (ready / untracked) is left out on purpose: it can flicker
  // per frame, and Open re-checks it when it runs.
  snapshot() {
    const { view, catalog, visible, busy } = this.catalogState();
    return { view, catalog, path: pathOf(catalog), shown: `${visible ? 1 : 0}${busy ? 1 : 0}` };
  }
  static same(a, b) { return a.view === b.view && a.catalog === b.catalog && a.shown === b.shown && samePath(a.path, b.path); }
  noteStart(id) {
    this.starts.set(id, { changes: this.changes, ...this.snapshot() });
    if (this.starts.size > 8) this.starts.delete(this.starts.keys().next().value);
  }
  // True when anything voice acts on changed since this utterance began,
  // whether or not that change sent an event (a direct page change does not).
  movedSince(id) {
    const start = this.starts.get(id);
    return !!start && (start.changes !== this.changes || !AppVoice.same(start, this.snapshot()));
  }
  // One app change: retires the open utterance, a pending Speak and a pending
  // question (module scope), and ends a capture with the stale message.
  noteChange(reason = 'change') { this.lastChange = reason; this.changes++; this.syncScope(); }
  // Per frame: a change no event reported (a hold, a pushed window, a page
  // set directly, the Catalog shown or hidden) still counts.
  observe() {
    const now = this.snapshot(), was = this.seen;
    this.seen = now;
    if (was && !AppVoice.same(was, now)) this.noteChange('observed');
  }

  execute(intent, meta) {
    if (this.movedSince(meta?.utteranceId)) return { ok: false, reason: 'stale' }; // something changed since it began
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

  // Session, view, reference space and the app change count identify the
  // scope. A changed scope ends any capture of the old one (and its
  // indication), so a request begun before a change never runs after it.
  syncScope() {
    this.bindCatalog(this.app.view?.catalog ?? null);
    const listening = this.speech?.listening;
    if (!this.voice.setScope({ session: this.session, view: this.app.view ?? null, space: this.space, changes: this.changes })) return;
    this.seen = this.snapshot();
    this.listenSeq = (this.listenSeq ?? 0) + 1; // a start still pending belongs to the old scope
    this.speech?.cancel();
    if (listening) this.app.dispatchEvent({ type: 'voice', event: { type: 'scope-ended' }, text: this.voice.message('stale') ?? '' });
  }
  setSession(session) { this.session = session ?? null; if (!session) this.speech.cancel(); this.syncScope(); }
  noteReferenceReset() { this.space++; this.syncScope(); }
  // Typed text is newer input: a Speak still starting may not report over it
  // (its late 'cancelled' must not cover the question this text raised).
  submitText(text) { this.listenSeq = (this.listenSeq ?? 0) + 1; return this.voice.submitText(text); }
  // Speak: a refused or unavailable start is shown with the module's reason.
  // Only the latest Speak (in the current scope) may report its start result.
  async listen() {
    const seq = this.listenSeq = (this.listenSeq ?? 0) + 1;
    const result = await this.speech.start();
    if (seq !== this.listenSeq) return result; // superseded by a newer Speak or a scope change
    if (result && result.ok === false) this.app.dispatchEvent({ type: 'voice', event: { type: 'unavailable', reason: result.reason }, text: this.voice.message(result.reason) ?? '' });
    return result;
  }
  cancel() { this.speech.cancel(); }
  update() { this.voice.update(); }
  bindCatalog(catalog) {
    if (catalog === this.boundCatalog) return;
    for (const type of ['open', 'back']) {
      this.boundCatalog?.removeEventListener(type, this.onNavigate);
      catalog?.addEventListener(type, this.onNavigate);
    }
    this.boundCatalog = catalog;
  }
  dispose() { this.bindCatalog(null); this.speech.dispose(); this.voice.dispose(); }
}
