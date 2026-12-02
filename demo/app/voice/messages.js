// Voice/text command feedback copy (R4), Korean and English. Each line says
// what happened and, when there is one, the single next step. Same nouns
// throughout: 카탈로그, 책상, 손이나 컨트롤러 / catalog, desk, hands or
// controllers. `messageFor(reason)` without a lang stays Korean.
import { langFamily } from './lang.js';

export const QUESTION_PROMPTS = Object.freeze({
  place: '어느 책상에 열까요?',
  where: '어디에 열까요?',
  target: '무엇을 열까요?',
  backTarget: '어느 창에서 뒤로 갈까요?',
});

const USE_HANDS = '손이나 컨트롤러로 조작해 주세요.';

export const VOICE_MESSAGES = Object.freeze({
  // Understood, deliberately not run.
  cancel: '취소했어요.',
  negated: '실행하지 않았어요.',
  correction: '취소했어요. 다시 말해 주세요.',
  'at-root': '이미 첫 화면이에요.',
  busy: '창을 잡고 있어서 실행하지 않았어요. 손을 뗀 뒤 다시 말해 주세요.',
  hidden: '카탈로그가 메뉴에 가려져 있어요. 메뉴를 닫은 뒤 다시 말해 주세요.',
  unavailable: '지금은 이 명령을 쓸 수 없어요.',
  disabled: '삭제는 아직 쓸 수 없어요.',
  'not-found': '그 창을 찾지 못했어요.',
  quoted: '인용한 말은 실행하지 않아요. 명령만 말해 주세요.',
  compound: '한 번에 하나씩 말해 주세요.',
  // The recognizer delivered the speech in pieces; nothing ran.
  segmented: '한 번에 이어서 다시 말해 주세요.',
  relation: '책상 위에 여는 것만 할 수 있어요.',
  unknown: '이해하지 못했어요. 예: "뒤로", "내 책상에 카탈로그 열어 줘"',
  empty: '아무 말도 듣지 못했어요.',
  // Answers to a question.
  // The question is gone after these, so recovery is the whole command.
  'unrelated-answer': '질문을 취소했어요. 명령을 처음부터 다시 말해 주세요.',
  'unresolved-answer': '어느 것인지 알 수 없어 취소했어요. 명령을 처음부터 다시 말해 주세요.',
  'candidate-gone': '그 책상을 더 이상 찾을 수 없어요. 다시 말해 주세요.',
  expired: '질문 시간이 지났어요. 처음부터 다시 말해 주세요.',
  // Desk placement. No fallback placement in front of the viewer.
  'place-missing': '등록된 책상을 찾지 못했어요. 책상을 먼저 등록해 주세요.',
  'place-untracked': '책상 위치를 아직 찾지 못했어요. 책상 쪽을 바라본 뒤 다시 말해 주세요.',
  'place-restoring': '책상 위치를 불러오는 중이에요. 잠시 뒤 다시 말해 주세요.',
  'place-other-room': '이 책상은 다른 방에 있어요.',
  'place-denied': '공간 정보 권한이 없어 책상을 쓸 수 없어요. 권한을 허용한 뒤 다시 말해 주세요.',
  'place-invalid': '책상 위치가 맞지 않아요. 책상을 다시 등록해 주세요.',
  'place-unavailable': '지금은 책상에 열 수 없어요. 책상 쪽을 바라본 뒤 다시 말해 주세요.',
  // Execution and lifecycle.
  'execute-failed': '실행하지 못했어요. 다시 시도해 주세요.',
  'execute-error': '실행 중 문제가 생겼어요. 다시 시도해 주세요.',
  'context-error': '지금 화면 상태를 읽지 못했어요. 다시 시도해 주세요.',
  closed: '음성 명령이 꺼져 있어요.',
  cancelled: '듣기를 취소했어요.',
  stale: '화면이 바뀌어 듣기를 취소했어요. 다시 시도해 주세요.',
  // Recognizer availability. Nothing falls back to remote recognition.
  'no-recognizer': `이 브라우저는 음성 인식을 지원하지 않아요. ${USE_HANDS}`,
  'no-local-option': `기기 안에서 처리하는 음성 인식을 쓸 수 없어요. ${USE_HANDS}`,
  'no-availability-query': `기기 안 한국어 인식을 확인할 수 없어요. ${USE_HANDS}`,
  'query-rejected': `음성 인식 상태를 확인하지 못했어요. ${USE_HANDS}`,
  'unknown-availability': `음성 인식 상태를 알 수 없어요. ${USE_HANDS}`,
  'local-unavailable': `이 기기에서는 한국어 음성 인식을 쓸 수 없어요. ${USE_HANDS}`,
  'local-downloadable': `한국어 음성 인식이 설치되어 있지 않아요. ${USE_HANDS}`,
  'local-downloading': '한국어 음성 인식을 설치하는 중이에요. 설치가 끝난 뒤 다시 시도해 주세요.',
  'start-failed': '음성 인식을 시작하지 못했어요. 다시 시도해 주세요.',
  'asr-start-failed': '음성 인식을 시작하지 못했어요. 다시 시도해 주세요.',
  'asr-not-allowed': '마이크 권한이 없어요. 사이트 설정에서 마이크를 허용해 주세요.',
  'asr-service-not-allowed': `이 사이트에서는 음성 인식을 쓸 수 없어요. ${USE_HANDS}`,
  'asr-no-speech': '말소리를 듣지 못했어요. 다시 말해 주세요.',
  'asr-no-result': '알아듣지 못했어요. 다시 말해 주세요.',
  'asr-audio-capture': '마이크를 찾지 못했어요. 마이크 연결을 확인해 주세요.',
  'asr-network': `음성 인식 연결에 문제가 생겼어요. ${USE_HANDS}`,
  'asr-language-not-supported': `한국어 음성 인식을 지원하지 않아요. ${USE_HANDS}`,
  'asr-aborted': '듣기를 멈췄어요.',
});

