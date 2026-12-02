// Language-neutral resolution for R4 voice/text commands. A language module
// (interpret.js for Korean, interpretEn.js for English) parses an utterance
// into one of a few `parsed` shapes; this file turns that into exactly one
// result against the read-only context snapshot. The language supplies a
// lexicon:
//   lex.prompts          question copy (place, where, target, backTarget)
//   lex.targetAliases(t) normalized names a target can be called by
//   lex.placeKeys(p)     normalized names a desk can be called by
// Nothing here reads text, so both languages share one set of safety rules.

export const intent = value => ({ type: 'intent', intent: value });
export const unsupported = reason => ({ type: 'unsupported', reason });
export const cancel = reason => ({ type: 'cancel', reason });
export const failure = (reason, place) => (place === undefined ? { type: 'failure', reason } : { type: 'failure', reason, place });

export function targetsForAlias(ctx, alias, lex) {
  return (ctx.targets ?? []).filter(t => lex.targetAliases(t).includes(alias));
}

function readyOr(place) {
  return place.status === 'ready' ? { place } : failure(`place-${place.status ?? 'invalid'}`, place.id);
}

function askPlace(candidates, prompt, ref, pending) {
  if (!candidates.some(p => p.status === 'ready')) {
    const statuses = new Set(candidates.map(p => p.status ?? 'invalid'));
    return failure(statuses.size === 1 ? `place-${[...statuses][0]}` : 'place-unavailable');
  }
  return {
    type: 'question', slot: 'place', prompt,
    options: candidates.map(p => ({ id: p.id, label: p.label, status: p.status })),
    pending: { ...pending }, resume: { place: ref, candidates },
  };
}

function askTarget(candidates, prompt, pending, place) {
  return {
    type: 'question', slot: 'target', prompt,
    options: candidates.map(t => ({ id: t.id, label: t.label })),
    pending: { ...pending }, resume: { place, candidates },
  };
}

function resolvePlace(ctx, ref, policy, pending, lex) {
  const all = (ctx.places ?? []).filter(p => !p.kind || p.kind === 'desk');
  if (ref.ref === 'id') {
    const place = all.find(p => p.id === ref.id);
    return place ? readyOr(place) : failure('candidate-gone');
  }
  if (ref.ref === 'named') {
    const hits = all.filter(p => lex.placeKeys(p).some(k => ref.variants.includes(k)));
    if (!hits.length) return failure('place-missing');
    return hits.length === 1 ? readyOr(hits[0]) : askPlace(hits, lex.prompts.place, ref, pending);
  }
  if (!all.length) return failure('place-missing');
  const unspecified = ref.ref === 'deictic' || ref.ref === 'omitted';
  if (unspecified && policy.unspecifiedPlace !== 'sole') return askPlace(all, lex.prompts.where, ref, pending);
  if (all.length === 1) return readyOr(all[0]);
  return askPlace(all, unspecified ? lex.prompts.where : lex.prompts.place, ref, pending);
}

export function resolveOpen(ctx, parsed, policy, defaults, lex) {
  if (!ctx.actions?.open) return unsupported('unavailable');
  const targets = ctx.targets ?? [];
  let target;
  if (parsed.targetAlias) {
    const named = targetsForAlias(ctx, parsed.targetAlias, lex);
    if (!named.length) return unsupported('not-found');
    const hits = named.filter(t => t.openable !== false); // naming a target does not make it openable
    if (!hits.length) return unsupported('unavailable');
    if (hits.length > 1) return askTarget(hits, lex.prompts.target, { action: 'open' }, parsed.place);
    [target] = hits;
  } else if (defaults?.target) {
    target = targets.find(t => t.id === defaults.target);
    if (!target) return failure('candidate-gone');
    if (target.openable === false) return unsupported('unavailable'); // live state at answer time
  } else {
    const openable = targets.filter(t => t.openable !== false);
    if (!openable.length) return unsupported('unavailable');
    // confirmTarget: the target was only a pronoun ("open it"), so ask even
    // when one target could open.
    if (openable.length > 1 || parsed.confirmTarget) return askTarget(openable, lex.prompts.target, { action: 'open' }, parsed.place);
    [target] = openable;
  }
  if (target.busy) return unsupported('busy');
  const placed = resolvePlace(ctx, parsed.place ?? { ref: 'omitted' }, policy, { action: 'open', target: target.id }, lex);
  return placed.type ? placed : intent({ action: 'open', target: target.id, place: placed.place.id });
}

