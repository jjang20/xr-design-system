// English command grammar for the Room planner app (R4, 'en-US').
//
// Same contract and safety rules as the Korean grammar in interpret.js; both
// resolve through resolve.js. Case, punctuation, contractions, articles and
// polite wrappers ("can you", "please", "for me") vary freely. Negation,
// quotation, compound requests and spatial relations other than "on the
// desk" are kept and run nothing. A command is recognized only when the whole
// utterance fits one grammar, so "back" inside "put it behind my desk" or
// "bring it back" never becomes Back.
//
// Callers go through interpretUtterance / interpretAnswer in interpret.js
// with `policy.lang = 'en-US'`.
import { QUESTION_PROMPTS_EN } from './messages.js';
import { resolveParsed, resolveAnswer, resolveTargetAnswer, resolvePlaceAnswer, unsupported } from './resolve.js';

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alt = list => [...new Set(list.filter(Boolean))].sort((a, b) => b.length - a.length).map(escape).join('|') || '(?!)';

const CONTRACTIONS = [
  [/\b(?:can't|cannot|cant)\b/g, 'can not'], [/\b(?:won't|wont)\b/g, 'will not'],
  [/\b(do|does|did|is|are|was|should|would|could|need)n'?t\b/g, '$1 not'],
  [/\blet's\b/g, 'let us'], [/\bi'm\b/g, 'i am'], [/\b(it|that|what|there|here)'s\b/g, '$1 is'],
  [/'re\b/g, ' are'], [/'ll\b/g, ' will'], [/'d\b/g, ' would'], [/'ve\b/g, ' have'],
];

// Lowercase words separated by single spaces; punctuation becomes a space.
// Shared by utterances, target aliases and desk names so they compare alike.
export function wordsOf(text) {
  let s = String(text ?? '').normalize('NFKC').replace(/[‘’ʼ´`]/g, "'").toLowerCase();
  for (const [re, to] of CONTRACTIONS) s = s.replace(re, to);
  return s.replace(/'/g, '').replace(/\bcatalogue(s?)\b/g, 'catalog$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const DOUBLE_QUOTES = /["“”„«»「」『』]/;
// 'go back' and 'Go back!': an opening quote after a space or the start, a
// closing quote after a letter, digit or closing punctuation. An apostrophe
// inside a word ("let's", "don't") is neither.
// The quoted text may itself contain apostrophes ('Let's go back!').
const SINGLE_QUOTED = /(?:^|[\s(])'.*?[\p{L}\p{N}.!?…,]'(?=$|[\s.,!?;:)])/u;
// Hesitation sounds carry no meaning anywhere in an utterance; the words
// that only mean something at an edge ("so", "okay", "now") are stripped
// there. Leading and trailing politeness is stripped the same way.
const FILLER_SOUNDS = /\b(?:um+|uh+|uhm|er+|erm|hmm+|mm+|ah+)\b/g;
const LEADING_FILLER = /^(?:(?:oh|ok|okay|so|well|hey|alright|all right|excuse me)\s+)+/;
const TRAILING_FILLER = /(?:\s+(?:oh|ok|okay|so|then|there you go))+$/;
const LEADING_POLITE = /^(?:please|kindly|can you|could you|would you|will you|can u|could u|i want to|i wanna|i would like to|i want you to|i need you to|i need to|help me|go ahead and|let us|lets|now)\s+/;
const TRAILING_POLITE = /\s+(?:please|for me|now|right now|again|thanks|thank you|real quick|quickly|ok|okay|if you could|if you can|if you would|if you would not mind|if you do not mind|if possible|would you|could you|will you|can you|when you can)$/;
const INLINE_POLITE = /\b(?:please|just)\b/g;

const QUOTATIVE = /\b(?:say|says|said|saying|tell|told|called|word|words|mean|means|meaning|phrase|command|commands)\b/;
const CANCEL = /^(?:(?:no|nope|nah|wait)\s+)*(?:cancel(?:\s+(?:that|it|this))?|never\s?mind|forget\s+(?:it|that|about\s+it)|stop(?:\s+(?:that|it|listening))?|scratch\s+that|abort|quit|that\s+is\s+all|i\s+am\s+(?:good|done)|not\s+now|nothing|no\s+thanks|no\s+thank\s+you|do\s+not|do\s+not\s+do\s+(?:it|that))$|^(?:no|nope|nah)(?:\s+(?:no|nope|nah))*$/;
const CORRECTION = /^(?:(?:wait|actually|sorry)\s+)*(?:no|nope|nah)(?!\s+(?:need|more|longer)\b)\s+\S/;
const NEGATION = /\b(?:not|never|no need|no longer|without|stop|cancel|quit)\b/;
const COMPOUND = /\b(?:and|then|after that|afterwards|also|plus|as well|while|followed by)\b/;
const FAMILIES = {
  back: /\bback(?!\s+to\s+(?:the\s+)?(?:flat|contour)\b)\b|\bbackwards?\b|\bprevious\b|\bprior\b|\breturn\b/,
  open: /\b(?:open|bring|pull up|put|show|display|place|move|launch|set up)\b/,
  mode: /\b(?:mode|flat|contour)\b/,
  delete: /\b(?:delete|remove|erase|trash|get rid of)\b/,
};

const DESK = 'desk';
// "your", "her", "their" name someone else's desk, so they are not modifiers:
// "on your desk" looks for a desk called "your" and finds none.
const MODIFIERS = ['the same', 'my own', 'my', 'the', 'our', 'this', 'that', 'same', 'own', 'usual', 'regular', 'a', 'an', 'mine'];
const MODIFIER_RE = new RegExp(`^(?:(?:${alt(MODIFIERS)})\\s+)+`);
const stripModifiers = s => s.replace(MODIFIER_RE, '');
// "window side" and "window" name the same side.
const withoutSide = list => [...new Set(list.flatMap(s => [s, s.replace(/\s+side$/, '')]).filter(Boolean))];

const REL = ['behind', 'beside', 'besides', 'next to', 'under', 'underneath', 'below', 'beneath', 'in front of', 'in back of',
  'to the left of', 'to the right of', 'on the left of', 'on the right of', 'left of', 'right of', 'to the left', 'to the right',
  'inside', 'near', 'nearby', 'across from', 'opposite', 'between', 'around', 'above', 'against', 'off'];
const DET = '(?:(?:the|my|this|that|our|your|same|a|an)\\s+)*';
const TWIN = '(?:\\s+(?:window|panel|screen|app|menu))?';
const UNIT = '(?:level|step|screen|page|view|menu)';
const PREV = `(?:(?:the\\s+)?(?:previous|last|prior)(?:\\s+(?:${UNIT}|list|one))?|(?:the\\s+)?(?:${UNIT}|one)\\s+before(?:\\s+(?:this|that)(?:\\s+(?:one|${UNIT}))?)?)`;
const BACK_CORE = [
  `(?:(?:go|take me|move|step|navigate|head|jump|get)\\s+)?back(?:wards?)?(?:\\s+(?:one|a|1)\\s+${UNIT})?(?:\\s+to\\s+${PREV})?`,
  `(?:go|return|navigate|head|take me|move|jump|get)(?:\\s+back)?\\s+to\\s+${PREV}`,
  `(?:the\\s+)?(?:previous|last|prior)\\s+${UNIT}`,
  `(?:go\\s+)?(?:one|a|1)\\s+${UNIT}\\s+back`,
  `(?:go\\s+)?up\\s+(?:one|a|1)\\s+level`,
].join('|');
const OPEN_VERB = '(?:open(?:\\s+up)?|bring(?:\\s+up)?(?:\\s+me)?|pull\\s+up|put(?:\\s+up)?|show(?:\\s+me)?|display|place|move|launch|set\\s+up|get(?:\\s+me)?)';
const PREP = '(?:on\\s+top\\s+of|over\\s+to|over\\s+on|up\\s+on|onto|on\\s+to|on|to|at)';
const PLACE_DET = '(?:(?:the|my|our|this|that|same|own|usual|regular|a|an)\\s+)*';
const MODE = /^(?:(?:switch|change|go|turn|set|move|flip)(?:\s+(?:it|the\s+mode|mode|the\s+view|view|over|back))*(?:\s+(?:to|into|on))?\s+|(?:use|enable)\s+|set\s+(?:the\s+)?mode\s+to\s+)(?:the\s+)?(?<m>flat|contour)(?:\s+(?:mode|view|version|layout))?$/;

function normalize(text) {
  const raw = String(text ?? '').normalize('NFKC').trim();
  const quoted = DOUBLE_QUOTES.test(raw) || SINGLE_QUOTED.test(raw.replace(/[‘’]/g, "'"));
  let core = wordsOf(raw).replace(FILLER_SOUNDS, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i++) {
    const next = core.replace(LEADING_FILLER, '').replace(TRAILING_FILLER, '').replace(LEADING_POLITE, '').replace(TRAILING_POLITE, '');
    if (next === core) break;
    core = next;
  }
  core = core.replace(INLINE_POLITE, ' ').replace(/\s+/g, ' ').trim();
  return { core, quoted };
}

function targetAliases(target) {
  return [target.label, ...(target.aliases ?? [])].map(wordsOf).filter(Boolean);
}

function placeKeys(place) {
  const keys = [];
  for (const name of [place.label, ...(place.aliases ?? [])].map(wordsOf)) {
    const base = name.replace(/(?:^|\s+)desks?$/, '');
    const bare = stripModifiers(base);
    if (bare) keys.push(base, bare);
  }
  return withoutSide(keys);
}

const LEX = { prompts: QUESTION_PROMPTS_EN, targetAliases, placeKeys };

function grammar(ctx) {
  const targets = alt((ctx.targets ?? []).flatMap(targetAliases));
  const tph = n => `(?:${DET}(?<${n}a>${targets})${TWIN}|(?<${n}p>it|that|this|this one|that one))`;
  const named = alt((ctx.places ?? []).flatMap(placeKeys));
  const pph = `(?:(?<deictic>(?:(?:over|right|in|on|up|out)\\s+)?(?:there|here))|${PREP}\\s+${PLACE_DET}(?<pre>(?:[\\p{L}\\p{N}]+\\s+){0,3}?)(?<noun>${DESK})|${PREP}\\s+${PLACE_DET}(?<pk>${named})(?:\\s+one)?)`;
  return {
    relation: new RegExp(`\\b(?:${alt(REL)})\\s+(?:(?:the|my|our|this|that|your|a|same)\\s+)*(?:[\\p{L}\\p{N}]+\\s+){0,2}?(?:${DESK}s?|${targets})\\b`, 'u'),
    back: new RegExp(`^(?:(?:in|on|from)\\s+${DET}(?<bt>${targets})${TWIN}\\s+)?(?:${BACK_CORE})(?:\\s+(?:in|on|from)\\s+${DET}(?<bt2>${targets})${TWIN})?$`),
    open: new RegExp(`^${OPEN_VERB}(?:\\s+${tph('t1')})?(?:\\s+(?:up|out|over))?(?:\\s+${pph})?(?:\\s+${tph('t2')})?$`, 'u'),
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
  if (m) {
    if (m.groups.bt && m.groups.bt2) return { kind: 'unknown', core };
    return { kind: 'back', targetAlias: m.groups.bt ?? m.groups.bt2 ?? null };
  }
  m = MODE.exec(core);
  if (m) return { kind: 'mode', mode: m.groups.m };
  if (FAMILIES.delete.test(core)) return { kind: 'delete' };
  m = g.open.exec(core);
  const said = n => m?.groups[`${n}a`] || m?.groups[`${n}p`];
  // The thing to open must be said: a name opens it, a pronoun ("open it")
  // asks what. A verb with no object ("show up on my desk", "move over to
  // my desk") is some other phrasal verb and runs nothing.
  if (m && !said('t1') && !said('t2')) return { kind: 'unknown', core };
  if (m && !(said('t1') && said('t2'))) {
    const { deictic, noun, pk, pre = '' } = m.groups;
    let place = { ref: 'omitted' };
    if (deictic) place = { ref: 'deictic' };
    else if (pk) place = { ref: 'named', variants: withoutSide([pk]) }; // "on the window one", no "desk"
    else if (noun) {
      const spoken = pre.trim();
      const bare = stripModifiers(spoken);
      place = bare ? { ref: 'named', variants: withoutSide([spoken, bare]) } : { ref: 'generic' };
    }
    const targetAlias = m.groups.t1a ?? m.groups.t2a ?? null;
    return { kind: 'open', targetAlias, place, ...(targetAlias ? {} : { confirmTarget: true }) };
  }
  return { kind: 'unknown', core };
}

export function interpretUtteranceEn(text, ctx, policy) {
  return resolveParsed(parse(text, ctx), ctx, policy, undefined, LEX);
}

const ANSWER_LEAD = new RegExp(`^(?:(?:it is|that is|i mean|the one|${PREP})\\s+)+`);
const ANSWER_TRAIL = /(?:\s+(?:one|please|thanks|thank you))+$/;

function answerFragment(core, asked, ctx, policy) {
  const { slot, resume = {} } = asked;
  const phrase = core.replace(ANSWER_LEAD, '').replace(ANSWER_TRAIL, '').trim();
  const bare = stripModifiers(phrase);
  if (slot === 'target') {
    const said = bare.replace(/\s+(?:window|panel|screen|app|menu)$/, '');
    const hits = (resume.candidates ?? []).filter(t => targetAliases(t).some(a => a === bare || a === said));
    if (hits.length !== 1) return unsupported(hits.length ? 'unresolved-answer' : 'unrelated-answer');
    return resolveTargetAnswer(ctx, asked, hits[0].id, policy, LEX);
  }
  const candidates = resume.candidates ?? [];
  // "desk", "my desk": a desk, but not which one. The desk noun must be
  // said; modifier or pointing words alone ("that", "there") are not a desk.
  const hasNoun = /(?:^|\s)desk$/.test(bare);
  const key = stripModifiers(bare.replace(/(?:^|\s+)desk$/, ''));
  const generic = hasNoun && !key;
  const variants = withoutSide([bare, key]);
  // An offered option may be answered by its shown name ("window desk"), and
  // a sole offered option by the bare noun. Both are re-validated below.
  let hits = candidates.filter(p => placeKeys(p).some(k => variants.includes(k))
    || [p.label, ...(p.aliases ?? [])].map(wordsOf).some(l => l === phrase || l === bare));
  if (!hits.length && generic && candidates.length === 1) hits = candidates;
  if (hits.length === 1) return resolvePlaceAnswer(ctx, asked, hits[0].id, policy, LEX);
  if (hits.length > 1) return unsupported('unresolved-answer');
  return unsupported(generic ? 'unresolved-answer' : 'unrelated-answer');
}

export function interpretAnswerEn(text, asked, ctx, policy) {
  return resolveAnswer(parse(text, ctx), asked, ctx, policy, LEX, answerFragment);
}
