// The local, shareable report page (`report --redact --html`). Built only from the validated body,
// the kit verdict and the run records' content-free fields (costs, turns, check outcomes, the
// exclusion reasons), so it can never reword a verdict or carry client content. Offline by
// construction: no script, no link, no URL, one inline stylesheet.
import { shadowKindsLine } from './clientTestBody.mjs';
import { exclusionReasons } from './benchVerdict.mjs';
import { humanRatio, humanInterval, humanVsPrediction, headlineSaving, headlineBasis } from './kitResults.mjs';
import { pickHighlights, averageVerdict } from './highlights.mjs';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);

const usd = (x) => (Number.isFinite(x) ? `$${x.toFixed(2)}` : 'n/a');
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : 'n/a');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The page is read by the customer, so it speaks of Anyray by name and of the customer as "you",
// never the kit's internal words (arm, holdout, shape, client/proposed).
const SOURCE = { client: 'You', proposed: 'Anyray' };
const REASON = {
  'holdout drawn': '', // a holdout is Anyray's own test design: the row says only "excluded"
  'failed round': 'a run failed',
  'gateway restart': 'the Anyray gateway restarted',
  'hook leak': 'the two runs were set up differently',
  'outside checkout': 'a run wrote outside the repo',
  'shared file': 'both runs wrote the same file',
  'not solved': 'check failed',
};

/** One pair as a table row: costs, ratio, turns, both arms' checks, and whether it counted. */
function pairRow(scenarioId, round) {
  const a = round?.sessions?.a?.totals;
  const b = round?.sessions?.b?.totals;
  const reasons = exclusionReasons(round);
  const ratio = Number.isFinite(round?.ratio) ? round.ratio : null;
  const outcome = reasons.length ? 'excluded' : ratio < 1 ? 'saved' : ratio > 1 ? 'cost-more' : 'same';
  const check = (solved) => (solved === true ? 'passed' : solved === false ? 'failed' : 'n/a');
  const qa = check(round?.quality?.a);
  const qb = check(round?.quality?.b);
  // One short phrase, so the row fits on one line.
  const checks = qa === qb ? (qa === 'n/a' ? 'not run' : `both ${qa}`) : `direct ${qa}, Anyray ${qb}`;
  const why = reasons.map((r) => REASON[r] ?? r).filter(Boolean);
  const status = reasons.length ? (why.length ? `excluded: ${why.join(', ')}` : 'excluded') : ratio < 1 ? 'cheaper' : ratio > 1 ? 'cost more' : 'same cost';
  const turns = Number.isFinite(a?.turns) ? String(a.turns) : 'n/a';
  return `<tr data-pair data-outcome="${outcome}"><td>${escapeHtml(scenarioId)}</td><td>${escapeHtml(round?.round ?? '')}</td>`
    + `<td>${usd(a?.costUsd)}</td><td>${usd(b?.costUsd)}</td><td>${ratio === null ? 'n/a' : humanRatio(ratio)}</td>`
    + `<td>${turns}</td><td>${checks}</td><td>${escapeHtml(status)}</td></tr>`;
}

