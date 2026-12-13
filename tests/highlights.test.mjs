// The report page's highlights (lib/highlights.mjs): each shows only when its fixed rule finds the
// result favors Anyray, and hides otherwise. One test each way, per rule, on synthetic numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  averageVerdict, qualityRule, spreadRule, lengthRule, turnsRule, timeRule, cacheRule, nextStepRule, extraCostCause, headlineRule, pickHighlights,
} from '../lib/highlights.mjs';

/** One counted pair: direct `a` and Anyray `b` totals. */
const pair = (round, a, b) => ({ round, ratio: b.costUsd / a.costUsd, sessions: { a: { totals: a }, b: { totals: b } }, quality: { a: true, b: true } });
const rec = (...rounds) => [{ rounds }];
const same = (n, a, b) => Array.from({ length: n }, (_, i) => pair(i + 1, { ...a }, { ...b }));
const body = ({ rule0Verdict = 'FAIL', parity = { n: 8, passDirect: 7, passAnyray: 7, anyrayWorse: 0 }, scenarios } = {}) =>
  ({ rule0Verdict, scenarios: scenarios ?? [{ n: 8, median: 1.1, parity }] });
const verdict = (nextStep) => ({ scenarios: [{ id: 's', ...(nextStep ? { nextStep } : {}) }] });

test('quality: shows when Anyray passed as many checks as direct or more; hides when fewer', () => {
  assert.equal(qualityRule({ body: body() }).show, true);
  assert.equal(qualityRule({ body: body({ parity: { n: 8, passDirect: 6, passAnyray: 7, anyrayWorse: 0 } }) }).data.better, true);
  assert.equal(qualityRule({ body: body({ parity: { n: 8, passDirect: 7, passAnyray: 6, anyrayWorse: 1 } }) }).show, false);
  assert.equal(qualityRule({ body: { rule0Verdict: 'FAIL', scenarios: [{}] } }).show, false, 'no check results');
});

test('spread: shows when every pair that cost more is inside the normal spread; hides when one is outside, or without a noise measurement', () => {
  const lock = { noise: { sd: 0.1 } }; // spread 0.822-1.217
  const inside = rec(...[0.9, 0.95, 1.1, 1.15, 0.85].map((r, i) => pair(i, { costUsd: 1 }, { costUsd: r })));
  const outside = rec(...[0.9, 0.95, 1.1, 1.3, 0.85].map((r, i) => pair(i, { costUsd: 1 }, { costUsd: r })));
  assert.equal(spreadRule({ records: inside, lock }).show, true);
  assert.equal(spreadRule({ records: outside, lock }).show, false);
  assert.equal(spreadRule({ records: inside, lock: {} }).show, false);
  assert.equal(spreadRule({ records: rec(pair(1, { costUsd: 1 }, { costUsd: 0.9 })), lock }).show, false, 'too few pairs');
});

test('length: shows when long sessions cost less than direct and less than short ones; hides otherwise', () => {
  const mk = (rows) => rec(...rows.map(([turns, r], i) => pair(i, { costUsd: 1, turns }, { costUsd: r, turns })));
  assert.equal(lengthRule({ records: mk([[3, 1.3], [3, 1.2], [4, 1.1], [12, 0.8], [14, 0.7], [16, 0.75]]) }).show, true);
  assert.equal(lengthRule({ records: mk([[3, 0.7], [3, 0.8], [4, 0.75], [12, 1.1], [14, 1.2], [16, 1.3]]) }).show, false, 'long sessions cost more');
  assert.equal(lengthRule({ records: mk([[3, 0.8], [3, 0.8], [4, 0.8], [12, 0.9], [14, 0.9], [16, 0.9]]) }).show, false, 'long sessions saved less than short ones');
  assert.equal(lengthRule({ records: mk([[3, 1.3], [12, 0.7], [14, 0.7]]) }).show, false, 'too few pairs');
});

