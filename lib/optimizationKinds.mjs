// Per-request strategy selection, so a benchmark says which optimizations it measures
// instead of inheriting whatever the gateway's tenant has on by default.
//
// Gateway contract: `x-anyray-optimization-kinds: k1,k2` runs exactly those kinds
// (default-off ones too) unless an admin rule disables them. Each inference response
// then carries `x-anyray-optimization-result`: JSON with status, applied kinds, skipped
// kinds with a fixed reason, and preserved session kinds. No header = unconfirmed.

import { tokensRemoved } from './strategies.mjs';

export const KINDS_HEADER = 'x-anyray-optimization-kinds';
export const RESULT_HEADER = 'x-anyray-optimization-result';
// Kinds the gateway evaluates on a copy of the request and reports as would-apply, never
// applies: a --kinds-b pair sends the kinds it differs by to both arms (ANY-1307).
export const SHADOW_HEADER = 'x-anyray-optimization-shadow-kinds';

const KIND = /^[a-z][a-z0-9_]{0,63}$/;

/** `--kinds a,b` → ['a','b']: trimmed, deduped, catalogue-shaped ids only. */
export function parseKinds(spec) {
  const kinds = [...new Set(String(spec ?? '').split(',').map((k) => k.trim()).filter(Boolean))];
  if (!kinds.length) throw new Error('--kinds expects a comma-separated list of optimization kinds, e.g. observation_mask,code_graph');
  const bad = kinds.filter((k) => !KIND.test(k));
  if (bad.length) throw new Error(`--kinds: not an optimization kind: ${bad.map((k) => JSON.stringify(k)).join(', ')}`);
  return kinds;
}

/** ANTHROPIC_CUSTOM_HEADERS (newline-separated) with the kinds header set, everything else kept. */
export function withKindsHeader(headers, kinds) {
  const lines = String(headers ?? '').split('\n').filter(Boolean);
  if (!kinds?.length) return lines.join('\n');
  const rest = lines.filter((h) => !h.toLowerCase().startsWith(`${KINDS_HEADER}:`));
  return [...rest, `${KINDS_HEADER}: ${kinds.join(',')}`].join('\n');
}

const ids = (v) => (Array.isArray(v) ? v.filter((k) => typeof k === 'string' && KIND.test(k)) : null);

/** One response's feedback header → { status, applied, skipped, preserved } or unconfirmed. */
export function parseOptimizationResult(raw) {
  if (raw === undefined || raw === null || raw === '') return { status: 'unconfirmed', why: 'missing' };
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    return { status: 'unconfirmed', why: 'invalid' };
  }
  const applied = ids(j?.applied);
  if (!j || typeof j !== 'object' || typeof j.status !== 'string' || !applied || !Array.isArray(j.skipped)) {
    return { status: 'unconfirmed', why: 'invalid' };
  }
  return {
    status: KIND.test(j.status) ? j.status : 'unknown',
    applied,
    skipped: j.skipped
      .filter((s) => typeof s?.kind === 'string' && KIND.test(s.kind) && typeof s.reason === 'string' && KIND.test(s.reason))
      // `guard`: which gate a `safety_gate` skip was (a holdout, a cooloff, a cached prefix…).
      .map(({ kind, reason, guard }) => (typeof guard === 'string' && KIND.test(guard) ? { kind, reason, guard } : { kind, reason })),
    preserved: ids(j.preserved) ?? [],
    ...(j.shadow && typeof j.shadow === 'object'
      ? { shadow: { requested: ids(j.shadow.requested) ?? [], wouldApply: ids(j.shadow.wouldApply) ?? [], unsupported: ids(j.shadow.unsupported) ?? [] } }
      : {}),
  };
}

const bump = (o, k) => {
  o[k] = (o[k] ?? 0) + 1;
};

/**
 * Per requested kind across a session's responses: applied, skipped by reason, unconfirmed.
 * With shadow kinds, also per shadow kind: how many responses said it would apply, would
 * not, could not run it (unsupported), or carried no shadow answer at all (unanswered).
 */