const pctOf = (x) => `${Math.round(x * 100)}%`;
const fmtMs = (ms) => (ms >= 3600000 ? `${Math.floor(ms / 3600000)}h ${String(Math.round((ms % 3600000) / 60000)).padStart(2, '0')}m` : ms >= 60000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 1000)} s`);

// Charts in the style of the Anyray blog (anyray.ai/blog/terminal-bench-2-benchmark): a white card
// on a soft gradient panel, Anyray in navy and bold, direct in warm grey, a dashed line for direct.
const NAVY = '#121A3A'; const GREY = '#C9C6BF'; const ROSE = '#E5A8A9'; const MUTED = '#5C616B';

/** A figure: a gradient panel holding one white card with a title, the chart and a note. */
const figure = (tone, title, chart, note) => `<figure class="afig"><div class="afig__panel afig__panel--${tone}"><div class="afig__card"><h4>${escapeHtml(title)}</h4><div class="afig__body">${chart}</div>${note ? `<p class="afig__note">${note}</p>` : ''}</div></div></figure>`;

/** Horizontal bars, Anyray first and in navy, on one scale. */
function hbars(direct, anyray, fmt) {
  const top = Math.max(direct, anyray) || 1;
  const row = (name, v, us) => `<div class="hb__row${us ? ' is-us' : ''}"><span class="hb__name">${name}</span><div class="hb__track"><i class="hb__fill" style="width:${Math.max(1.5, (100 * v) / top).toFixed(1)}%"></i></div><span class="hb__num">${escapeHtml(fmt(v))}</span></div>`;
  return `<div class="hb">${row('Anyray', anyray, true)}${row('Direct', direct, false)}</div>`;
}

/** Two vertical bars with the value on top, as the blog's "Tasks solved". */
function vbars(anyray, direct, fmt) {
  const col = (v, us) => `<div class="vb__col${us ? ' is-us' : ''}"><b>${escapeHtml(fmt(v))}</b><i style="height:${Math.max(2, v * 100).toFixed(1)}%"></i></div>`;
  return `<div class="vb">${col(anyray, true)}${col(direct, false)}</div><div class="vb-names"><span class="is-us">Anyray</span><span>Direct</span></div>`;
}

/** Each counted pair's ratio as a dot, over the shaded normal spread of the same task run twice. */
function spreadSvg({ lo, hi, ratios }) {
  const W = 560; const H = 104; const pad = 28;
  const min = Math.min(lo, ...ratios) * 0.95; const max = Math.max(hi, ...ratios) * 1.05;
  const x = (v) => (pad + ((v - min) / (max - min)) * (W - 2 * pad)).toFixed(1);
  const dots = [...ratios].sort((a, b) => a - b).map((r, i) => `<circle fill="${r <= 1 ? NAVY : ROSE}" cx="${x(r)}" cy="${44 + (i % 3) * 9}" r="6"><title>${humanRatio(r)}</title></circle>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Each pair's cost ratio against the normal spread"><rect fill="#E6E9F4" x="${x(lo)}" y="24" width="${(x(hi) - x(lo)).toFixed(1)}" height="50" rx="6"/>`
    + `<line stroke="${MUTED}" stroke-width="1.5" stroke-dasharray="4 4" x1="${x(1)}" x2="${x(1)}" y1="18" y2="80"/>${dots}`
    + `<text x="${x(1)}" y="12" text-anchor="middle">Direct</text><text x="${pad}" y="98">Costs less</text><text x="${W - pad}" y="98" text-anchor="end">Costs more</text>`
    + `<text x="${x((lo + hi) / 2)}" y="98" text-anchor="middle" font-weight="600">normal spread</text></svg>`;
}

/** Cost against direct for short and long sessions: bars left of the dashed Direct line cost less. */
function lengthBars({ shortRatio, longRatio, shortTurns, longTurns }) {
  const turns = ([lo, hi]) => (lo === hi ? `${lo} turns` : `${lo}–${hi} turns`);
  const rows = [['Short sessions', turns(shortTurns), shortRatio], ['Long sessions', turns(longTurns), longRatio]];
  const top = Math.max(...rows.map(([, , r]) => Math.abs(r - 1))) || 1;
  const row = ([name, sub, r]) => {
    const d = r - 1;
    return `<div class="hb__row${d < 0 ? ' is-us' : ''}"><span class="hb__name">${name}<small>${escapeHtml(sub)}</small></span>`
      + `<div class="hb__track"><i class="hb__fill ${d < 0 ? 'dn' : 'up'}" style="width:${Math.max(1, (50 * Math.abs(d)) / top).toFixed(1)}%"></i><i class="hb__ref"></i></div>`
      + `<span class="hb__num">${d < 0 ? '−' : '+'}${Math.round(Math.abs(d) * 100)}%</span></div>`;
  };
  return `<div class="hb__top"><span>Direct</span></div><div class="hb hb--delta">${rows.map(row).join('')}</div>`;
}

