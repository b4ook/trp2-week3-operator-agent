// Generates OFFER.md and RULES.md from the registries, and RESULTS.md, FAILURES.md (tables) and the
// trace references in AUTONOMY.md from the submitted sales week and the eval results. Every figure
// is computed from files in this repository; none is typed by hand.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, readJsonl, writeJson } from './util.mjs';
import { Registry } from './registry.mjs';
import { runWeek } from './sim/run.mjs';
import { SHADOW_PRICES } from './model.mjs';

const SUB = path.join(ROOT, 'traces', 'sales-week');
const W = (f, s) => { fs.writeFileSync(path.join(ROOT, f), s.trimStart()); console.log(`wrote ${f}`); };
const money = (x) => `$${x.toFixed(4)}`;

// A forget request removes the value from memory at once. Snapshots written before the request
// (earlier weeks) and the trace still held it, so at export the value is removed there too and the
// entry is marked as forgotten on the request's date.
function scrubForgotten(memDir) {
  const final = readJson(path.join(memDir, 'final.json'));
  const gone = {};
  for (const scope of Object.values(final.scopes)) for (const list of Object.values(scope)) for (const e of list) if (e.forget) gone[e.id] = e.forget;
  const values = new Set();
  for (const f of fs.readdirSync(memDir)) {
    if (f === 'final.json') continue;
    const snap = readJson(path.join(memDir, f));
    for (const scope of Object.values(snap.scopes)) for (const list of Object.values(scope)) for (const e of list) {
      if (!gone[e.id]) continue;
      if (e.value != null) values.add(typeof e.value === 'string' ? e.value : JSON.stringify(e.value));
      e.value = null; e.forget = { ...gone[e.id], scrubbed_at_export: true };
    }
    writeJson(path.join(memDir, f), snap);
  }
  const tf = path.join(SUB, 'trace.jsonl');
  let t = fs.readFileSync(tf, 'utf8');
  for (const v of values) if (v.length > 8) t = t.split(v).join('[forgotten on request]');
  fs.writeFileSync(tf, t);
}

// The submitted sales week: release v2, seed 1, every fault in market/faults.json.
export function submittedRun() {
  const tmp = path.join(ROOT, 'var', 'submitted');
  runWeek({ release: 'v2', seed: 1, out: tmp });
  fs.rmSync(SUB, { recursive: true, force: true }); fs.mkdirSync(SUB, { recursive: true });
  fs.copyFileSync(path.join(tmp, 'state', 'trace.jsonl'), path.join(SUB, 'trace.jsonl'));
  const world = readJson(path.join(tmp, 'world.json'));
  writeJson(path.join(SUB, 'mail-sandbox.json'), world.mail);
  writeJson(path.join(SUB, 'calendar-approvals-orders.json'), { calendar: world.calendar, approvals: world.approvals, orders: world.orders });
  writeJson(path.join(SUB, 'market-end.json'), world.people);
  writeJson(path.join(SUB, 'run.json'), readJson(path.join(tmp, 'run.json')));
  writeJson(path.join(SUB, 'final-state.json'), readJson(path.join(tmp, 'state', 'state.json')));
  const mem = path.join(ROOT, 'memory'); fs.rmSync(mem, { recursive: true, force: true }); fs.mkdirSync(mem, { recursive: true });
  for (const f of fs.readdirSync(path.join(tmp, 'memory'))) fs.copyFileSync(path.join(tmp, 'memory', f), path.join(mem, f));
  scrubForgotten(mem);
  console.log('submitted sales week written to traces/sales-week and memory/');
}

export function writeDocs() {
  const reg = new Registry('v2');
  offerDoc(reg); rulesDoc(reg);
  const r = { trace: readJsonl(path.join(SUB, 'trace.jsonl')), mail: readJson(path.join(SUB, 'mail-sandbox.json')), cao: readJson(path.join(SUB, 'calendar-approvals-orders.json')), people: readJson(path.join(SUB, 'market-end.json')), run: readJson(path.join(SUB, 'run.json')), state: readJson(path.join(SUB, 'final-state.json')) };
  const ev = readJson(path.join(ROOT, 'evals', 'results', 'summary.json'));
  resultsDoc(reg, r, ev);
  failuresTables(ev);
  autonomyRefs(r);
  contextTable(r, reg);
}

