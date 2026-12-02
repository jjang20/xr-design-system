// Command interpretation for the Room planner app (R4).
//
// `policy.lang` picks the grammar: 'ko-KR' (the default when omitted, so
// existing callers are unchanged) or 'en-US' (interpretEn.js). This file
// holds the Korean grammar; resolution shared by both is in resolve.js.
//
// Pure: it reads a context snapshot (targets, places, exposed actions) and
// returns exactly one of
//   intent      { type:'intent', intent:{ action:'back'|'open'|'mode', ... } }
//   question    { type:'question', slot, prompt, options, pending, resume }
//   cancel      { type:'cancel', reason:'cancel'|'negated'|'correction' }
//   unsupported { type:'unsupported', reason }
//   failure     { type:'failure', reason, place? }
// It never writes app state and never sees audio. Spacing, word order,
// particles and request endings vary freely; negation, quotation, the place
// vs target split and unsupported spatial relations are kept. A command is
// recognized only when the whole utterance fits one grammar, so a lone
// "뒤로" inside "책상 뒤로 옮겨" never becomes Back.
import { QUESTION_PROMPTS } from './messages.js';
import { langFamily } from './lang.js';
import { resolveParsed, resolveAnswer, resolveTargetAnswer, resolvePlaceAnswer, unsupported } from './resolve.js';
import { interpretUtteranceEn, interpretAnswerEn } from './interpretEn.js';