/** The highlight figures, each only when its rule in lib/highlights.mjs holds. */
function highlightCards(rules) {
  const figs = [];
  const tone = () => (figs.length % 2 ? 'warm' : 'cool');
  if (rules.quality.show) {
    const q = rules.quality.data;
    figs.push(figure(tone(), 'Tasks solved', vbars(q.passAnyray / q.n, q.passDirect / q.n, pctOf), `${q.better ? 'Anyray solved more tasks than direct' : 'No quality loss'}: Anyray passed ${q.passAnyray} of ${q.n} checks, direct ${q.passDirect} of ${q.n}.`));
  }
  if (rules.spread.show) {
    const d = rules.spread.data;
    figs.push(figure(tone(), d.costlier ? 'Every pair that cost more is within normal variation' : 'No pair cost more than direct', spreadSvg(d), `The shaded band is how much the cost of the same task changes when it runs twice without Anyray (${humanRatio(d.lo)} to ${humanRatio(d.hi)}).`));
  }
  if (rules.length.show) {
    const l = rules.length.data;
    figs.push(figure(tone(), 'Cost against direct, by session length', lengthBars(l), `Long sessions cost ${pctOf(1 - l.longRatio)} less than direct. The longer the session, the more Anyray saves, and most real work is long sessions.`));
  }
  if (rules.turns.show) {
    const d = rules.turns.data;
    figs.push(figure(tone(), 'Turns per task', hbars(d.direct, d.anyray, (v) => v.toFixed(1)), `${pctOf(d.drop)} fewer, and fewer in ${d.wins} of ${d.n} pairs. Each turn the agent does not need is one full request it does not send.`));
  }
  if (rules.time.show) {
    const d = rules.time.data;
    figs.push(figure(tone(), 'Time per task', hbars(d.direct, d.anyray, fmtMs), `${pctOf(d.drop)} sooner, and sooner in ${d.wins} of ${d.n} pairs.`));
  }
  if (rules.cache.show) {
    const d = rules.cache.data;
    figs.push(figure(tone(), 'Cache busts per 100 sessions', hbars(d.direct, d.anyray, (v) => `${Math.round(v)} / 100`), `${d.anyray < d.direct ? 'Fewer than direct' : 'No more than direct'}. A cache bust makes the provider write the prompt cache again, at a higher price.`));
  }
  return figs.length ? `<h2>Highlights</h2><div class="hl">${figs.join('')}</div>` : '';
}

function nextStepBlock(rule) {
  if (!rule.show) return '';
  const { step, steps = [], named, cause } = rule.data;
  // More than one scenario: every scenario's step, each with its name.
  const lines = named && steps.length ? steps.map((s) => `<p><b>${escapeHtml(s.id)}</b>: ${escapeHtml(s.step)}</p>`).join('') : `<p>${escapeHtml(step)}</p>`;
  return `<h2>Next step</h2><div class="next">${cause ? `<p>Most of the extra cost (${pctOf(cause.share)}) came from ${escapeHtml(cause.label)}. It is one specific cause, not a general one, and Anyray can look into it with you.</p>` : ''}${lines}</div>`;
}