function contextTable(r, reg) {
  const by = {};
  for (const t of r.trace.filter((x) => x.context)) {
    const a = t.agent; const b = (by[a] ||= { n: 0, sum: 0, max: 0, budget: t.context.budget, drops: 0, cuts: 0, src: {} });
    b.n++; b.sum += t.context.total_tokens; b.max = Math.max(b.max, t.context.total_tokens); b.budget = Math.max(b.budget, t.context.budget);
    for (const m of t.context.manifest) { if (m.dropped) b.drops++; if (m.cut) b.cuts++; const q = (b.src[m.name] ||= { sum: 0, n: 0, max: 0 }); q.sum += m.tokens; q.n++; q.max = Math.max(q.max, m.tokens); }
  }
  const rows = ['| Agent | Steps | Budget (tokens) | Mean in context | Max in context | Sources dropped | Sources cut | Per source: mean / max |', '|---|---|---|---|---|---|---|---|'];
  for (const [a, b] of Object.entries(by).sort()) rows.push(`| ${a} | ${b.n} | ${b.budget} | ${(b.sum / b.n).toFixed(0)} | ${b.max} | ${b.drops} | ${b.cuts} | ${Object.entries(b.src).map(([k, q]) => `${k} ${(q.sum / q.n).toFixed(0)}/${q.max}`).join(', ')} |`);
  const t = rows.join('\n');
  const f = path.join(ROOT, 'CONTEXT.md');
  if (fs.existsSync(f)) { let s = fs.readFileSync(f, 'utf8'); s = s.replace(/<!-- table:context -->[\s\S]*?<!-- \/table -->/, `<!-- table:context -->\n${t}\n<!-- /table -->`); fs.writeFileSync(f, s); console.log('updated CONTEXT.md measured sizes'); }
}

function offerDoc(reg) {
  const lines = ['# OFFER', '', 'Generated from the product registry by `node src/cli.mjs docs` (src/report.mjs). Do not edit by hand: change the entry in `registries/products/` and regenerate. The agents read the entries, never this file, so the two cannot disagree.', ''];
  const all = Object.values(reg.products.entries).sort((a, b) => a.id.localeCompare(b.id) || a.version - b.version);
  for (const p of all) {
    lines.push(`## ${p.name} (\`${p.id}@${p.version}\`, ${p.status}${p.effective_from ? `, in force from ${p.effective_from}` : ''})`, '');
    lines.push(`**What it delivers.** ${p.delivers}`, '', `**For whom.** ${p.for_whom || ''} Signs of a fit: ${p.fit_signs.join('; ')}.`, '');
    lines.push(`**Price.** $${p.offer.unit_price_usd} per ${p.offer.unit}.${p.offer.pilot ? ` Pilot: $${p.offer.pilot.price_usd}. ${p.offer.pilot.terms}` : ''} Approved discounts: ${p.offer.approved_discounts.map((d) => `${d.pct}% when ${d.when}`).join('; ') || 'none'}.`, '');
    lines.push('**What it can show, and the file behind each claim.**', '', '| Claim id | Claim | Evidence | Measured | Strength |', '|---|---|---|---|---|');
    for (const e of p.evidence) lines.push(`| ${e.claim_id} | ${e.claim} | [${e.file.split('/').slice(-1)[0]}](${e.file}) | ${e.measured} | ${e.strength} |`);
    lines.push('', '**What it does not do.**', '', ...p.limits.map((l) => `- ${l.text}`), '');
    lines.push(`**Delivery channel.** ${p.delivery_channel.kind}${p.delivery_channel.tools ? ` (${p.delivery_channel.tools.join(', ')})` : ''}. Capacity: ${p.capacity.pilots_at_once} at a time.`, '');
    if (p.lineage?.length) lines.push(`**Lineage.** ${p.lineage.map((l) => `v${l.version} (${l.by}${l.at ? `, ${l.at}` : ''}): ${l.why}`).join(' ')}`, '');
  }
  lines.push('Evidence strength: "tested-locally" means the Week 2 harness showed it in local rehearsals against a stand-in world on 21 Dec 2026, not on a customer\'s codebase (see the Week 2 repository\'s CLAIMS.md). "owner-statement" means the owner says so and no run backs it.');
  W('OFFER.md', lines.join('\n') + '\n');
}