export function resolveBack(ctx, parsed, defaults, lex) {
  if (!ctx.actions?.back) return unsupported('unavailable');
  const navigable = (ctx.targets ?? []).filter(t => t.navigable !== false && typeof t.depth === 'number');
  let target;
  if (parsed.targetAlias) {
    const hits = targetsForAlias(ctx, parsed.targetAlias, lex).filter(t => navigable.includes(t));
    if (!hits.length) return unsupported('not-found');
    if (hits.length > 1) return askTarget(hits, lex.prompts.backTarget, { action: 'back' });
    [target] = hits;
  } else if (defaults?.target) {
    target = navigable.find(t => t.id === defaults.target);
    if (!target) return failure('candidate-gone');
  } else {
    if (!navigable.length) return unsupported('unavailable');
    const pool = navigable.length === 1 ? navigable : navigable.filter(t => t.visible !== false);
    if (!pool.length) return unsupported('hidden');
    if (pool.length > 1) return askTarget(pool, lex.prompts.backTarget, { action: 'back' });
    [target] = pool;
  }
  if (target.visible === false) return unsupported('hidden');
  if (target.busy) return unsupported('busy');
  if (!(target.depth > 0)) return unsupported('at-root');
  return intent({ action: 'back', target: target.id });
}

export function resolveParsed(parsed, ctx, policy, defaults, lex) {
  switch (parsed.kind) {
    case 'empty': return unsupported('empty');
    case 'quoted': return unsupported('quoted');
    case 'cancel': return cancel('cancel');
    case 'correction': return cancel('correction');
    case 'negated': return cancel('negated');
    case 'relation': return unsupported('relation');
    case 'compound': return unsupported('compound');
    case 'delete': return unsupported(ctx.actions?.delete ? 'unknown' : 'disabled');
    case 'mode': return ctx.actions?.mode ? intent({ action: 'mode', mode: parsed.mode }) : unsupported('unavailable');
    case 'back': return resolveBack(ctx, parsed, defaults, lex);
    case 'open': return resolveOpen(ctx, parsed, policy, defaults, lex);
    default: return unsupported('unknown');
  }
}

// An utterance said while `asked` is pending. A full command for the same
// action may re-specify slots; a different command runs nothing; anything
// the grammar did not recognize goes to the language's fragment reader.
export function resolveAnswer(parsed, asked, ctx, policy, lex, answerFragment) {
  const pending = asked?.pending ?? {};
  switch (parsed.kind) {
    case 'unknown': return answerFragment(parsed.core, asked ?? {}, ctx, policy);
    case 'open':
    case 'back':
      return parsed.kind === pending.action ? resolveParsed(parsed, ctx, policy, { target: pending.target }, lex) : unsupported('unrelated-answer');
    case 'mode':
    case 'delete':
      return unsupported('unrelated-answer');
    default: return resolveParsed(parsed, ctx, policy, undefined, lex);
  }
}

// After a fragment named exactly one offered candidate: re-validate it
// against the live snapshot and run the pending action.
export function resolveTargetAnswer(ctx, asked, targetId, policy, lex) {
  const { pending = {}, resume = {} } = asked;
  const defaults = { target: targetId };
  return pending.action === 'back'
    ? resolveBack(ctx, {}, defaults, lex)
    : resolveOpen(ctx, { place: resume.place }, policy, defaults, lex);
}

export function resolvePlaceAnswer(ctx, asked, placeId, policy, lex) {
  return resolveOpen(ctx, { place: { ref: 'id', id: placeId } }, policy, { target: asked.pending?.target }, lex);
}