export const QUESTION_PROMPTS_EN = Object.freeze({
  place: 'Which desk?',
  where: 'Where should I open it?',
  target: 'What should I open?',
  backTarget: 'Which window should go back?',
});

const USE_HANDS_EN = 'Use your hands or controllers instead.';

export const VOICE_MESSAGES_EN = Object.freeze({
  cancel: 'Cancelled.',
  negated: 'OK, I won’t do that.',
  correction: 'Cancelled. Please say it again.',
  'at-root': 'You’re already on the first screen.',
  busy: 'You’re holding the window. Let go, then try again.',
  hidden: 'The menu is covering the catalog. Close the menu, then try again.',
  unavailable: 'That command isn’t available right now.',
  disabled: 'Delete isn’t available yet.',
  'not-found': 'I couldn’t find that window.',
  quoted: 'I don’t run quoted words. Just say the command.',
  compound: 'One command at a time, please.',
  // The recognizer delivered the speech in pieces; nothing ran.
  segmented: 'Please say that again in one go.',
  relation: 'I can only open it on the desk.',
  unknown: 'Sorry, I didn’t get that. Try “Go back” or “Open the catalog on my desk.”',
  empty: 'I didn’t hear anything.',
  // The question is gone after these, so recovery is the whole command.
  'unrelated-answer': 'Question cancelled. Say the whole command again.',
  'unresolved-answer': 'Not sure which one, so I cancelled. Say the whole command again.',
  'candidate-gone': 'I can’t find that desk anymore. Please say it again.',
  expired: 'The question timed out. Please start again.',
  'place-missing': 'No desk is set. Use Set desk first.',
  'place-untracked': 'I can’t see your desk yet. Look toward it, then try again.',
  'place-restoring': 'Still finding your desk. Try again in a moment.',
  'place-other-room': 'That desk is in another room.',
  'place-denied': 'Spatial permission is off, so I can’t use your desk. Allow it, then try again.',
  'place-invalid': 'Your desk’s position doesn’t match. Set your desk again.',
  'place-unavailable': 'I can’t open it on your desk right now. Look toward your desk, then try again.',
  'execute-failed': 'That didn’t work. Please try again.',
  'execute-error': 'Something went wrong. Please try again.',
  'context-error': 'I couldn’t read the current screen. Please try again.',
  closed: 'Voice commands are off.',
  cancelled: 'Stopped listening.',
  stale: 'The view changed, so I stopped listening. Please try again.',
  'no-recognizer': `This browser doesn’t support speech recognition. ${USE_HANDS_EN}`,
  'no-local-option': `On-device speech recognition isn’t available. ${USE_HANDS_EN}`,
  'no-availability-query': `I can’t check for on-device English recognition. ${USE_HANDS_EN}`,
  'query-rejected': `I couldn’t check speech recognition. ${USE_HANDS_EN}`,
  'unknown-availability': `Speech recognition status is unknown. ${USE_HANDS_EN}`,
  'local-unavailable': `English speech recognition isn’t available on this device. ${USE_HANDS_EN}`,
  'local-downloadable': `English speech recognition isn’t installed. ${USE_HANDS_EN}`,
  'local-downloading': 'English speech recognition is still installing. Try again when it’s done.',
  'start-failed': 'Couldn’t start speech recognition. Please try again.',
  'asr-start-failed': 'Couldn’t start speech recognition. Please try again.',
  'asr-not-allowed': 'No microphone access. Allow the microphone in site settings.',
  'asr-service-not-allowed': `Speech recognition isn’t allowed on this site. ${USE_HANDS_EN}`,
  'asr-no-speech': 'I didn’t hear you. Please say it again.',
  'asr-no-result': 'I didn’t catch that. Please say it again.',
  'asr-audio-capture': 'No microphone found. Check that it’s connected.',
  'asr-network': `Speech recognition lost its connection. ${USE_HANDS_EN}`,
  'asr-language-not-supported': `English speech recognition isn’t supported. ${USE_HANDS_EN}`,
  'asr-aborted': 'Stopped listening.',
});