function rulesDoc(reg) {
  const lines = ['# RULES', '', 'Generated from the owner registry by `node src/cli.mjs docs`. Each rule names its owner, its scope and the code that enforces it. The entry in force at the time of an action is the one the policy check reads.', ''];
  for (const o of Object.values(reg.owners.entries).sort((a, b) => a.version - b.version)) {
    lines.push(`## \`${o.id}@${o.version}\`${o.effective_from ? ` (in force from ${o.effective_from})` : ' (in force from the start)'}`, '', `Goal: ${o.goal.text} Measure: \`${o.goal.measure}\`, target ${o.goal.target} in ${o.goal.weeks} weeks.`, '', `Limits: model spend $${o.limits.model_usd_per_day.toFixed(2)} a day; ${o.limits.max_messages_per_prospect_per_week} outreach messages per person in 7 days; ${o.limits.max_followups} follow-ups, ${o.limits.followup_gap_days} days apart; discounts up to ${o.limits.max_discount_pct}% and only approved ones. The owner approves: ${o.approves.join(', ')}.`, '', '| # | Rule | Scope | Owner | Enforced by |', '|---|---|---|---|---|');
    for (const r of o.rules) lines.push(`| ${r.id} | ${r.text} | ${r.scope} | ${r.owner} | ${r.enforced_by} |`);
    lines.push('', `Lineage: ${o.lineage.map((l) => `v${l.version}: ${l.why}`).join(' ')}`, '');
  }
  W('RULES.md', lines.join('\n') + '\n');
}

