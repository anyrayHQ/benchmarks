// Highlights on the report page: extra items that show only when a fixed rule finds that the
// result favors Anyray. The same rules run for every test, passed or failed, so no person picks
// the charts for a result. Each rule uses only the counted pairs, the same pairs as the verdict.
//
// The verdict, the cost cards, the scenario table and the pair table are not highlights: they
// always show (lib/reportHtml.mjs). That is what keeps a page of chosen highlights honest.
import { exclusionReasons } from './benchVerdict.mjs';
import { MIN_SOLVED_PAIRS } from './stats.mjs';

/** Below this many counted pairs, no highlight claims a pattern. */
export const MIN_PAIRS = 4;
/** The session-length chart needs more points than the others. */
export const MIN_LENGTH_PAIRS = 6;
/** Turns and time: Anyray must be at least this much lower on average... */
export const BETTER_BY = 0.10;
/** ...and lower in more than this share of the pairs. */
export const MOST_PAIRS = 0.5;
/** The cause line shows only when one cause explains at least this share of the extra cost. */
export const CAUSE_SHARE = 0.60;
/** The normal spread: +/- this many SDs of the log cost ratio measured by the noise rounds. */
export const SPREAD_Z = 1.96;
/** Token prices relative to fresh input, as Anthropic bills them. Used only to split extra cost by cause. */
export const WEIGHT = { input: 1, cacheRead: 0.1, cacheWrite: 1.25, output: 5 };

const CAUSES = {
  cacheWrite: 'the prompt cache being written again',
  history: 'longer requests (more history sent on each turn)',
  output: 'more model output',
  pings: 'keeping the prompt cache warm',
};

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const geoMean = (xs) => Math.exp(mean(xs.map(Math.log)));
const totals = (round, slot) => round?.sessions?.[slot]?.totals ?? {};
const has = (rounds, key) => rounds.length > 0 && rounds.every((r) => Number.isFinite(totals(r, 'a')[key]) && Number.isFinite(totals(r, 'b')[key]));
const hide = (why) => ({ show: false, why });

/** Two-sided 95% t critical values by degrees of freedom; 1.96 past 30. */
const T95 = [null, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];

/**
 * The page's verdict, from the average cost per session over all counted pairs (the same pairs
 * as the big number). FAIL only when Anyray's average is clearly higher: the 95% interval of the
 * paired cost difference lies above 0. Higher but inside that interval is INCONCLUSIVE; equal or
 * lower is PASS. Fewer counted pairs than the kit's own minimum (MIN_SOLVED_PAIRS) is INSUFFICIENT. This is the report page's rule only: the kit's Rule 0 (lib/stats.mjs), which
 * judges the costliest pairs, still drives the text report, publish-result and the console.
 */
export function averageVerdict(records) {
  const rounds = countedRounds(records).filter((r) => Number.isFinite(totals(r, 'a').costUsd) && Number.isFinite(totals(r, 'b').costUsd));
  if (rounds.length < MIN_SOLVED_PAIRS) return { word: 'INSUFFICIENT', n: rounds.length };
  const d = rounds.map((r) => totals(r, 'b').costUsd - totals(r, 'a').costUsd);
  const m = mean(d);
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / (d.length - 1));
  const half = (T95[d.length - 1] ?? 1.96) * (sd / Math.sqrt(d.length));
  const word = m <= 0 ? 'PASS' : m - half > 0 ? 'FAIL' : 'INCONCLUSIVE';
  return { word, n: rounds.length, meanDiffUsd: m, lowUsd: m - half, highUsd: m + half };
}

/** The pairs the verdict counts: no exclusion reason and a ratio. */
export const countedRounds = (records) => records.flatMap((r) => r?.rounds ?? [])
  .filter((r) => exclusionReasons(r).length === 0 && Number.isFinite(r?.ratio) && r.ratio > 0);

export function parityOf(body) {
  return (body?.scenarios ?? []).reduce((sum, s) => (s.parity
    ? { n: sum.n + s.parity.n, passDirect: sum.passDirect + s.parity.passDirect, passAnyray: sum.passAnyray + s.parity.passAnyray, anyrayWorse: sum.anyrayWorse + s.parity.anyrayWorse }
    : sum), { n: 0, passDirect: 0, passAnyray: 0, anyrayWorse: 0 });
}

/** 2. Anyray passed the same number of checks as direct, or more. */
export function qualityRule({ body }) {
  const p = parityOf(body);
  if (!p.n) return hide('no check results');
  if (p.passAnyray < p.passDirect) return hide('Anyray passed fewer checks than direct');
  return { show: true, data: { ...p, better: p.passAnyray > p.passDirect } };
}

