import { voiceLabelsFor } from './voice/index.js';

// 2D header copy around voice, per voice language. The 2D page follows the
// same setting as the recognizer, the 3D chrome and the status lines
// (review 3). Korean is the original (pre-English) copy.
const DESK_NOTE = 'Opening on the desk works only while the saved desk is found in this session; otherwise the Catalog stays where it is.';
export const VOICE_2D_COPY = Object.freeze({
  en: Object.freeze({
    inputLang: 'en', inputLabel: 'Voice command', placeholder: 'Try “Go back”',
    answerHint: 'Type your answer or press Speak.',
    speakTitle: 'On-device English speech recognition only',
    help: `Voice (prototype): type or say a command in English, e.g. “Go back” or “Open the catalog on my desk”. Speak uses on-device English recognition only and tells you when it is unavailable. ${DESK_NOTE}`,
  }),
  ko: Object.freeze({
    inputLang: 'ko', inputLabel: 'Command in Korean', placeholder: '예: 뒤로',
    answerHint: '답을 입력하거나 말하기를 눌러 주세요.',
    speakTitle: 'On-device Korean speech only',
    help: `Voice (prototype): type or say a Korean command, e.g. “뒤로” or “내 책상 위에 카탈로그 열어줘”. Speak uses on-device Korean recognition only and tells you when it is unavailable. ${DESK_NOTE}`,
  }),
});

export const voice2DCopy = lang => ({ ...VOICE_2D_COPY[String(lang ?? '').toLowerCase().startsWith('en') ? 'en' : 'ko'], speak: voiceLabelsFor(lang).speak });

// The 2D status line for a voice event: a waiting question also says how to
// answer here (type it in the field, or Speak). XR adds its own hint.
export const voiceLogText = (e, copy) => (e.awaitingAnswer && e.text ? `${e.text} ${copy.answerHint}` : e.text);

// Writes the copy into the 2D header. `$` looks an element up by id.
export function applyVoiceCopy($, lang) {
  const copy = voice2DCopy(lang), input = $('voice-text');
  input.lang = copy.inputLang; input.placeholder = copy.placeholder;
  const label = $('voice-text-label'); if (label) label.textContent = copy.inputLabel;
  const speak = $('speak'); speak.title = copy.speakTitle; speak.textContent = copy.speak;
  const help = $('voice-help'); if (help) help.textContent = copy.help;
  return copy;
}