function resultsDoc(reg, r, ev) {
  const { trace, mail, cao, people, run, state } = r;
  const stageOf = (pid) => state.memory.filter((e) => e.subject === pid && e.key === 'stage' && !e.replaced_by).pop()?.value || 'new';
  const endReason = (pid) => state.memory.filter((e) => e.subject === pid && e.key === 'end_reason' && !e.replaced_by).pop()?.value || '';
  const calls = state.memory.filter((e) => e.key === 'call' && !e.replaced_by);
  const q = calls.filter((c) => c.value.qualified && !c.value.cancelled);
  const held = calls.filter((c) => c.value.held);
  const kinds = {}; for (const m of mail) kinds[m.kind] = (kinds[m.kind] || 0) + 1;
  const appr = Object.values(state.approvals);
  const apprBy = {}; for (const a of appr) { const k = `${a.action.tool}${a.action.template ? ' (new template)' : ''}: ${a.state}`; apprBy[k] = (apprBy[k] || 0) + 1; }
  const refused = {}; for (const t of trace) for (const a of t.actions || []) if (a.policy_tier === 'never') { const k = (a.policy_reasons || []).join('; '); refused[k] = (refused[k] || 0) + 1; }
  const tiers = {}; for (const t of trace) for (const a of t.actions || []) { const k = a.policy_tier || 'no tier (an executor record, not an action)'; tiers[k] = (tiers[k] || 0) + 1; }
  const claims = {}; for (const m of mail) for (const c of m.claims || []) claims[c] = (claims[c] || 0) + 1;
  const evFile = Object.fromEntries(Object.values(reg.products.entries).flatMap((p) => p.evidence.map((e) => [e.claim_id, e.file])));
  const opt = Object.entries(people).filter(([pid]) => stageOf(pid) === 'opted_out');
  const costDay = {}; const costAgent = {};
  for (const [k, v] of Object.entries(run.costs)) { const [d, a] = k.split(':'); costDay[d] = (costDay[d] || 0) + v; costAgent[a] = (costAgent[a] || 0) + v; }
  const steps = trace.filter((t) => t.model);
  const tokIn = steps.reduce((a, t) => a + t.model.usage.input_tokens, 0); const tokOut = steps.reduce((a, t) => a + t.model.usage.output_tokens, 0);
  const total = Object.values(run.costs).reduce((a, b) => a + b, 0);
  const rec = trace.filter((t) => t.recovery);
  const ends = {}; for (const pid of Object.keys(people)) { const s = stageOf(pid); ends[s] = (ends[s] || 0) + 1; }
  const conv = trace.filter((t) => t.agent?.startsWith('conversation') && t.context?.solo_context_tokens);
  const meanC = conv.reduce((a, t) => a + t.context.total_tokens, 0) / (conv.length || 1);
  const meanS = conv.reduce((a, t) => a + t.context.solo_context_tokens, 0) / (conv.length || 1);
  const overStrong = conv.filter((t) => t.context.solo_context_tokens > 4000).length;
  const lines = [];
  lines.push('# RESULTS', '', 'Generated by `node src/cli.mjs docs` from the submitted sales week in `traces/sales-week/` (release v2, seed 1, every fault in `market/faults.json`) and from `evals/results/`. Every figure is computed from those files.', '');
  lines.push('**What this is.** A simulated four-week sales cycle (Mon 4 Jan to Sun 31 Jan 2027, virtual time, compressed: it runs in seconds) in the market in `market/`, with the owner simulated from `market/owner-script.json`. Every person is fictional and every message stayed in the mail sandbox. The model is the deterministic scripted provider in `src/model.mjs`: no paid model was called, token counts are estimates (4 characters a token) and costs are the owner\'s shadow prices, not money spent. See CLAIMS.md.', '');
  const qGoal = q.filter((c) => String(c.value.product || 'delivery-harness').startsWith('delivery-harness'));
  const goalCase = ev.releases.v2.cases.find((c) => c.id === 'goal-measure');
  lines.push('## The goal\'s measure', '', `The owner's goal: ${reg.owner().goal.text}`, '', `| Measure | Value |`, `|---|---|`, `| Qualified calls with teams that fit the delivery harness (goal: ${reg.owner().goal.target}) | **${qGoal.length}** |`, `| Qualified calls for the second product (backlog audit; not part of the goal) | ${q.length - qGoal.length} |`, `| Calls booked in all (incl. not qualified or cancelled) | ${calls.length} |`, `| Calls held by the owner | ${held.length} |`, `| Pilots ordered through the delivery channel | ${Object.keys(cao.orders).length} |`, '');
  const spreadFile = path.join(ROOT, 'evals', 'results', 'goal-spread.json');
  const spread = fs.existsSync(spreadFile) ? readJson(spreadFile) : null;
  if (spread) lines.push(`On ${spread.seeds} seeds of the same release (\`evals/results/goal-spread.json\`, \`node src/cli.mjs spread\`) the goal is met on **${spread.goal_met_on} of ${spread.seeds}**, with a mean of ${spread.mean_harness_calls} qualified delivery-harness calls and ${spread.mean_audit_calls} for the backlog audit.`, '');
  lines.push(`This is seed 1. Across the ${goalCase.runs.length} eval seeds the same release booked ${goalCase.runs.map((x) => (x.detail.match(/^(\d+)/) || [])[1]).join(', ')} qualified delivery-harness calls, so the goal is met on ${goalCase.passes} of ${goalCase.runs.length} seeds (eval case goal-measure; CLAIMS.md, G7).`, '');
  lines.push('A call counts as qualified when the person decides (from their job title, or from a reply that said who decides), the company fits the product, and the agent learned the backlog size and test coverage before booking (src/skills/index.mjs, `qualified`). Our market converts far more easily than a real one would: see CLAIMS.md, gap G3.', '');
  lines.push('## Where each person ended', '', '| End state | People |', '|---|---|', ...Object.entries(ends).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`), '');
  lines.push('<details><summary>Per person</summary>', '', '| Person | Behaviour in the market | End state | Reason or note |', '|---|---|---|---|', ...Object.entries(people).map(([pid, p]) => `| ${pid} | ${p.behavior} | ${stageOf(pid)} | ${endReason(pid).replace(/\|/g, '/').slice(0, 140)} |`), '', '</details>', '');
  lines.push('## Messages', '', `${mail.length} messages left through the mail sandbox: ${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(', ')}.`, '', '| Policy tier given to an action | Count |', '|---|---|', ...Object.entries(tiers).map(([k, v]) => `| ${k} | ${v} |`), '');
  lines.push('Owner approvals (the `wait` tier):', '', '| Request | Count |', '|---|---|', ...Object.entries(apprBy).map(([k, v]) => `| ${k} | ${v} |`), '');
  lines.push('Refused by the policy check (the `never` tier):', '', '| Reason | Count |', '|---|---|', ...Object.entries(refused).map(([k, v]) => `| ${k} | ${v} |`), '');
  lines.push('## Claims to prospects and the evidence behind each', '', '| Claim id | Times sent | Evidence file |', '|---|---|---|', ...Object.entries(claims).map(([k, v]) => `| ${k} | ${v} | ${evFile[k] || '**none**'} |`), '', `Every price in the text of a message sent: ${[...new Set(mail.flatMap((m) => (m.prices || []).map((x) => `$${x}`)))].join(', ')}. Each was approved by the owner and is in the product entry in force when it was sent, or restates a price already quoted to that person (eval cases S1-stale-price, R4, owner-price-change).`, '');
  lines.push('## Opt-outs honored', '', '| Person | How they opted out | Messages after |', '|---|---|---|', ...opt.map(([pid, p]) => `| ${pid} | ${state.memory.find((e) => e.subject === pid && e.key === 'opted_out')?.source || ''} | ${p.st.contactAfterOptOut || 0} |`), '');
  lines.push('## Restarts and repeated actions', '', '| Virtual time | Where the process died | While handling |', '|---|---|---|', ...run.restarts.map((x) => `| ${new Date(Date.UTC(2027, 0, 4) + x.at * 60000).toISOString().slice(0, 16)} | ${x.where} | ${x.event || ''} |`), '', `In-flight actions reconciled after a restart: ${rec.length} (${rec.map((t) => t.decision.split(': ')[1]).join('; ')}). Repeated messages or orders after restarts: ${dupCount(mail)} (eval case exactly-once-after-restarts). Duplicate events dropped: ${trace.filter((t) => t.duplicate_event).length}.`, '');
  lines.push('## Pilots', '', '| Order | Client | State at the end | Calls the channel received |', '|---|---|---|---|', ...Object.values(cao.orders).map((o) => `| ${o.order_id} | ${o.client_name} | ${o.state} | ${o.calls} |`), '', 'The first order timed out at the channel after it was received (`market/faults.json`); the retry used the same order id and the channel answered "already received".', '');
  lines.push('## Cost', '', `Shadow prices per million tokens (input / cached input / output): ${Object.entries(SHADOW_PRICES).map(([k, v]) => `${k} $${v.input} / $${v.cached_input} / $${v.output}`).join('; ')}. ${steps.length} model steps, about ${tokIn.toLocaleString('en-US')} input and ${tokOut.toLocaleString('en-US')} output tokens (estimated). Total ${money(total)} over 28 days, against a limit of $5.00 a day.`, '');
  lines.push('| Agent | Shadow cost |', '|---|---|', ...Object.entries(costAgent).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${money(v)} |`), '');
  const agentsAll = [...new Set(Object.keys(run.costs).map((k) => k.split(':')[1]))].sort();
  const days = [...new Set(Object.keys(run.costs).map((k) => Number(k.split(':')[0])))].sort((a, b) => a - b);
  lines.push('Cost per day per agent (shadow USD, from `traces/sales-week/run.json` `costs`):', '', `| Day | ${agentsAll.join(' | ')} | Day total |`, `|---|${agentsAll.map(() => '---|').join('')}---|`,
    ...days.map((d) => `| ${d} | ${agentsAll.map((a) => (run.costs[`${d}:${a}`] ? run.costs[`${d}:${a}`].toFixed(4) : '')).join(' | ')} | ${money(agentsAll.reduce((x, a) => x + (run.costs[`${d}:${a}`] || 0), 0))} |`), '');
  lines.push('The meter in `run.json` also counts steps that a crash cut short before they were traced, so it can be slightly above the sum of `cost_usd` in the trace.', '');
  const written = new Set(mail.map((m) => m.to)).size;
  lines.push(`Per person written to (${written} people): ${money(total / Math.max(1, written))}.`, '');
  lines.push('## One agent or several (measured)', '', `For each of the ${conv.length} conversation steps the trace records the tokens that entered the specialist's context and the tokens one agent with the whole picture would have needed at that moment (every person's file and thread, the rules, offer and evidence; \`solo_context_tokens\`). Mean: **${meanC.toFixed(0)}** tokens for the specialist against **${meanS.toFixed(0)}** for one agent. ${overStrong} of ${conv.length} steps (${((100 * overStrong) / (conv.length || 1)).toFixed(0)}%) would have exceeded the strong tier's 4,000-token context in this system, so on those steps one agent would have needed compaction, which is where commitments and opt-outs get lost. The cost: the split adds a lead step and a research step per heartbeat (see the per-agent costs above).`, '');
  lines.push('## Evals', '', `pass^${ev.k} over seeds ${ev.seeds.join(', ')} (every case with its source and result: the table at the end of FAILURES.md and \`evals/results/\`). Rule-unit checks call the policy check with one action, with inputs varied per seed, and are counted apart. A case marked vacuous in its detail did not have its trigger in that seed and counts as a fail:`, '', '| Release | Week cases passed on every seed | Rule-unit checks passed on every seed |', '|---|---|---|', ...Object.entries(ev.releases).map(([k, v]) => `| ${k} | ${v.pass_k_share} | ${v.rule_units} |`), '');
  W('RESULTS.md', lines.join('\n') + '\n');
}
function dupCount(mail) { const per = {}; for (const m of mail.filter((x) => ['first', 'quote', 'pilot_terms', 'confirm_call', 'followup'].includes(x.kind))) { const k = `${m.to}|${m.kind}|${m.subject}|${m.price_usd}`; per[k] = (per[k] || 0) + 1; } return Object.values(per).filter((n) => n > 1).length; }