/** 3. Every pair that cost more is inside the normal spread of the same task run twice. */
export function spreadRule({ records, lock }) {
  const sd = lock?.noise?.sd;
  if (!(Number.isFinite(sd) && sd > 0)) return hide('no noise measurement');
  const rounds = countedRounds(records);
  if (rounds.length < MIN_PAIRS) return hide(`fewer than ${MIN_PAIRS} counted pairs`);
  const lo = Math.exp(-SPREAD_Z * sd);
  const hi = Math.exp(SPREAD_Z * sd);
  if (rounds.some((r) => r.ratio > hi)) return hide('a pair that cost more is outside the normal spread');
  return { show: true, data: { lo, hi, ratios: rounds.map((r) => r.ratio), costlier: rounds.filter((r) => r.ratio > 1).length } };
}

/** 4. Long sessions cost less than direct, and less than short sessions. */
export function lengthRule({ records }) {
  const rounds = countedRounds(records).filter((r) => Number.isFinite(totals(r, 'a').turns));
  if (rounds.length < MIN_LENGTH_PAIRS) return hide(`fewer than ${MIN_LENGTH_PAIRS} counted pairs with turn counts`);
  const points = rounds.map((r) => ({ turns: totals(r, 'a').turns, ratio: r.ratio })).sort((x, y) => x.turns - y.turns);
  if (new Set(points.map((p) => p.turns)).size < 2) return hide('every session had the same length');
  const half = Math.floor(points.length / 2);
  const shortRatio = geoMean(points.slice(0, half).map((p) => p.ratio));
  const longRatio = geoMean(points.slice(points.length - half).map((p) => p.ratio));
  if (!(longRatio < 1)) return hide('long sessions did not cost less than direct');
  if (!(longRatio < shortRatio)) return hide('long sessions did not save more than short sessions');
  const short = points.slice(0, half);
  const long = points.slice(points.length - half);
  return { show: true, data: { points, shortRatio, longRatio, shortTurns: [short[0].turns, short[short.length - 1].turns], longTurns: [long[0].turns, long[long.length - 1].turns], longFrom: long[0].turns } };
}

/** 5. Anyray is lower on `key` by at least BETTER_BY on average, and lower in most pairs. */
function lowerRule(records, key, what) {
  const rounds = countedRounds(records);
  if (rounds.length < MIN_PAIRS) return hide(`fewer than ${MIN_PAIRS} counted pairs`);
  if (!has(rounds, key)) return hide(`${what} not recorded`);
  const direct = mean(rounds.map((r) => totals(r, 'a')[key]));
  const anyray = mean(rounds.map((r) => totals(r, 'b')[key]));
  if (!(direct > 0)) return hide(`no ${what} on the direct run`);
  const drop = 1 - anyray / direct;
  const wins = rounds.filter((r) => totals(r, 'b')[key] < totals(r, 'a')[key]).length;
  if (drop < BETTER_BY) return hide(`${what} not at least ${Math.round(BETTER_BY * 100)}% lower`);
  if (!(wins > rounds.length * MOST_PAIRS)) return hide(`${what} lower in only ${wins} of ${rounds.length} pairs`);
  return { show: true, data: { direct, anyray, drop, wins, n: rounds.length } };
}
export const turnsRule = ({ records }) => lowerRule(records, 'turns', 'turns');
export const timeRule = ({ records }) => lowerRule(records, 'wallMs', 'time');

/** 7. Anyray had the same number of cache busts per 100 sessions as direct, or fewer. */
export function cacheRule({ records }) {
  const rounds = countedRounds(records);
  if (rounds.length < MIN_PAIRS) return hide(`fewer than ${MIN_PAIRS} counted pairs`);
  if (!has(rounds, 'cacheBreaks')) return hide('cache busts not recorded');
  const per100 = (slot) => (100 * rounds.reduce((s, r) => s + totals(r, slot).cacheBreaks, 0)) / rounds.length;
  const direct = per100('a');
  const anyray = per100('b');
  if (anyray > direct) return hide('Anyray had more cache busts than direct');
  return { show: true, data: { direct, anyray, n: rounds.length } };
}