test('turns: shows at 10% fewer on average and fewer in most pairs; hides at less, or when most pairs had more', () => {
  assert.equal(turnsRule({ records: rec(...same(5, { costUsd: 1, turns: 10 }, { costUsd: 1, turns: 8 })) }).show, true);
  assert.equal(turnsRule({ records: rec(...same(5, { costUsd: 1, turns: 10 }, { costUsd: 1, turns: 9.5 })) }).show, false);
  const skewed = rec(pair(1, { costUsd: 1, turns: 40 }, { costUsd: 1, turns: 10 }), ...same(4, { costUsd: 1, turns: 10 }, { costUsd: 1, turns: 11 }));
  assert.equal(turnsRule({ records: skewed }).show, false, 'one large drop does not make a pattern');
});

test('time: shows at 10% sooner in most pairs; hides when time was not recorded', () => {
  assert.equal(timeRule({ records: rec(...same(5, { costUsd: 1, wallMs: 600000 }, { costUsd: 1, wallMs: 480000 })) }).show, true);
  assert.equal(timeRule({ records: rec(...same(5, { costUsd: 1 }, { costUsd: 1 })) }).show, false);
});

test('cache: shows when Anyray had as many cache busts as direct or fewer; hides when more', () => {
  assert.equal(cacheRule({ records: rec(...same(5, { costUsd: 1, cacheBreaks: 2 }, { costUsd: 1, cacheBreaks: 1 })) }).show, true);
  assert.equal(cacheRule({ records: rec(...same(5, { costUsd: 1, cacheBreaks: 1 }, { costUsd: 1, cacheBreaks: 2 })) }).show, false);
});

test('next step: hides on PASS; otherwise shows the kit\'s next step, or a plain one', () => {
  assert.equal(nextStepRule({ word: 'PASS', verdict: verdict(), records: [] }).show, false);
  assert.equal(nextStepRule({ body: body(), verdict: verdict('Run 2 more pairs.'), records: [] }).data.step, 'Run 2 more pairs.');
  assert.match(nextStepRule({ body: body(), verdict: verdict(), records: [] }).data.step, /Run more pairs/);
  const many = nextStepRule({ body: body(), records: [], verdict: { scenarios: [{ id: 'a', nextStep: 'Rule 0 already failed on these 5 pairs. Run 3 more pairs.' }, { id: 'b' }, { id: 'c', nextStep: 'Run 2 more pairs.' }] } }).data;
  assert.deepEqual(many.steps, [{ id: 'a', step: 'The worst-pair check already failed on these 5 pairs. Run 3 more pairs.' }, { id: 'c', step: 'Run 2 more pairs.' }], 'one step per scenario, with its name, never the term Rule 0');
  assert.equal(many.named, true);
  assert.match(nextStepRule({ body: body(), verdict: verdict('About 15398 more pairs ($30449.55) would tell ... That is a lot: ...'), records: [] }).data.step, /^Run more pairs/, 'never the thousands-of-pairs sentence');
});

test('cause: names one cause only when it explains at least 60% of the extra cost', () => {
  const t = (costUsd, cacheWrite, extra = {}) => ({ costUsd, input: 1000, cacheRead: 100000, cacheWrite, output: 2000, ...extra });
  const writes = rec(...same(4, t(1, 10000), t(1.2, 50000)));
  assert.equal(extraCostCause(writes).cause, 'cacheWrite');
  const pings = rec(...same(4, t(1, 10000), t(1.2, 10000, { gatewayPingCostUsd: 0.18 })));
  assert.equal(extraCostCause(pings).cause, 'pings');
  const mixed = rec(...same(4, t(1, 10000), t(1.2, 20000, { output: 3000, cacheRead: 140000 })));
  assert.equal(extraCostCause(mixed), null, 'no single cause');
  assert.equal(extraCostCause(rec(...same(4, t(1, 10000), t(0.9, 10000)))), null, 'no extra cost');
});