export const DEFAULT_POLICY = Object.freeze({
  // 'ask': "거기"/no place asks where, even with one desk.
  // 'sole': resolve to the only registered desk. Kept for comparison.
  unspecifiedPlace: 'ask',
});

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alt = list => [...new Set(list.filter(Boolean))].sort((a, b) => b.length - a.length).map(escape).join('|') || '(?!)';
const compactOf = s => String(s ?? '').normalize('NFC').toLowerCase()
  .replace(/[\s.,!?~…·:;'"`“”‘’„«»「」『』《》〈〉()[\]{}\-_/]+/g, '');

const QUOTE_MARKS = /["'`“”‘’„«»「」『』《》〈〉]/;
const QUOTATIVE = /라고|라는|라구/;
const LEADING_FILLER = /^(?:(?:음+|으음|어+|그럼|저기요|있잖아)[\s,.!~…]+)+/;
const ONLY_FILLER = /^(?:음+|으음|어+|아+)$/;
const INLINE_FILLERS = /좀|다시|한번|지금|바로|빨리|제발/g;
const ENDINGS = ['주시겠어요', '주시겠어', '주실래요', '주실래', '주겠어요', '주겠어', '줄수있어요', '줄수있어', '줄수있니',
  '줄수있을까요', '줄수있을까', '주면좋겠어요', '주면좋겠어', '봐줄래요', '봐줄래', '봐줘요', '봐줘', '줄래요', '줄래',
  '주세요', '줘요', '줘', '주라', '봐요', '봐'].sort((a, b) => b.length - a.length);

const CANCEL = /^(?:(?:아니(?:야|요|에요)?|아뇨|아냐)?(?:취소(?:해요|해|할래|하자|하기)?|그만(?:해요|해|할래|하자|둬요|둬|두자)?|됐(?:어요|어|다|습니다)|괜찮(?:아요|아|습니다)|안할래(?:요)?|안해(?:요)?|하지마(?:요)?|멈춰(?:요)?|스톱|stop|cancel|nevermind)|아니(?:야|요|에요)?|아뇨|아냐)$/;
const CORRECTION = /^(?:아니(?:야|요|에요)?|아뇨|아냐).+/;
const NEGATION = /지마|지말|말아|않|안돼|안된다|안(?:열|가|돌아|띄|해|바꿔|바꾸|옮|켜|보여|올려|놔|둬)|못(?:열|가|돌아|띄|해|바꿔|바꾸|옮|켜|보여)|필요없|소용없/;
const COMPOUND = new RegExp([
  '그리고', '그다음', '그런다음', '그러고', '다음에', '다음으로', '하고나서', '고나서', '하면서', '면서', '및', '말고', '랑', '하고', 'then', 'and',
  '(?:가|열|띄우|바꾸|돌아가|옮기|켜|지우|삭제하|전환하|보여주|펼치|올리)(?:고|서)',
  '(?:열어|띄워|옮겨|바꿔|올려|가져와)서',
  '(?:간|연|띄운|바꾼|돌아간|한|옮긴)(?:다음|뒤|후)',
].join('|'));
const FAMILIES = {
  back: /뒤로|돌아가|되돌아|이전화면|이전으로|전화면|(?<!책)상위/,
  open: /열어|열자|열래|열기|띄워|띄우|펼쳐|보여|올려|옮겨|가져다/,
  mode: /모드|플랫|컨투어|flat|contour/,
  delete: /삭제|지워|지우|없애|버려/,
};

const PLACE_NOUNS = ['책상', '데스크', 'desk'];
const PLACE_NOUN_END = /(?:책상|데스크|desk)$/;
const PLACE_REL = ['위에다가', '위에다', '위쪽으로', '위쪽에', '위에', '위로', '위', '에다가', '에다', '에', '으로', '로', '쪽으로', '쪽에'];
const UNSUPPORTED_REL = ['뒤', '옆', '앞', '아래', '밑', '안쪽', '안에', '안으로', '속', '사이', '건너편', '맞은편', '반대편', '오른쪽', '왼쪽', '뒤편', '뒷편'];
const DEICTIC = '(?:거기|저기|여기|그곳|저곳|이곳|그쪽|저쪽)';
const MODIFIERS = ['내가쓰는', '제가쓰는', '늘쓰던', '항상쓰던', '평소쓰던', '그때그', '아까그', '우리집', '같은', '원래', '평소', '아까',
  '쓰던', '나의', '저의', '우리', '거기', '저기', '여기', '그', '이', '저', '내', '제'].sort((a, b) => b.length - a.length);
const TARGET_MOD = '(?:같은|아까그|아까|그|이)';
const TARGET_PART = '(?:을|를|은|는|도)';
const OPEN_VERB = `(?:${alt(['열어', '열자', '열래', '열기', '띄워', '띄우자', '펼쳐', '보여', '켜', '옮겨', '올려놔', '올려', '가져다놔', '가져다', '놔', '놓아', '둬', '꺼내'])})(?:요)?`;
const GO = '(?:가(?:요|자|기|라)?|갈래(?:요)?|이동(?:해(?:요)?)?|돌아가(?:요|자|기)?|돌아갈래(?:요)?)';
const STEP = '(?:한단계|1단계|한칸|한계단)';
const BACK_CORE = [
  `뒤로${GO}?`,
  '(?:되)?돌아(?:가(?:요|자|기)?|갈래(?:요)?)',
  `(?:이전|직전|전|상위)(?:화면|페이지|단계|목록|창|메뉴)?(?:으로|로)${GO}?`,
  'back', 'goback',
].join('|');
const MODE = /^(?:모드를|모드)?(?:(?<flat>플랫|flat|평면)|(?<contour>컨투어|contour))(?:모드|화면|버전|방식)?(?:으로|로)?(?:바꿔(?:요)?|바꾸자|바꿀래(?:요)?|전환(?:해(?:요)?|하자|할래(?:요)?)?|변경(?:해(?:요)?|하자)?|해(?:요)?|하자|켜(?:요)?|가(?:요|자)?|돌려(?:요)?|써(?:요)?|쓰자)$/;

function normalize(text) {
  const raw = String(text ?? '').normalize('NFC').trim().toLowerCase();
  let core = compactOf(raw.replace(LEADING_FILLER, ''));
  if (ONLY_FILLER.test(core)) core = '';
  core = core.replace(INLINE_FILLERS, '');
  for (let i = 0; i < 3; i++) {
    const ending = ENDINGS.find(e => core.length > e.length && core.endsWith(e));
    if (!ending) break;
    core = core.slice(0, -ending.length);
  }
  return { core, quoted: QUOTE_MARKS.test(raw) };
}

function stripModifiers(s) {
  for (let changed = true; changed && s;) {
    changed = false;
    const m = MODIFIERS.find(x => s.startsWith(x));
    if (m) { s = s.slice(m.length); changed = true; }
  }
  return s;
}

function targetAliases(target) {
  return [target.label, ...(target.aliases ?? [])].map(compactOf).filter(Boolean);
}

// "창가 쪽" and "창가" name the same side.
const withoutSide = list => [...new Set(list.flatMap(s => [s, s.replace(/쪽$/, '')]).filter(Boolean))];

function placeKeys(place) {
  const keys = [];
  for (const name of [place.label, ...(place.aliases ?? [])].map(compactOf)) {
    const base = name.replace(PLACE_NOUN_END, '');
    const bare = stripModifiers(base);
    if (bare) keys.push(base, bare);
  }
  return withoutSide(keys);
}

function grammar(ctx) {
  const targets = alt((ctx.targets ?? []).flatMap(targetAliases));
  const tph = n => `(?<${n}>${TARGET_MOD}?(?<${n}a>${targets})(?:창)?${TARGET_PART}?)`;
  const named = alt((ctx.places ?? []).flatMap(placeKeys));
  const pph = `(?:(?<deictic>${DEICTIC})(?:에다가|에다|에|으로|로)?|(?<pre>[가-힣a-z0-9]{0,12}?)(?<noun>${alt(PLACE_NOUNS)})(?:${alt(PLACE_REL)})?|(?<pk>${named})(?:${alt(PLACE_REL)}))`;
  return {
    relation: new RegExp(`(?:${alt(PLACE_NOUNS)}|${targets})(?:의)?(?:${alt(UNSUPPORTED_REL)})`),
    back: new RegExp(`^(?:(?<bt>${targets})(?:창)?에서)?${STEP}?(?:${BACK_CORE})$`),
    open: new RegExp(`^${tph('t1')}?${pph}?${tph('t2')}?${OPEN_VERB}$`),
  };
}

function parse(text, ctx) {
  const { core, quoted } = normalize(text);
  if (!core) return { kind: 'empty' };
  if (quoted || QUOTATIVE.test(core)) return { kind: 'quoted' };
  if (CANCEL.test(core)) return { kind: 'cancel' };
  if (CORRECTION.test(core)) return { kind: 'correction' };
  if (NEGATION.test(core)) return { kind: 'negated' };
  const g = grammar(ctx);
  if (g.relation.test(core)) return { kind: 'relation' };
  const families = Object.values(FAMILIES).filter(re => re.test(core)).length;
  if (COMPOUND.test(core) || families > 1) return { kind: 'compound' };
  let m = g.back.exec(core);
  if (m) return { kind: 'back', targetAlias: m.groups.bt ?? null };
  m = MODE.exec(core);
  if (m) return { kind: 'mode', mode: m.groups.flat ? 'flat' : 'contour' };
  if (FAMILIES.delete.test(core)) return { kind: 'delete' };
  m = g.open.exec(core);
  if (m && !(m.groups.t1 && m.groups.t2)) {
    const { deictic, noun, pk, pre = '' } = m.groups;
    let place = { ref: 'omitted' };
    if (deictic) place = { ref: 'deictic' };
    else if (pk) place = { ref: 'named', variants: withoutSide([pk]) }; // "창가에", no 책상
    else if (noun) {
      const bare = stripModifiers(pre);
      if (/(?:을|를|은|는|도|의)$/.test(bare)) return { kind: 'unknown', core }; // "소파를 책상에"
      place = bare ? { ref: 'named', variants: withoutSide([pre, bare]) } : { ref: 'generic' };
    }
    return { kind: 'open', targetAlias: m.groups.t1a ?? m.groups.t2a ?? null, place };
  }
  return { kind: 'unknown', core };
}

const LEX = { prompts: QUESTION_PROMPTS, targetAliases, placeKeys };

// `policy.lang` (default 'ko-KR') selects the language; the rest of the
// policy is shared.
export function interpretUtterance(text, context, policy) {
  const ctx = context ?? {};
  const pol = { ...DEFAULT_POLICY, ...policy };
  if (langFamily(pol.lang) === 'en') return interpretUtteranceEn(text, ctx, pol);
  return resolveParsed(parse(text, ctx), ctx, pol, undefined, LEX);
}

const POLITE_END = ['이에요', '에요', '이요', '요', '입니다'];
const peel = (list, suffixes) => list.flatMap(s => [s, ...suffixes.filter(x => s.length > x.length && s.endsWith(x)).map(x => s.slice(0, -x.length))]);

function fragmentVariants(core) {
  let list = peel(peel([core], POLITE_END), PLACE_REL);
  list = list.flatMap(s => [s, s.replace(PLACE_NOUN_END, '')]);
  list = list.flatMap(s => [s, stripModifiers(s)]);
  return withoutSide(list);
}

function answerFragment(core, asked, ctx, policy) {
  const { slot, resume = {} } = asked;
  const variants = fragmentVariants(core);
  if (slot === 'target') {
    const aliasVariants = peel(peel([core], POLITE_END), ['을', '를', '은', '는', '창']);
    const hits = (resume.candidates ?? []).filter(t => targetAliases(t).some(a => aliasVariants.includes(a)));
    if (hits.length !== 1) return unsupported(hits.length ? 'unresolved-answer' : 'unrelated-answer');
    return resolveTargetAnswer(ctx, asked, hits[0].id, policy, LEX);
  }
  const candidates = resume.candidates ?? [];
  const peeled = peel(peel([core], POLITE_END), PLACE_REL);
  // "책상", "내 책상이요": a desk, but not which one. The desk noun must be
  // said; modifier or pointing words alone ("아까", "거기") are not a desk.
  const generic = peeled.some(s => PLACE_NOUN_END.test(s) && !stripModifiers(s.replace(PLACE_NOUN_END, '')));
  // An offered option may be answered by its shown label ("내 책상"), and
  // a sole offered option by the bare noun. Both are re-validated below.
  let hits = candidates.filter(p => placeKeys(p).some(k => variants.includes(k))
    || [p.label, ...(p.aliases ?? [])].map(compactOf).some(l => peeled.includes(l)));
  if (!hits.length && generic && candidates.length === 1) hits = candidates;
  if (hits.length === 1) return resolvePlaceAnswer(ctx, asked, hits[0].id, policy, LEX);
  if (hits.length > 1) return unsupported('unresolved-answer');
  return unsupported(generic ? 'unresolved-answer' : 'unrelated-answer');
}

// Interpret an utterance as the answer to `asked` (a question result).
// A full command for the same action may re-specify slots; a different
// command, or a fragment matching no offered candidate, runs nothing.
export function interpretAnswer(text, asked, context, policy) {
  const ctx = context ?? {};
  const pol = { ...DEFAULT_POLICY, ...policy };
  if (langFamily(pol.lang) === 'en') return interpretAnswerEn(text, asked, ctx, pol);
  return resolveAnswer(parse(text, ctx), asked, ctx, pol, LEX, answerFragment);
}