export function tallyKinds(results, kinds, shadowKinds = []) {
  const byKind = Object.fromEntries(kinds.map((k) => [k, { applied: 0, skipped: {}, unconfirmed: 0 }]));
  const t = { requests: results.length, unconfirmed: 0, byKind, otherApplied: {}, preserved: {} };
  if (shadowKinds.length) t.shadow = Object.fromEntries(shadowKinds.map((k) => [k, { wouldApply: 0, wouldNot: 0, unsupported: 0, unanswered: 0 }]));
  for (const r of results) {
    for (const k of shadowKinds) {
      const s = r.shadow;
      const c = t.shadow[k];
      if (!s || !s.requested.includes(k)) c.unanswered++;
      else if (s.unsupported.includes(k)) c.unsupported++;
      else if (s.wouldApply.includes(k)) c.wouldApply++;
      else c.wouldNot++;
    }
  }
  for (const r of results) {
    if (
      r?.status === 'unconfirmed' ||
      !Array.isArray(r?.applied) ||
      !Array.isArray(r?.skipped) ||
      !Array.isArray(r?.preserved)
    ) {
      t.unconfirmed++;
      for (const k of kinds) byKind[k].unconfirmed++;
      continue;
    }
    for (const k of kinds) {
      const skip = r.skipped.find((s) => s.kind === k);
      if (r.applied.includes(k)) byKind[k].applied++;
      else if (skip) {
        bump(byKind[k].skipped, skip.reason);
        if (skip.guard) bump((byKind[k].guards ??= {}), skip.guard); // only where the gateway named one
      } else byKind[k].unconfirmed++;
    }
    for (const k of r.applied) if (!kinds.includes(k)) bump(t.otherApplied, k);
    for (const k of r.preserved) bump(t.preserved, k);
  }
  return t;
}

/** Human summary: one line per requested kind. */
export function formatKindTally(t) {
  const lines = [`optimization feedback: ${t.requests} request(s), ${t.unconfirmed} without feedback`];
  for (const [k, c] of Object.entries(t.byKind)) {
    const n = Object.values(c.skipped).reduce((a, b) => a + b, 0);
    const guards = Object.entries(c.guards ?? {}).map(([g, x]) => `${g} ${x}`).join(', ');
    const named = (r, x) => `${r} ${x}${r === 'safety_gate' && guards ? `: ${guards}` : ''}`;
    const why = n ? ` (${Object.entries(c.skipped).map(([r, x]) => named(r, x)).join(', ')})` : '';
    lines.push(`    ${k}: applied ${c.applied} · skipped ${n}${why} · unconfirmed ${c.unconfirmed}`);
  }
  const other = Object.entries(t.otherApplied);
  if (other.length) lines.push(`    also applied: ${other.map(([k, x]) => `${k} ${x}`).join(', ')}`);
  const kept = Object.entries(t.preserved);
  if (kept.length) lines.push(`    preserved: ${kept.map(([k, x]) => `${k} ${x}`).join(', ')}`);
  return lines.join('\n');
}

// The gateway's control arms: a session drawn into one runs WITHOUT that kind, on purpose.
const HOLDOUT_GUARDS = new Set(['session_gate_holdout', 'holdout_kind', 'holdout_whole']);

/**
 * The requested kinds a holdout withheld from this session (from a `tallyKinds` tally).
 * The gateway draws the control per session, so the two arms of a paired round can have
 * different kinds held out; such a round compares two different strategy sets.
 */
export function heldOutKinds(tally) {
  return Object.entries(tally?.byKind ?? {})
    .filter(([, c]) => Object.keys(c.guards ?? {}).some((g) => HOLDOUT_GUARDS.has(g)))
    .map(([k]) => k)
    .sort();
}

// How many of a session's first responses are watched for a holdout: the draw is made on
// the first request, and past these a restart is no longer cheap.
export const EARLY_RESPONSES = 3;

/** All kinds named by inference feedback, including skipped and preserved ones. */
export const kindsObserved = (results) => [...new Set(results.flatMap((r) => [
  ...(r.applied ?? []), ...(r.skipped ?? []).map((s) => s.kind), ...(r.preserved ?? []),
]).filter((k) => typeof k === 'string' && KIND.test(k)))].sort();

/** The requested kinds a holdout withheld on one of a session's first responses.
 * With no selection, watch every kind in the tenant's defaults.
 */
export const earlyHoldout = (results, kinds) =>
  results.length > EARLY_RESPONSES ? [] : heldOutKinds(tallyKinds(results, kinds ?? kindsObserved(results)));

// Kinds that only measure a request and never change it. They run beside whatever
// strategy a benchmark selects, so their decisions are not another strategy acting.
const MEASURES_ONLY = new Set(['content_census', 'cache_lint', 'first_appearance_shadow', 'mint_economics']);

/** A decision that changed the request: it saved tokens or carries a before/after seam. */
const edited = (d) => tokensRemoved(d) > 0 || 'before' in d || 'after' in d;

/**
 * The isolation check behind `--strategy <kind>`: the other kinds whose decisions on a
 * session's traces mean something besides the named strategy acted. Not counted: the
 * strategy itself, its own reports (`<kind>_…`, e.g. a hold or a pricing note), and the
 * kinds that only measure. Any of those is counted after all if its decision edited
 * the request.
 */
export function otherKindsThatActed(decisions, strategy) {
  const others = new Set();
  for (const d of Array.isArray(decisions) ? decisions : []) {
    if (!d || typeof d !== 'object' || typeof d.kind !== 'string') continue;
    if (d.kind === strategy) continue;
    const exempt = d.kind.startsWith(`${strategy}_`) || MEASURES_ONLY.has(d.kind);
    if (!exempt || edited(d)) others.add(d.kind);
  }
  return [...others];
}