const STYLE = `
:root{color-scheme:light;--bg:#F4F3EF;--fg:#1B1F27;--muted:#5C616B;--faint:#666B75;--line:rgba(27,31,39,.12);--card:#fff;--navy:#121A3A;--navy-bg:#E6E9F4;--red:#B30005;--red-bg:#FFE3E4;--accent:#FF282E;--green:var(--navy);--green-bg:var(--navy-bg)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 Geist,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:1000px;margin:0 auto;padding:48px 20px 72px}.mono{font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace}
.eyebrow{font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:12.5px;letter-spacing:.06em;color:#B30005;text-transform:lowercase;margin:0 0 14px}
h1{font-size:clamp(30px,4vw,40px);font-weight:500;letter-spacing:-.025em;line-height:1.1;margin:0 0 10px}h2{font-size:24px;font-weight:500;letter-spacing:-.02em;margin:44px 0 16px}
.sub{color:var(--muted);margin:0 0 32px;font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:12.5px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px}.card b{display:block;font-size:26px;font-weight:500;letter-spacing:-.02em}.card span{color:var(--muted);font-size:13px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:13.5px}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line)}tr:last-child td{border-bottom:0}
th{font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:11px;font-weight:500;color:var(--faint);letter-spacing:.04em;text-transform:uppercase;white-space:nowrap}
.wrap{overflow-x:auto;border-radius:12px}td{white-space:nowrap;font-variant-numeric:tabular-nums}tr[data-outcome=saved] td:nth-child(5){color:var(--navy);background:var(--navy-bg);font-weight:600}tr[data-outcome=cost-more] td:nth-child(5){color:var(--red);background:var(--red-bg);font-weight:600}tr[data-outcome=excluded]{color:var(--faint)}
.hero{margin:0 0 24px}.hero b{display:block;font-size:clamp(64px,9vw,96px);font-weight:500;letter-spacing:-.045em;line-height:1}.hero span{font-size:20px;letter-spacing:-.01em}.hero p{margin:10px 0 0;font-size:13.5px}
.note{color:var(--muted);font-size:13px}.bad{color:var(--red)}.good{color:var(--navy)}
.hl{display:grid;grid-template-columns:repeat(auto-fill,minmax(380px,1fr));gap:16px;align-items:stretch}.card.win{border-color:var(--navy);background:var(--navy);color:#fff}.card.win b{color:#fff}.card.win span{color:rgba(255,255,255,.75)}
.afig{margin:0;display:flex}.afig__panel{border-radius:14px;padding:24px 20px;flex:1;display:flex}.afig__panel--cool{background:linear-gradient(180deg,#F1ECE6 0%,#E6E9F4 55%,#B9C2E2 100%)}.afig__panel--warm{background:linear-gradient(180deg,#F7EFE7 0%,#F3DCD6 50%,#E5A8A9 100%)}
.afig__card{border-radius:12px;background:#fff;color:#1B1F27;padding:20px 22px;box-shadow:0 18px 40px -18px rgba(18,26,58,.35),0 2px 6px rgba(18,26,58,.08);flex:1;display:flex;flex-direction:column;min-height:300px}.afig__card h4{margin:0 0 16px;font-size:15px;font-weight:500;letter-spacing:-.01em}.afig__body{flex:1;display:flex;flex-direction:column;justify-content:center}.afig__note{margin:0;padding-top:14px;font-size:12.5px;color:#5C616B}
.hb{display:grid;gap:9px}.hb__row{display:grid;grid-template-columns:var(--hb-name,64px) minmax(0,1fr) 72px;align-items:center;gap:12px;font-size:13px}.hb__track{height:22px;border-radius:4px;background:#F4F2ED}.hb__fill{display:block;height:100%;border-radius:4px;background:#C9C6BF}.hb__num{text-align:right;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap}.hb .is-us .hb__fill{background:#121A3A}.hb .is-us .hb__name,.hb .is-us .hb__num{font-weight:600}
.hb--delta{--hb-name:112px}.hb__name small{display:block;font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:10.5px;font-weight:400;color:#5C616B}.hb--delta .hb__track{position:relative}.hb--delta .hb__fill{position:absolute;top:0}.hb--delta .dn{right:50%;border-radius:4px 0 0 4px;background:#121A3A}.hb--delta .up{left:50%;border-radius:0 4px 4px 0;background:#E5A8A9}.hb__ref{position:absolute;left:50%;top:-5px;bottom:-5px;border-left:1.5px dashed #5C616B}
.hb__top{display:grid;grid-template-columns:112px minmax(0,1fr) 72px;gap:12px;margin-bottom:6px;font-size:11.5px;color:#5C616B}.hb__top span{grid-column:2;grid-row:1;justify-self:center}.hb__axis{display:grid;grid-template-columns:150px minmax(0,1fr) 72px;gap:12px;margin-top:8px;font-size:11.5px;color:#5C616B}.hb__axis span:first-child{grid-column:2;grid-row:1;justify-self:start}.hb__axis span:last-child{grid-column:2;grid-row:1;justify-self:end}
.vb{display:grid;grid-template-columns:repeat(2,minmax(0,130px));justify-content:center;gap:36px;align-items:end;height:130px;border-bottom:1px solid rgba(27,31,39,.10)}.vb__col{display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:100%;gap:7px}.vb__col b{font-size:14px;font-weight:500;font-variant-numeric:tabular-nums}.vb__col i{display:block;width:100%;border-radius:5px 5px 0 0;background:#C9C6BF}.vb__col.is-us i{background:#121A3A}.vb__col.is-us b{font-weight:700}
.vb-names{display:grid;grid-template-columns:repeat(2,minmax(0,130px));justify-content:center;gap:36px;margin-top:8px;text-align:center;font-size:12.5px;color:#5C616B}.vb-names .is-us{color:#1B1F27;font-weight:600}
svg{width:100%;height:auto;display:block}svg text{fill:#5C616B;font-size:11.5px}
.lead{margin:0 0 12px;max-width:420px}.next{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:12px;padding:6px 18px}
`;