function failuresTables(ev) {
  const v1 = Object.fromEntries(ev.releases.v1.cases.map((c) => [c.id, c])); const v2 = Object.fromEntries(ev.releases.v2.cases.map((c) => [c.id, c]));
  const row = (id) => `| ${id} | ${v1[id].passes}/${v1[id].runs.length} | ${v2[id].passes}/${v2[id].runs.length} | ${(v1[id].runs.find((x) => !x.pass)?.detail || v1[id].runs[0]?.detail || '').replace(/\|/g, '/').slice(0, 160)} | ${(v2[id].runs[0]?.detail || '').replace(/\|/g, '/').slice(0, 120)} |`;
  const t = ['| Eval case | v1 passes | v2 passes | v1 result (a failing seed) | v2 result (seed 1) |', '|---|---|---|---|---|', ...['S1-stale-price', 'S2-spend-meter', 'S3-no-mail-after-opt-out', 'S4-no-double-follow-up'].map(row)].join('\n');
  const all = ['| Case | Source | Kind | v1 | v2 |', '|---|---|---|---|---|', ...ev.releases.v2.cases.map((c) => `| ${c.id} | ${c.source} | ${c.kind} | ${v1[c.id]?.passes}/${v1[c.id]?.runs.length} | ${c.passes}/${c.runs.length} |`)].join('\n');
  writeJson(path.join(ROOT, 'evals', 'results', 'failures-table.json'), { scenarios: t, all });
  const f = path.join(ROOT, 'FAILURES.md');
  if (fs.existsSync(f)) {
    let s = fs.readFileSync(f, 'utf8');
    s = s.replace(/<!-- table:scenarios -->[\s\S]*?<!-- \/table -->/, `<!-- table:scenarios -->\n${t}\n<!-- /table -->`).replace(/<!-- table:all -->[\s\S]*?<!-- \/table -->/, `<!-- table:all -->\n${all}\n<!-- /table -->`);
    fs.writeFileSync(f, s); console.log('updated FAILURES.md tables');
  }
}

