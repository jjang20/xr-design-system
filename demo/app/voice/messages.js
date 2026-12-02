// Korean copy for voice/text command feedback (R4). Each line says what
// happened and, when there is one, the single next step. Same nouns
// throughout: 카탈로그, 책상, 손이나 컨트롤러.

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
  relation: '책상 위에 여는 것만 할 수 있어요.',
  unknown: '이해하지 못했어요. 예: "뒤로", "내 책상에 카탈로그 열어 줘"',
  empty: '아무 말도 듣지 못했어요.',
  // Answers to a question.
  'unrelated-answer': '질문을 취소했어요. 다시 말해 주세요.',
  'unresolved-answer': '어느 책상인지 알 수 없어 취소했어요. 책상 이름으로 다시 말해 주세요.',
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

export function messageFor(reason) {
  if (typeof reason !== 'string') return null;
  if (VOICE_MESSAGES[reason]) return VOICE_MESSAGES[reason];
  if (reason.startsWith('asr-')) return '음성 인식에 문제가 생겼어요. 다시 시도해 주세요.';
  if (reason.startsWith('place-')) return VOICE_MESSAGES['place-unavailable'];
  return null;
}