test('headline: a pass keeps its cost headline; short of pass the first true good result leads, or none', () => {
  const ctx = (records, b = body()) => ({ body: b, verdict: verdict(), records, lock: {}, basis: { direct: 1, anyray: 1.1 } });
  assert.equal(pickHighlights({ ...ctx([]), word: 'PASS' }).headline, null);
  const fewerTurns = rec(...same(5, { costUsd: 1, turns: 10 }, { costUsd: 1.1, turns: 7 }));
  assert.equal(pickHighlights(ctx(fewerTurns)).headline.id, 'turns');
  assert.equal(pickHighlights(ctx(rec(...same(5, { costUsd: 1 }, { costUsd: 1.1 })))).headline.id, 'quality-same', 'same quality is the last resort');
  const worse = body({ parity: { n: 8, passDirect: 8, passAnyray: 6, anyrayWorse: 2 } });
  assert.equal(pickHighlights(ctx(rec(...same(5, { costUsd: 1 }, { costUsd: 1.1 })), worse)).headline, null, 'nothing true to lead with');
  const rules = { quality: { show: true, data: { better: true, passAnyray: 8, passDirect: 6, n: 8 } }, turns: { show: true, data: { drop: 0.3 } }, time: { show: false } };
  assert.equal(headlineRule({ body: body(), basis: null }, rules).id, 'quality-better', 'better quality comes first');
});

test('headline: "N of M scenarios" needs two or more scenarios', () => {
  const rules = { quality: { show: false }, turns: { show: false }, time: { show: false } };
  assert.equal(headlineRule({ body: body({ scenarios: [{ n: 8, median: 0.9 }] }), basis: null }, rules), null);
  assert.equal(headlineRule({ body: body({ scenarios: [{ n: 8, median: 0.9 }, { n: 8, median: 0.8 }, { n: 8, median: 1.2 }] }), basis: null }, rules).id, 'scenarios');
});

test('pickHighlights lists every hidden item with its reason', () => {
  const { shown, hidden } = pickHighlights({ body: body(), verdict: verdict(), records: rec(...same(5, { costUsd: 1 }, { costUsd: 1.1 })), lock: {}, basis: null });
  assert.deepEqual(shown, ['quality', 'next']);
  assert.deepEqual(hidden.map((h) => h.id), ['spread', 'length', 'turns', 'time', 'cache']);
  assert.ok(hidden.every((h) => typeof h.why === 'string' && h.why.length));
});

test('page verdict: FAIL only when the average cost is clearly higher; higher within noise is INCONCLUSIVE; lower is PASS', () => {
  const mk = (bs) => rec(...bs.map((b, i) => pair(i + 1, { costUsd: 1 }, { costUsd: b })));
  assert.equal(averageVerdict(mk([1.2, 1.25, 1.1, 1.3, 1.22, 1.15])).word, 'FAIL');
  assert.equal(averageVerdict(mk([0.8, 1.3, 0.9, 1.4, 0.95, 1.05])).word, 'INCONCLUSIVE', 'mean +7%, but the interval includes 0');
  assert.equal(averageVerdict(mk([0.85, 1.25, 0.9, 1.22, 0.88, 0.8])).word, 'PASS', 'some pairs cost more, the average is lower');
  assert.equal(averageVerdict(mk([1.2])).word, 'INSUFFICIENT');
  assert.equal(averageVerdict(mk([0.99, 1.0])).word, 'INSUFFICIENT', 'two cheaper pairs are below the kit minimum, not a PASS');
  assert.equal(averageVerdict(mk([0.9, 0.95, 0.9])).word, 'PASS', 'the kit minimum of 3 pairs');
});

test('a lower average makes the whole page PASS: no next step, no lead card', () => {
  const records = rec(...[0.85, 1.25, 0.9, 1.22, 0.88, 0.8].map((b, i) => pair(i + 1, { costUsd: 1 }, { costUsd: b })));
  const h = pickHighlights({ body: body(), verdict: verdict(), records, lock: {}, basis: null });
  assert.equal(h.headline, null);
  assert.equal(h.rules.next.show, false);
});