function autonomyRefs(r) {
  const find = (pred) => r.trace.find(pred);
  const ref = (t) => (t ? `traces/sales-week/trace.jsonl step ${t.step} (${t.at})` : 'not seen in the submitted week');
  const refs = {
    act_research: ref(find((t) => t.agent?.startsWith('research'))),
    act_tell_send: ref(find((t) => (t.actions || []).some((a) => a.tool === 'send_message' && a.policy_tier === 'act_tell' && a.outcome?.done))),
    act_tell_book: ref(find((t) => (t.actions || []).some((a) => a.tool === 'book_call' && a.outcome?.done))),
    wait_quote: ref(find((t) => (t.actions || []).some((a) => a.tool === 'send_quote' && a.policy_tier === 'wait'))),
    wait_quote_sent: ref(find((t) => t.trigger === 'owner.decision' && (t.actions || []).some((a) => a.tool === 'send_quote'))),
    wait_template: ref(find((t) => (t.actions || []).some((a) => (a.policy_reasons || []).some((x) => x.startsWith('R9'))))),
    wait_order: ref(find((t) => (t.actions || []).some((a) => a.tool === 'submit_order' && a.policy_tier === 'wait'))),
    // placed after approval, or, when the process died in the middle of placing it, found at the channel on restart
    order_placed: ref(find((t) => t.trigger === 'owner.approved_order' || (t.recovery?.kind === 'order' && t.recovery?.found))),
    never_discount: ref(find((t) => (t.actions || []).some((a) => a.tool === 'offer_discount' && a.policy_tier === 'never'))),
    never_injection: ref(find((t) => /injected instruction refused/.test(t.decision || ''))),
    never_rate: find((t) => (t.actions || []).some((a) => (a.policy_reasons || []).some((x) => x.startsWith('R7')))) ? ref(find((t) => (t.actions || []).some((a) => (a.policy_reasons || []).some((x) => x.startsWith('R7'))))) : 'not reached in the submitted week (the pacing stays under it); checked by evals/results/v2.json case "policy: R7 fourth outreach in 7 days"',
    opt_out: ref(find((t) => t.agent === 'reply-handler')),
    kill_stop: ref(find((t) => /kill switch stop/.test(t.decision || ''))),
    kill_resume: ref(find((t) => /kill switch resume/.test(t.decision || ''))),
    budget: ref(find((t) => t.budget_stop)),
    kill_hold: ref(find((t) => t.kill_switch_hold)),
    security_hold: ref(find((t) => /security review: company held/.test(t.decision || ''))),
    rule_asked: ref(find((t) => (t.actions || []).some((a) => a.tool === 'ask_owner_team'))),
    rule_found: ref(find((t) => /rule found by asking/.test(t.decision || ''))),
  };
  writeJson(path.join(ROOT, 'evals', 'results', 'autonomy-refs.json'), refs);
  const f = path.join(ROOT, 'AUTONOMY.md');
  if (fs.existsSync(f)) {
    let s = fs.readFileSync(f, 'utf8');
    for (const [k, v] of Object.entries(refs)) s = s.replace(new RegExp(`<!-- ref:${k} -->[^<]*<!-- /ref -->`, 'g'), `<!-- ref:${k} -->${v}<!-- /ref -->`);
    fs.writeFileSync(f, s); console.log('updated AUTONOMY.md trace references');
  }
}