// Fixed chrome the app shows around voice: the Speak button and the line
// shown while the recognizer is listening.
// answerHint: for XR, where answering a question needs another Speak press.
// It is kept out of the question prompt because the prompt is also shown
// in 2D, where the answer is typed, and the prompt plus hint would wrap the
// 0.20 m status line.
export const VOICE_LABELS = Object.freeze({ speak: '말하기', listening: '듣는 중…', answerHint: '말하기를 눌러 답해 주세요.' });
export const VOICE_LABELS_EN = Object.freeze({ speak: 'Speak', listening: 'Listening…', answerHint: 'Press Speak to answer.' });

const TABLES = {
  ko: { messages: VOICE_MESSAGES, prompts: QUESTION_PROMPTS, labels: VOICE_LABELS, asr: '음성 인식에 문제가 생겼어요. 다시 시도해 주세요.' },
  en: { messages: VOICE_MESSAGES_EN, prompts: QUESTION_PROMPTS_EN, labels: VOICE_LABELS_EN, asr: 'Speech recognition had a problem. Please try again.' },
};

export const questionPromptsFor = lang => TABLES[langFamily(lang)].prompts;
export const voiceLabelsFor = lang => TABLES[langFamily(lang)].labels;

export function messageFor(reason, lang) {
  if (typeof reason !== 'string') return null;
  const table = TABLES[langFamily(lang)];
  if (Object.hasOwn(table.messages, reason)) return table.messages[reason];
  if (reason.startsWith('asr-')) return table.asr;
  if (reason.startsWith('place-')) return table.messages['place-unavailable'];
  return null;
}
