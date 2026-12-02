// Recognition and command language for R4 voice/text commands.
//
// VOICE_LANG is the demo setting (English, 2026-12-04). The app passes it as
// `lang` to VoiceCommands, LocalSpeechInput and messageFor. A call that passes
// no lang keeps the original Korean behaviour (FALLBACK_LANG) so existing
// callers and their tests are unchanged until they opt in.
export const VOICE_LANG = 'en-US';
export const FALLBACK_LANG = 'ko-KR';
export const SUPPORTED_LANGS = Object.freeze(['en-US', 'ko-KR']);

// Canonical BCP 47 tag for a supported language. Any en-* runs the English
// grammar but keeps the tag it was given for the recognizer; same for ko-*.
export function resolveLang(lang = FALLBACK_LANG) {
  const tag = String(lang ?? FALLBACK_LANG).trim();
  const family = tag.toLowerCase().split(/[-_]/)[0];
  if (family === 'en' || family === 'ko') return tag.replace('_', '-');
  throw new RangeError(`Unsupported voice language: ${tag}`);
}

export const langFamily = lang => (resolveLang(lang).toLowerCase().startsWith('en') ? 'en' : 'ko');