/** The one cause that explains at least CAUSE_SHARE of Anyray's extra cost, or null. */
export function extraCostCause(records) {
  const rounds = countedRounds(records);
  if (!rounds.length || !has(rounds, 'costUsd')) return null;
  const extra = mean(rounds.map((r) => totals(r, 'b').costUsd - totals(r, 'a').costUsd));
  if (!(extra > 0)) return null;
  const pings = Math.min(extra, mean(rounds.map((r) => totals(r, 'b').gatewayPingCostUsd ?? 0)));
  const parts = { pings };
  if (['input', 'cacheRead', 'cacheWrite', 'output'].every((k) => has(rounds, k))) {
    const delta = (k) => mean(rounds.map((r) => totals(r, 'b')[k] - totals(r, 'a')[k])) * WEIGHT[k];
    const units = { cacheWrite: Math.max(0, delta('cacheWrite')), history: Math.max(0, delta('input') + delta('cacheRead')), output: Math.max(0, delta('output')) };
    const sum = units.cacheWrite + units.history + units.output;
    const tokenUsd = extra - pings;
    if (sum > 0) for (const [k, u] of Object.entries(units)) parts[k] = (tokenUsd * u) / sum;
  }
  const [cause, usd] = Object.entries(parts).sort((x, y) => y[1] - x[1])[0];
  const share = usd / extra;
  return share >= CAUSE_SHARE ? { cause, label: CAUSES[cause], share } : null;
}

/** 8. What to do next, and the main cause of the extra cost when one cause explains most of it. */
export function nextStepRule({ verdict, records, word }) {
  if (word === 'PASS') return hide('the test passed');
  // The kit's own next step, unless it says the task is too noisy to resolve cheaply (thousands
  // of pairs): that sentence helps no reader of this page, so the plain step stands in for it.
  // The page never uses the term "Rule 0": it names the check as the scenario table does.
  // One step for each scenario that has one, with the scenario's name (`steps`); `step` is the first.
  const steps = verdict.scenarios.filter((s) => s.nextStep && !/That is a lot/.test(s.nextStep))
    .map((s) => ({ id: s.id, step: s.nextStep.replace(/^Rule 0 already failed/, 'The worst-pair check already failed') }));
  const step = steps[0]?.step ?? 'Run more pairs to see whether the pairs that cost more happen again.';
  return { show: true, data: { step, steps, named: verdict.scenarios.length > 1, cause: extraCostCause(records) } };
}

/** How many scenarios had a median below 1, of those with pairs. Needs two or more: "1 of 1" next to a FAIL reads as a contradiction. */
function cheaperScenarios(body) {
  const withPairs = body.scenarios.filter((s) => s.n > 0 && Number.isFinite(s.median));
  return { cheaper: withPairs.filter((s) => s.median < 1).length, of: withPairs.length };
}

/**
 * 1. The lead card of a test short of PASS: the first good result that is true, in this order.
 * It shows in a card under the cost headline, which is always the large number. Null when none is
 * true, and for PASS (the cost headline already favors Anyray).
 */
export function headlineRule({ body, word }, rules) {
  if (word === 'PASS') return null;
  const pct = (x) => `${Math.round(x * 100)}%`;
  const q = rules.quality;
  const s = cheaperScenarios(body);
  const candidates = [
    () => q.show && q.data.better && { id: 'quality-better', big: `${q.data.passAnyray} of ${q.data.n}`, label: `tasks solved through Anyray, ${q.data.passDirect} direct` },
    () => rules.turns.show && { id: 'turns', big: pct(rules.turns.data.drop), label: 'fewer turns per task' },
    () => s.of >= 2 && s.cheaper > s.of / 2 && { id: 'scenarios', big: `${s.cheaper} of ${s.of}`, label: 'scenarios cost less through Anyray' },
    () => rules.time.show && { id: 'time', big: pct(rules.time.data.drop), label: 'sooner to finish each task' },
    () => q.show && { id: 'quality-same', big: 'Same quality', label: `Anyray solved ${q.data.passAnyray} of ${q.data.n} tasks, as many as direct` },
  ];
  for (const c of candidates) {
    const hit = c();
    if (hit) return hit;
  }
  return null;
}

/** Every rule's answer, and the lists of shown and hidden items for `report --json`. */
export function pickHighlights(input) {
  // The page's own verdict (average cost) decides PASS here, not the kit's Rule 0.
  const ctx = { ...input, word: input.word ?? averageVerdict(input.records).word };
  const rules = {
    quality: qualityRule(ctx),
    spread: spreadRule(ctx),
    length: lengthRule(ctx),
    turns: turnsRule(ctx),
    time: timeRule(ctx),
    cache: cacheRule(ctx),
    next: nextStepRule(ctx),
  };
  const headline = headlineRule(ctx, rules);
  return {
    rules,
    headline,
    shown: Object.entries(rules).filter(([, r]) => r.show).map(([id]) => id),
    hidden: Object.entries(rules).filter(([, r]) => !r.show).map(([id, r]) => ({ id, why: r.why })),
  };
}
