// The gateway renamed the savings fields on its trace reads (ANY-3399): `estimatedTokensSaved`
// became `tokensRemoved`, a decision's `estimatedSavingsUsd` became `savingsUsd`. The kit reads
// either, so an older gateway and a result file recorded before the rename still count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { traceRecord } from '../lib/traces.mjs';
import { coldTurnReport } from '../lib/coldTurns.mjs';
import { foldKindEvidence, readSessionKindEvidence } from '../lib/kindEvidence.mjs';
import { otherKindsThatActed } from '../lib/optimizationKinds.mjs';
import { strategyOutcomes } from '../lib/strategies.mjs';

const NAMES = [
  ['new', (kind, tokens, usd) => ({ kind, tokensRemoved: tokens, savingsUsd: usd })],
  ['old', (kind, tokens, usd) => ({ kind, estimatedTokensSaved: tokens, estimatedSavingsUsd: usd })],
];

for (const [label, saved] of NAMES) {
  test(`strategyOutcomes counts tokens and dollars under the ${label} names`, () => {
    const [o] = strategyOutcomes([{ decisions: [saved('relevance_filter', 400, 0.25)] }]);
    assert.deepEqual([o.saved, o.tokens, o.usd], [1, 400, 0.25]);
  });

  test(`traceRecord keeps the request's token count from the ${label} name`, () => {
    const { kind, ...metadata } = saved('relevance_filter', 120);
    assert.equal(traceRecord({ id: 't1' }, { metadata }).tokensRemoved, 120);
  });

  test(`coldTurnReport counts what each strategy removed under the ${label} name`, () => {
    const at = (timestamp, decisions = []) => ({ timestamp, subagent: false, cacheReadTokens: 0, cacheWriteTokens: 0, decisions });
    const traces = { traces: [at('2026-01-01T00:00:00Z'), at('2026-01-01T01:04:00Z', [saved('observation_mask', 8000)])] };
    const { rounds: [r] } = coldTurnReport({
      scenario: { name: 's', followupDelaySec: [3720] },
      request: {},
      rounds: [{ round: 1, quality: {}, sessions: { a: { totals: {} }, b: { totals: {} } }, tracesA: traces, traces }],
    });
    assert.deepEqual(r.arms.b.coldTurns[0].removed, { observation_mask: 8000 });
  });

  test(`foldKindEvidence counts tokens under the ${label} name`, () => {
    const rows = [{ id: 't1', metadata: { optimizationKinds: ['repeat_factor'] } }];
    assert.equal(foldKindEvidence(rows, { t1: [saved('repeat_factor', 900)] }, 'repeat_factor').tokensSaved, 900);
  });

  test(`readSessionKindEvidence carries the tokens of a trace detail under the ${label} name`, async () => {
    const answer = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    const fetchImpl = async (url) => answer(new URL(url).pathname === '/admin/v1/traces'
      ? { data: [{ id: 't1', metadata: { optimizationKinds: ['repeat_factor'] } }] }
      : { observations: [{ name: 'optimizer', output: { decisions: [saved('repeat_factor', 700)] } }] });
    const out = await readSessionKindEvidence('https://gw.example', 'synthetic-admin', 's', ['repeat_factor'], { fetchImpl, sleep: async () => {}, settleReads: 2 });
    assert.equal(out.kinds.repeat_factor.tokensSaved, 700);
  });

  test(`otherKindsThatActed sees a measuring kind that removed tokens under the ${label} name`, () => {
    assert.deepEqual(otherKindsThatActed([saved('content_census', 40)], 'thinking_trim'), ['content_census']);
  });
}

test('the report page reads savings through the name-tolerant helper it inlines', () => {
  const page = readFileSync(new URL('../report_agent.mjs', import.meta.url), 'utf8');
  assert.match(page, /int\(tokensRemoved\(t\)\)/);
  assert.match(page, /int\(tokensRemoved\(d\)\)/);
  assert.doesNotMatch(page, /estimatedTokensSaved/);
});