/** The page as one string. `records[i]` belongs to `verdict.scenarios[i]`. */
export function renderReportHtml({ body, verdict, records, lock }) {
  const pairs = verdict.scenarios.flatMap((s, i) => (records[i]?.rounds ?? []).map((round) => ({ id: s.id, round })));
  const basis = headlineBasis(records) ?? body.totals.costUsdPerSession;
  const { direct, anyray } = basis;
  const parity = body.scenarios.reduce((sum, s) => (s.parity
    ? { n: sum.n + s.parity.n, passDirect: sum.passDirect + s.parity.passDirect, passAnyray: sum.passAnyray + s.parity.passAnyray, anyrayWorse: sum.anyrayWorse + s.parity.anyrayWorse }
    : sum), { n: 0, passDirect: 0, passAnyray: 0, anyrayWorse: 0 });
  const quality = parity.n
    ? `Anyray passed ${parity.passAnyray} of ${parity.n}, direct ${parity.passDirect} of ${parity.n}${parity.anyrayWorse ? `; <span class="bad">${plural(parity.anyrayWorse, 'pair')} passed only direct</span>` : ''}`
    : 'Not reported by this kit version';
  const scenarioRows = verdict.scenarios.map((s, i) => {
    const b = body.scenarios[i];
    return `<tr><td>${escapeHtml(s.id)}</td><td>${escapeHtml(SOURCE[s.source] ?? s.source)}</td><td>${escapeHtml(!b.shapeId || b.shapeId === 'unknown' ? 'none' : b.shapeId)}</td><td>${escapeHtml(s.rule0)}</td>`
      + `<td>${b.n}</td><td>${pct(b.winRate)}</td><td>${humanRatio(b.median)}</td><td>${humanRatio(b.q3)}</td><td>${humanRatio(b.max)}</td><td>${humanInterval(b.ci95)}</td><td>${escapeHtml(humanVsPrediction(s.vsPrediction))}</td></tr>`;
  }).join('');
  // The page judges the average cost per session (lib/highlights.mjs averageVerdict), not the
  // kit's Rule 0 tail check, so the verdict card and the big number never disagree.
  const avg = averageVerdict(records);
  const h = headlineSaving(basis, 'PASS');
  const verdictLine = { FAIL: 'FAIL: the average cost per session went up by more than normal variation', INCONCLUSIVE: 'INCONCLUSIVE: the average cost per session went up, but within normal variation', INSUFFICIENT: 'INSUFFICIENT: too few pairs to judge the average cost' }[avg.word];
  const picked = pickHighlights({ body, verdict, records, lock, basis, word: avg.word });
  // FAIL carries a star when the spread rule holds (lib/highlights.mjs spreadRule): the average
  // went up, but no single pair cost more than the run-to-run variation measured before the test.
  const starred = avg.word === 'FAIL' && picked.rules.spread.show;
  const word = starred ? 'FAIL*' : avg.word;
  const starNote = starred ? '<p class="note">* Every pair that cost more is within normal variation.</p>' : '';
  if (h) h.caveat = [h.caveat, starred ? 'FAIL*: the average cost per session went up' : verdictLine].filter(Boolean).join('; ') || null;
  // The large number is always the cost change per session, with the verdict line under it. Short
  // of PASS, the first good result that is true (lib/highlights.mjs) shows in a card right below.
  const headline = h
    ? `<div class="hero"><b>${escapeHtml(h.big)}</b><span>${escapeHtml(h.label)}</span>${h.caveat ? `<p class="bad">${escapeHtml(h.caveat)}</p>` : ''}${starNote}</div>`
    : '';
  const lead = picked.headline
    ? `<div class="card win lead"><b>${escapeHtml(picked.headline.big)}</b><span>${escapeHtml(picked.headline.label)}</span></div>`
    : '';
  const noise = Number.isFinite(lock?.noise?.sd) ? `Run-to-run noise measured before the paired runs: SD ${humanRatio(lock.noise.sd)} of the log cost ratio.` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Anyray test report</title><style>${STYLE}</style></head>
<body><main>
<p class="eyebrow">anyray · a/b test</p>
<h1>Anyray test report</h1>
<p class="sub">Plan ${escapeHtml(body.planHash.slice(0, 7))} · Claude Code ${escapeHtml(body.clientToolVersion)} · Anyray gateway ${escapeHtml(body.gatewayVersion)} · ${escapeHtml(body.model)}</p>
${headline}
${lead}
<div class="cards">
<div class="card"><b>${escapeHtml(word)}</b><span>Anyray must not raise the average cost per session</span>${starNote}${shadowKindsLine(body) ? `<p class="note">${escapeHtml(shadowKindsLine(body))}</p>` : ''}</div>
<div class="card"><b>${usd(direct)} vs ${usd(anyray)}</b><span>${direct > 0 ? `Per session, direct vs Anyray: ${Math.round(Math.abs(1 - anyray / direct) * 100)}% ${anyray <= direct ? 'lower' : 'higher'}` : 'Per session, direct vs Anyray'}</span></div>
<div class="card"><b>${body.totals.n} pairs</b><span>${body.totals.excluded} excluded, listed below</span></div>
<div class="card"><b>${parity.n ? `${parity.passAnyray}/${parity.n}` : 'n/a'}</b><span>${quality}</span></div>
</div>
${highlightCards(picked.rules)}
${nextStepBlock(picked.rules.next)}
<h2>By scenario</h2>
<div class="wrap"><table><thead><tr><th>Scenario</th><th>Proposed by</th><th>Matched benchmark</th><th>Worst-pair check</th><th>Pairs</th><th>Cheaper</th><th>Median</th><th>Q3</th><th>Worst pair</th><th>95% interval</th><th>Vs Anyray's prediction</th></tr></thead><tbody>${scenarioRows}</tbody></table></div>
<h2>Every pair</h2>
<div class="wrap"><table><thead><tr><th>Scenario</th><th>Round</th><th>Direct</th><th>Anyray</th><th>Ratio</th><th>Turns</th><th>Checks</th><th>Status</th></tr></thead><tbody>${pairs.map((p) => pairRow(p.id, p.round)).join('')}</tbody></table></div>
<p class="note">${escapeHtml(noise)} Task text, repo, diffs and transcripts never leave your machine and are not in this page.</p>
</main></body></html>
`;
}
