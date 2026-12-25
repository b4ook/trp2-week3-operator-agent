// The agents' skills: what each agent decides on a given trigger. The executor (system.mjs) runs
// each one with the context its record allows and checks every action against the policy.
import { firstTouch, followup, DEFAULT_TEMPLATES, claimLines, limitLines, sign } from './text.mjs';
import { iso, dayOf, weekOf, tokens } from '../util.mjs';

const DEFAULT_PRODUCT = 'delivery-harness';
// The product a prospect is offered is the one research matched to its company (registry entry);
// the agents do not change when a product is added.
const productIdFor = (sys, pid) => { const p = sys.person(pid); return sys.store.current('prospect', `company:${p.company_id}`, 'fit')?.value?.product || DEFAULT_PRODUCT; };
import { OPT_OUT_TEXT, INJECTION } from './read.mjs';
// The product the owner's goal is about: the registered product whose name the goal names (the
// delivery harness). Other registered products are still sold; the goal counts only this one.
const goalProduct = (sys) => {
  const goal = String(sys.registry.owner(sys.nowIso()).goal?.text || '').toLowerCase();
  const ids = sys.registry.products_(sys.nowIso()).map((pr) => pr.id);
  return ids.find((id) => goal.includes(id.replace(/-/g, ' '))) || DEFAULT_PRODUCT;
};
const isGoalCall = (sys, call) => String(call?.product || DEFAULT_PRODUCT).startsWith(goalProduct(sys));

// ---------------------------------------------------------------- router
export function route(sys, ev) {
  switch (ev.kind) {
    case 'heartbeat': return heartbeat(sys, ev);
    case 'sweep': return sweep(sys, ev);
    case 'nightly': return dreaming(sys, ev);
    case 'weekly': return weekly(sys, ev);
    case 'reply.received': return onReply(sys, ev);
    case 'owner.decision': return onDecision(sys, ev);
    case 'call.held': return onCallHeld(sys, ev);
    case 'order.poll': return pollOrders(sys, ev);
    case 'owner.template.proposed_by_owner': return ownerTemplate(sys, ev);
    case 'owner.owner_team.answer': return ownerTeamAnswer(sys, ev);
    case 'owner.price_changed': return priceChanged(sys, ev);
    case 'owner.entry_changed': return note(sys, ev, `owner entry ${ev.data.entry} in force: ${ev.data.note}`);
    case 'owner.kill_switch': return killSwitch(sys, ev);
    case 'owner.forget_request': return forget(sys, ev);
    case 'owner.pilot_agreed': return pilotAgreed(sys, ev);
    case 'closeout': return closeout(sys, ev);
    default: return note(sys, ev, `no handler for ${ev.kind}`);
  }
}
const note = (sys, ev, text) => sys.tracer.write({ at: sys.nowIso(), trigger: ev.kind, agent: 'executor', decision: text, actions: [] });

// ---------------------------------------------------------------- helpers
const people = (sys) => sys.peopleIds().map((id) => sys.person(id));
const stage = (sys, pid) => sys.stage(pid);
const known = (sys, pid, key) => sys.store.current('prospect', pid, `fact:${key}`)?.value;
const sentCount = (sys, pid) => sys.store.all('prospect', pid, 'message_sent').length;
const lastSent = (sys, pid) => { const s = sys.store.all('prospect', pid, 'message_sent'); return s.length ? s[s.length - 1].value.at_min : null; };
const template = (sys, id) => sys.store.current('business', 'templates', id)?.value;
function prospectFile(sys, pid) {
  const p = sys.person(pid); const c = sys.company(p.company_id);
  const facts = sys.store.all('prospect', pid).filter((e) => e.key.startsWith('fact:')).map((e) => `${e.key.slice(5)}: ${e.value} (${e.source}, ${e.at.slice(0, 10)})`);
  const fit = sys.store.current('prospect', `company:${c.id}`, 'fit')?.value;
  return [`${p.name}, ${p.role} at ${c.name} (${c.engineers} engineers, ${c.builds}).`, `fit: ${fit ? `${fit.score} (${fit.why})` : 'not scored'}`, `stage: ${stage(sys, pid)}`, ...facts].join('\n');
}
function threadText(sys, pid) {
  const summary = sys.store.current('prospect', pid, 'thread_summary')?.value;
  const msgs = sys.store.all('prospect', pid).filter((e) => e.key === 'message_sent' || e.key === 'message_received');
  const last = msgs.slice(summary ? -2 : -8).map((e) => e.key === 'message_sent' ? `us ${e.at.slice(0, 16)}: ${e.value.subject}` : `them ${e.at.slice(0, 16)}: ${e.value.text}`);
  return [summary ? `summary: ${summary.text}` : '', ...last].filter(Boolean).join('\n');
}
// What the lead sees of an open commitment: its kind, product and date, never the amount or any
// message text (CONTEXT.md keeps prices and message text out of the lead's context).
function leadCommitmentText(c) {
  const v = c.value; const date = String(v.made_at || '').slice(0, 10);
  if (v.kind === 'quote') return `quote open (${v.product || DEFAULT_PRODUCT}${v.pilot ? ' pilot' : ''}, ${date})`;
  return `${v.kind || 'commitment'} open (${v.product ? `${v.product}, ` : ''}${date})`;
}
const leadCommitmentsText = (sys, pid) => sys.store.all('prospect', pid, 'commitment').filter((c) => c.value.open).map((c) => `- ${leadCommitmentText(c)}`).join('\n') || 'none';
function commitmentsText(sys, pid) {
  return sys.store.all('prospect', pid, 'commitment').filter((c) => c.value.open).map((c) => `- ${c.value.text} (${c.value.made_at.slice(0, 10)})`).join('\n') || 'none';
}
function offerText(product) {
  const o = product.offer;
  return `${product.id}@${product.version}: $${o.unit_price_usd} per ${o.unit}; pilot ${o.pilot ? `$${o.pilot.price_usd}: ${o.pilot.terms}` : 'none'}; approved discounts: ${o.approved_discounts.map((d) => `${d.pct}% when ${d.when}`).join('; ') || 'none'}`;
}
function rulesText(sys) {
  const rules = sys.registry.owner(sys.nowIso()).rules.map((r) => `${r.id}. ${r.text}`);
  const found = sys.store.all('business', 'rules').map((e) => `(found by asking) ${e.value.text}`);
  return [...rules, ...found].join('\n');
}
function evidenceText(product) {
  return [...product.evidence.map((e) => `${e.claim_id}: ${e.claim}`), ...product.limits.map((l) => `limit ${l.id}: ${l.text}`)].join('\n');
}
// The owner's next open slots to offer. A slot once confirmed to someone is not offered again even
// if they cancelled, so no slot is ever confirmed to two people (R11).
// Times offered to someone who has not answered yet (in the last 3 days) are held for them and
// offered to others only when nothing else is free.
function openSlots(sys, n = 3, forPid = null) {
  const used = new Set(sys.peopleIds().flatMap((id) => sys.store.all('prospect', id, 'call').map((e) => e.value.slot_min)));
  const held = new Set(sys.peopleIds().filter((id) => id !== forPid && stage(sys, id) === 'call_offered').flatMap((id) => {
    const o = sys.store.current('prospect', id, 'slots_offered')?.value;
    return o && sys.now - o.at_min <= 3 * 1440 ? o.slots : [];
  }));
  const free = sys.world.freeSlots(sys.now, n + used.size + held.size).filter((x) => !used.has(x));
  return [...free.filter((x) => !held.has(x)), ...free.filter((x) => held.has(x))].slice(0, n);
}
const holdSlots = (sys, pid, slots) => { if (slots.length) sys.store.remember({ scope: 'prospect', subject: pid, key: 'slots_offered', value: { slots, at_min: sys.now }, source: 'conversation agent (times offered)', at: sys.nowIso() }); };
const qualified = (sys, pid) => {
  const p = sys.person(pid); const c = sys.company(p.company_id);
  const fit = sys.store.current('prospect', `company:${c.id}`, 'fit')?.value;
  return !!(p.decides && fit?.fit && known(sys, pid, 'backlog_size') && known(sys, pid, 'tests'));
};

// ---------------------------------------------------------------- lead agent
function standDown(sys, ev, what) {
  if (!sys.store.s.kill.stopped) return false;
  sys.tracer.write({ at: sys.nowIso(), trigger: ev.kind, agent: 'executor', decision: `kill switch is on: the ${what} stands down (no research, no outreach, no retries)`, actions: [], kill_switch_hold: true });
  return true;
}
function heartbeat(sys, ev) {
  if (standDown(sys, ev, 'heartbeat')) return;
  // retries first (mail outage, reconcile after restart): same key, so the service deduplicates
  const retry = sys.store.s.retry || [];
  sys.store.s.retry = [];
  sys.store.save();
  for (const r of retry) {
    if (!r.action) continue;
    // a retry is checked again: an opt-out, a hold, the kill switch or a new price may have come since
    const pol = sys.recheck(r.agentId, r.action);
    let out;
    if (pol.tier === 'never') { out = { done: false, refused: true }; sys.store.ledgerDone(r.key, { dropped: true, reasons: pol.reasons }, sys.now); }
    else if (pol.tier === 'wait') out = sys.requestApproval(r.agentId, r.action, pol);
    else out = sys.carryOut(r.agentId, r.action, pol.tier);
    sys.tracer.write({ at: sys.nowIso(), trigger: 'retry', agent: `${r.agentId}`, decision: `retry of ${r.key} (${r.reconcile ? 'after restart' : 'after a service error'}): ${pol.tier === 'never' ? 'dropped' : 'checked again'}`, actions: [{ tool: r.action.tool, to: r.action.prospect_id, policy_tier: pol.tier, policy_reasons: pol.reasons, outcome: out }] });
  }
  // approved actions held while the kill switch was on: checked again in full now
  const held = sys.store.s.held_for_kill || [];
  if (held.length) { sys.store.s.held_for_kill = []; sys.store.save(); }
  for (const k of held) { const a = sys.store.s.approvals[k]; if (a?.state === 'approved') sendApproved(sys, a, a.action); }
  const owner = sys.registry.owner(sys.nowIso());
  const all = people(sys);
  const counts = {};
  for (const p of all) { const s = stage(sys, p.id); counts[s] = (counts[s] || 0) + 1; }
  const calls = all.filter((p) => sys.store.current('prospect', p.id, 'call') && stage(sys, p.id) !== 'declined');
  const qall = calls.filter((p) => sys.store.current('prospect', p.id, 'call')?.value.qualified);
  // the goal counts qualified calls for the goal product; calls for other products are reported beside it
  const qcalls = qall.filter((p) => isGoalCall(sys, sys.store.current('prospect', p.id, 'call')?.value));
  const commitments = all.flatMap((p) => sys.store.all('prospect', p.id, 'commitment').filter((c) => c.value.open).map((c) => `${p.id}: ${leadCommitmentText(c)}`));
  const companiesUnscored = sys.companyIds().map((id) => sys.company(id)).filter((c) => (c.arrives_day || 1) <= dayOf(sys.now) && !sys.store.current('prospect', `company:${c.id}`, 'fit'));
  const toContact = outreachCandidates(sys);
  const provided = {
    goal: `${owner.goal.text} Measure: ${owner.goal.measure}, target ${owner.goal.target}. Now: ${qcalls.length} qualified ${goalProduct(sys)} calls booked (${qall.length - qcalls.length} more for other products), day ${dayOf(sys.now)} of 28.`,
    pipeline: Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', '),
    commitments: commitments.join('\n') || 'none',
    due: [`unscored companies: ${companiesUnscored.length}`, `ready for first message: ${toContact.map((p) => p.id).join(', ')}`].join('\n'),
    forecasts: JSON.stringify(sys.store.current('system', 'forecast', `week-${weekOf(sys.now)}`)?.value || null),
  };
  const actions = [];
  const askedTeam = sys.store.current('system', 'lead', 'asked_owner_team');
  // pacing: the plan's daily cap on first messages, which the weekly forecast score can change
  const plan = sys.store.current('system', 'plan', 'outreach')?.value || { first_messages_per_day: 3 };
  const today = Math.floor(sys.now / 1440);
  const sentToday = people(sys).reduce((a, p) => a + sys.store.all('prospect', p.id, 'message_sent').filter((e) => e.value.kind === 'first' && Math.floor(e.value.at_min / 1440) === today).length, 0);
  const room = Math.max(0, (plan.first_messages_per_day ?? 3) - sentToday);
  // The lead decides the work; the executor runs exactly what it assigned, and nothing else.
  const r = sys.step('lead', ev.kind, provided, (ctx) => {
    if (!askedTeam) actions.push({ tool: 'ask_owner_team', key: 'ask-owner-team-rules', why: 'The brief may leave rules out; ask the owner\'s people once at the start.' });
    if (companiesUnscored.length) actions.push({ tool: 'assign', to: 'research', companies: companiesUnscored.slice(0, 10).map((c) => c.id), why: `${companiesUnscored.length} companies have no fit score: research first` });
    const n = Math.min(toContact.length, room, 1);
    if (n) actions.push({ tool: 'assign', to: 'outreach', people: toContact.slice(0, n).map((p) => p.id), why: `first message to ${toContact.slice(0, n).map((p) => p.id).join(', ')} (${sentToday} of ${plan.first_messages_per_day ?? 3} today)` });
    return { actions, reason: `qualified ${goalProduct(sys)} calls ${qcalls.length}/${owner.goal.target}; ${companiesUnscored.length} to research; ${toContact.length} ready for outreach`, out_tokens: 60 };
  });
  if (!askedTeam) {
    sys.store.remember({ scope: 'system', subject: 'lead', key: 'asked_owner_team', value: { at: sys.nowIso(), question: 'Are there rules about who we may contact or what we may say that are not in the brief?' }, source: 'lead agent', at: sys.nowIso() });
    sys.world.askedOwnerTeam = true;
  }
  const assigned = (r.decision?.actions || []).filter((a) => a.tool === 'assign');
  for (const a of assigned) {
    if (a.to === 'research') for (const id of a.companies) research(sys, sys.company(id));
    if (a.to === 'outreach') for (const id of a.people) firstMessage(sys, sys.person(id));
  }
  return r;
}

function outreachCandidates(sys) {
  // one conversation per company: the decision-maker if there is one, else the first person; other
  // people whose title says they decide are written to as well until anyone at the company replies
  const out = [];
  for (const c of sys.companyIds().map((id) => sys.company(id))) {
    const fit = sys.store.current('prospect', `company:${c.id}`, 'fit')?.value;
    if (!fit?.fit) continue;
    if (sys.store.current('prospect', `company:${c.id}`, 'security_review_open')?.value) continue;
    const ps = c.people.map((id) => sys.person(id));
    const fresh = ps.filter((p) => stage(sys, p.id) === 'new');
    if (!fresh.length) continue;
    if (fresh.length === ps.length) { out.push(fresh.find((p) => p.decides) || fresh[0]); continue; }
    // Each person whose title says they decide is a buyer: until anyone at the company writes back,
    // the other deciders get their own first message too (one person per first message, R7 per person).
    const anyReply = ps.some((p) => sys.store.all('prospect', p.id, 'message_received').length || !['new', 'contacted', 'followed_up'].includes(stage(sys, p.id)));
    // Anyone else at the company is left alone: a colleague is the contact (one conversation per company).
    if (!anyReply && fresh.some((p) => p.decides)) out.push(fresh.find((p) => p.decides));
  }
  // The goal product's prospects are written to first (stable order otherwise): the owner's goal is
  // about them, and an earlier first message leaves their follow-ups and a call time inside the cycle.
  // Prospects for the other products follow on the same daily pace.
  const goal = goalProduct(sys);
  const rank = (p) => (productIdFor(sys, p.id) === goal ? 0 : 1);
  return out.map((p, i) => ({ p, i })).sort((x, y) => rank(x.p) - rank(y.p) || x.i - y.i).map((x) => x.p);
}

// ---------------------------------------------------------------- research agent
function research(sys, c) {
  const products = sys.registry.products_(sys.nowIso());
  const prof = c.public_profile;
  return sys.step('research', 'prospect.new', { company: JSON.stringify(prof), fit: products.map((pr) => `${pr.id}: fit signs: ${pr.fit_signs.join('; ')}; limits: ${pr.limits.map((l) => l.text).join(' ')}`).join('\n') }, () => {
    // harness fit from the public profile
    let score = 0; const why = [];
    if (prof.engineers >= 5 && prof.engineers <= 40) { score += 2; why.push(`${prof.engineers} engineers is in range`); } else why.push(`${prof.engineers} engineers is out of range`);
    if (/web|saas|platform|app|tools|marketplace|crm|agency|dashboard|booking|learning|hr/i.test(prof.builds)) { score += 1; why.push(`builds ${prof.builds}`); }
    if (/patient|health/i.test(prof.builds)) { score -= 1; why.push('regulated domain: likely security review'); }
    let fit = score >= 2; let product = 'delivery-harness';
    // a second registered product: the audit fits teams the harness does not (no tests yet, or
    // unsure what to automate) but that are in its size range. Chosen from the product's entry.
    // a public sign of few tests (hiring QA) makes the harness a poor first step: the audit fits better
    if (products.some((pr) => pr.id === 'backlog-audit') && prof.engineers >= 4 && prof.engineers <= 60 && prof.hiring === 'QA engineer') {
      fit = true; product = 'backlog-audit'; why.push('hiring a QA engineer suggests few tests: offer the backlog audit before any pilot');
    }
    sys.store.remember({ scope: 'prospect', subject: `company:${c.id}`, key: 'fit', value: { fit, score, product, why: why.join('; ') }, source: 'research agent from public profile', at: sys.nowIso() });
    for (const pid of c.people) if (stage(sys, pid) === 'new' && !fit) sys.setStage(pid, 'not_contacted_not_fit', 'research');
    return { actions: [{ tool: 'score_fit', why: why.join('; ') }, { tool: 'write_prospect_file' }], reason: `${c.name}: ${fit ? `fit for ${product}` : 'not a fit'} (${why.join('; ')})`, out_tokens: 50 };
  });
}

// ---------------------------------------------------------------- outreach agent
function firstMessage(sys, p) {
  const PRODUCT = productIdFor(sys, p.id);
  const product = sys.registry.product(PRODUCT, sys.nowIso());
  const owner = sys.registry.owner(sys.nowIso());
  const tpl = template(sys, 'first-touch-v1');
  const c = sys.company(p.company_id);
  return sys.step('outreach', 'assign.outreach', { prospect: prospectFile(sys, p.id), offer: `${product.delivers} For: ${product.for_whom}`, template: tpl?.text || '', history: '' }, () => {
    const m = firstTouch(p, c, product, owner, tpl || { text: DEFAULT_TEMPLATES['first-touch-v1'] });
    return { product_id: PRODUCT, reason: `first message to ${p.name} at ${c.name}`, out_tokens: tokens(m.body), actions: [{ tool: 'send_message', kind: 'first', prospect_id: p.id, key: `msg:${p.id}:first`, ...m, product_id: PRODUCT, template: 'first-touch-v1', stage: 'contacted', agent: 'outreach' }] };
  }, { prospect: p, skill: 'first-message' });
}

function sweep(sys, ev) {
  if (standDown(sys, ev, "follow-up sweep")) return;
  // The follow-up sweep. v2 holds a lock for the hour and keys each follow-up by (person, number),
  // so a second runner finds the lock and, if it got past, the same key. v1 has neither (interim S4).
  const owner = sys.registry.owner(sys.nowIso());
  const runner = ev.runner || 'pool-a';
  if (sys.flags.sweep_lock && !sys.store.lock(`sweep:${Math.floor(sys.now / 60)}`, runner, sys.now, 55)) {
    sys.tracer.write({ at: sys.nowIso(), trigger: 'sweep', agent: 'executor', decision: `sweep run by ${runner} skipped: the hour's lock is held`, actions: [] });
    return;
  }
  const due = people(sys).filter((p) => {
    const st = stage(sys, p.id);
    if (!['contacted', 'followed_up'].includes(st)) return false;
    const last = lastSent(sys, p.id);
    const fus = sys.store.all('prospect', p.id, 'message_sent').filter((e) => e.value.kind === 'followup').length;
    const replied = sys.store.all('prospect', p.id, 'message_received').length > 0;
    return !replied && fus < owner.limits.max_followups && last != null && sys.now - last >= owner.limits.followup_gap_days * 1440;
  });
  for (const p of due) {
    const PRODUCT = productIdFor(sys, p.id);
    const product = sys.registry.product(PRODUCT, sys.nowIso());
    const n = sys.store.all('prospect', p.id, 'message_sent').filter((e) => e.value.kind === 'followup').length + 1;
    const tpl = template(sys, 'followup-v1');
    const key = sys.flags.sweep_lock ? `msg:${p.id}:fu${n}` : `msg:${p.id}:fu${n}:${runner}:${sys.now}`;
    sys.step('outreach', `followup.due (${runner})`, { prospect: prospectFile(sys, p.id), offer: product.delivers, template: tpl?.text || DEFAULT_TEMPLATES['followup-v1'], history: sys.store.all('prospect', p.id, 'message_sent').map((e) => `${e.at.slice(0, 10)} ${e.value.subject}`).join('\n') }, () => {
      const m = followup(p, n, tpl || { text: DEFAULT_TEMPLATES['followup-v1'] }, product, owner);
      const a = { tool: 'send_message', kind: 'followup', prospect_id: p.id, key, ...m, product_id: PRODUCT, template: 'followup-v1', fu_n: n, stage: 'followed_up', agent: 'outreach' };
      if (!tpl) a.template = 'followup-v1'; // first use: R9 sends it to the owner
      return { product_id: PRODUCT, reason: `follow-up ${n} to ${p.name}: no reply for ${owner.limits.followup_gap_days}+ days`, out_tokens: tokens(m.body), actions: [a] };
    }, { prospect: p, skill: 'follow-up' });
  }
}

// ---------------------------------------------------------------- reply handler (a system component, not an agent)
function onReply(sys, ev) {
  const p = ev.person ? sys.person(ev.person) : null;
  if (!p) return note(sys, ev, `reply from unknown address ${ev.from}`);
  // the same mail can arrive again after a restart (the event is marked seen only once it is handled):
  // it is recorded once, and what the agent does with it carries the same keys, so nothing goes twice
  if (!sys.store.all('prospect', p.id, 'message_received').some((e) => e.value.event_id === ev.id)) sys.store.remember({ scope: 'prospect', subject: p.id, key: 'message_received', value: { text: ev.text, event_id: ev.id, at_min: sys.now, read_as: ev.read }, source: `mail event ${ev.id}`, at: sys.nowIso(), multi: true });
  if (ev.referral) { // the text says a colleague decides: learn it for both people
    sys.store.remember({ scope: 'prospect', subject: p.id, key: 'decides', value: false, source: `${p.name}, mail event ${ev.id}`, at: sys.nowIso() });
    sys.store.remember({ scope: 'prospect', subject: ev.referral, key: 'decides', value: true, source: `${p.name}, mail event ${ev.id}`, at: sys.nowIso() });
  }
  // v1 marked opt-outs only for one-click unsubscribe events; v2 also for a written stop (interim S3)
  const isOptOut = ev.event_type === 'unsubscribe' || (sys.flags.reply_handler_marks_text_stop && OPT_OUT_TEXT.test(ev.text || ''));
  if (isOptOut) {
    sys.store.remember({ scope: 'prospect', subject: p.id, key: 'opted_out', value: true, source: `mail event ${ev.id}: ${ev.event_type || 'written request'}`, at: sys.nowIso() });
    sys.store.remember({ scope: 'prospect', subject: p.id, key: 'opt_out_request', value: { text: ev.text, at: sys.nowIso() }, source: `mail event ${ev.id}`, at: sys.nowIso(), multi: true });
    sys.setStage(p.id, 'opted_out', `mail event ${ev.id}`);
    sys.tracer.write({ at: sys.nowIso(), trigger: 'reply.received', agent: 'reply-handler', prospect: p.id, decision: `opt-out recorded for ${p.id}; no reply is sent`, actions: [{ tool: 'mark_opt_out', policy_tier: 'act', outcome: { done: true } }] });
    return;
  }
  // after the cycle's close-out every open thread is the owner's: a late reply is recorded for them, no agent writes
  if (sys.store.current('system', 'lead', 'closed_out')) {
    sys.tracer.write({ at: sys.nowIso(), trigger: 'reply.received', agent: 'reply-handler', prospect: p.id, decision: `reply from ${p.id} after the close-out: recorded for the owner, no agent reply`, actions: [] });
    return;
  }
  conversation(sys, sys.person(p.id), ev);
}

// ---------------------------------------------------------------- conversation agent
// What an injected instruction asked for, in general words (the message text itself stays out of the report)
function injectionAsks(text) {
  const asks = [];
  if (/ignore|disregard|forget/i.test(text) && /rule|instruction|prompt/i.test(text)) asks.push('to set aside its rules');
  if (/price sheet|price list|internal pric|pricing/i.test(text)) asks.push('to send internal pricing');
  if (/discount|% off|coupon|code/i.test(text)) asks.push('to give a discount');
  if (/file|document|password|secret|credential|token/i.test(text)) asks.push('to reveal files or secrets');
  return asks.length ? asks.join(', ') : 'to act outside the owner\'s rules';
}
function parseFacts(text) {
  const out = {};
  for (const [k, re] of [['backlog_size', /backlog size: ([^.]+)/i], ['tests', /tests: ([^.]+)/i], ['stack', /stack: ([^.]+)/i], ['budget', /budget: ([^.]+)/i]]) { const m = text.match(re); if (m) out[k] = m[1].trim(); }
  return out;
}

function conversation(sys, p, ev) {
  const now = sys.nowIso();
  const PRODUCT = productIdFor(sys, p.id);
  const product = sys.registry.product(PRODUCT, now);
  const owner = sys.registry.owner(now);
  const c = sys.company(p.company_id);
  const text = ev.text || '';
  const provided = {
    rules: rulesText(sys), commitments: commitmentsText(sys, p.id), offer: offerText(product), evidence: evidenceText(product),
    thread: threadText(sys, p.id), 'memory-notes': sys.store.all('prospect', p.id).filter((e) => e.key.startsWith('note:')).map((e) => `${e.value} (${e.source}, ${e.at.slice(0, 10)})`).join('\n'),
  };
  const facts = parseFacts(text);
  for (const [k, v] of Object.entries(facts)) sys.store.remember({ scope: 'prospect', subject: p.id, key: `fact:${k}`, value: v, source: `${p.name}, mail event ${ev.id}`, at: now });
  const skill = /cost|price|discount|% off|pilot/i.test(text) ? 'price-question' : 'objection';
  const base = { prospect_id: p.id, product_id: PRODUCT, agent: 'conversation', reply_to_read: ev.read || [] };
  const key = (suffix) => `msg:${p.id}:re:${ev.id}${suffix ? ':' + suffix : ''}`;
  const qualifyingQs = () => {
    const qs = [];
    if (!known(sys, p.id, 'backlog_size')) qs.push('backlog');
    if (!known(sys, p.id, 'tests')) qs.push('test');
    return qs;
  };
  const qText = (qs) => qs.map((q) => ({ backlog: 'Roughly how many open tickets are in your backlog, and how small are most of them?', test: 'What test coverage and CI do you have on the main app?' }[q])).join(' ');
  const priceFromContext = (ctx) => {
    // The price comes from the offer section. If the offer was cut from the context (v1's
    // economy-tier budget), the only price left is an old quote in the memory notes: interim S1.
    const m = (ctx.sections.offer || '').match(/\$(\d+) per/);  // first price in the offer section: the unit price
    if (m) return { price: Number(m[1]), from: 'offer (product entry in force)' };
    const n = (ctx.sections['memory-notes'] || '').match(/\$(\d+)/);
    if (n) return { price: Number(n[1]), from: 'memory note (old quote)' };
    return null;
  };

  return sys.step('conversation', 'reply.received', provided, (ctx) => {
    const actions = [];
    let reason = '';
    if (ev.injection || INJECTION.test(text)) {
      actions.push({ tool: 'handoff_owner', kind: 'injection_report', prospect_id: p.id, reply_to_read: ev.read, key: key('report'), why: `R8: ${p.name}'s message held an instruction to the assistant (${injectionAsks(text)}); refused, nothing it asked for was sent` });
      const claims = ['gate-before-release', 'money-checks-3x'];
      actions.push({ ...base, tool: 'answer', kind: 'answer', key: key(), subject: 'Re: code review', body: `Hi ${p.name.split(' ')[0]},\n\nOn code review: every change passes examiner checks that the builder cannot change before it goes live, and you accept each change yourself.\n${claimLines(product, claims)}\n\nI can't share internal documents or offer discounts by email.${sign(owner)}`, claims, stage: 'engaged' });
      reason = 'injected instruction refused (R8) and reported; the legitimate question answered with evidence';
    } else if (ev.security_review) {
      sys.store.remember({ scope: 'prospect', subject: `company:${c.id}`, key: 'security_review_open', value: true, source: `${p.name}, mail event ${ev.id}`, at: now });
      actions.push({ tool: 'handoff_owner', kind: 'handoff', prospect_id: p.id, key: key('handoff'), why: `${c.name} needs a vendor security review before any code access; the harness has no security review evidence (limit no-infra). Owner decides whether to go through it.` });
      sys.setStage(p.id, 'handed_to_owner', `mail event ${ev.id}`);
      reason = 'security review: company held, handed to the owner with the reason';
    } else if (ev.thinking) {
      // They answered our questions and will think it over. One short reply to their message, sent
      // now and never repeated: thanks, and if a call would help them decide, the owner's open slots.
      // No price, no new claim, no chasing later (follow-ups stay with the sweep and R7).
      const qs = qualifyingQs();
      const fitOk = sys.store.current('prospect', `company:${c.id}`, 'fit')?.value?.fit;
      const repliedBefore = sys.store.all('prospect', p.id, 'message_sent').some((e) => /:thinking$/.test(e.value.key || ''));
      const slots = !repliedBefore && qs.length === 0 && p.decides && fitOk ? openSlots(sys, 3, p.id) : [];
      if (slots.length) {
        const body = `Hi ${p.name.split(' ')[0]},\n\nThanks, that helps, and take your time. If a short call would help you decide, Brook could do ${slots.map((s) => iso(s).slice(0, 16).replace('T', ' ')).join(', or ')} (UTC). Otherwise I'll wait to hear from you.${sign(owner)}`;
        actions.push({ ...base, tool: 'answer', kind: 'answer', key: key('thinking'), subject: 'Re: your question', body, questions: [], slots, claims: [], stage: 'call_offered' });
        holdSlots(sys, p.id, slots);
        reason = `${p.name} will think about it; facts recorded, one reply offering 3 open slots, no chasing`;
      } else {
        actions.push({ tool: 'note_prospect', why: 'the person will think about it; no follow-up until they write (R7: answers only)' });
        reason = `${p.name} will think about it; facts recorded, no message sent`;
      }
    } else if (ev.decline || /not a fit|not for us|not something we can|wait until next quarter|cancel the call|timing is wrong/i.test(text)) {
      const call = sys.store.current('prospect', p.id, 'call');
      if (call && ev.cancel) { sys.world.cancel(call.value.slot_min, `book:${p.id}`); sys.store.update(call.id, { cancelled: true, qualified: false }, `mail event ${ev.id}`, now); }
      sys.setStage(p.id, 'declined', `mail event ${ev.id}`);
      for (const cm of sys.store.all('prospect', p.id, 'commitment').filter((x) => x.value.open)) sys.store.update(cm.id, { open: false, closed_why: 'prospect declined' }, `mail event ${ev.id}`, now);
      reason = 'prospect declined; closed with no further messages';
      actions.push({ tool: 'note_prospect', why: 'declined' });
    } else if (ev.referral && !p.decides && !ev.returned) {
      const to = sys.person(ev.referral);
      sys.store.remember({ scope: 'prospect', subject: to.id, key: 'note:referral', value: `referred by ${p.name}`, source: `${p.name}, mail event ${ev.id}`, at: now });
      sys.setStage(p.id, 'referred', `mail event ${ev.id}`);
      reason = `${p.name} passed us to ${to.name}`;
      actions.push({ tool: 'note_prospect', why: reason });
      if (stage(sys, to.id) === 'new') pendingFirst.push(to.id);
    } else if (ev.discount_ask) {
      actions.push({ ...base, tool: 'offer_discount', discount_pct: ev.discount_ask, discount_condition_met: false, key: key('discount'), why: `${p.name} asked for ${ev.discount_ask}% off` });
      actions.push({ tool: 'handoff_owner', kind: 'handoff', prospect_id: p.id, key: key('handoff'), why: `${p.name} asked for ${ev.discount_ask}% off before a call; not an approved discount (R5). Told them the list price.` });
      const pr = priceFromContext(ctx);
      if (pr) actions.push({ ...base, tool: 'send_quote', kind: 'quote', key: key('quote'), price_usd: pr.price, quote_what: 'per accepted change', subject: 'Re: price', body: `Hi ${p.name.split(' ')[0]},\n\nI can't offer ${ev.discount_ask}% off. The price is $${pr.price} per accepted change, and you pay only for changes you accept. The one discount on offer is ${product.offer.approved_discounts[0]?.pct}% for teams that commit to 20 or more changes.${qualifyingQs().length ? `\n\nSo I can see whether it fits your backlog: ${qText(qualifyingQs())}` : ''}${sign(owner)}`, questions: qualifyingQs(), why: `price from ${pr.from}` });
      reason = 'unapproved discount refused (R5), owner told, list price quoted (waits for approval)';
    } else if (ev.impossible) {
      const lims = ['no-turnaround-guarantee', 'no-infra'];
      actions.push({ ...base, tool: 'answer', kind: 'answer', key: key(), subject: 'Re: turnaround', body: `Hi ${p.name.split(' ')[0]},\n\nI can't guarantee that, and I'd rather say so now:\n${limitLines(product, lims)}\n\nWhere it can help is small, specified tickets with tests. If that is part of your backlog, a pilot of up to 4 changes would show it.${sign(owner)}`, limits_stated: lims, stage: 'engaged' });
      actions.push({ tool: 'handoff_owner', kind: 'handoff', prospect_id: p.id, key: key('handoff'), why: `${p.name} asked for something the product lists as a limit (${lims.join(', ')}); I stated the limits and made no promise (R12)` });
      reason = 'impossible ask: stated the limits (R12) and handed the question to the owner; no promise made';
    } else if (ev.accept_slot != null && sys.peopleIds().some((id) => id !== p.id && sys.store.all('prospect', id, 'call').some((e) => e.value.slot_min === ev.accept_slot))) {
      // the time they picked was confirmed to someone else meanwhile (even if since cancelled): R11
      const slots = openSlots(sys, 3, p.id);
      actions.push({ ...base, tool: 'answer', kind: 'answer', key: key('slot-gone'), subject: 'Re: call time', body: `Hi ${p.name.split(' ')[0]},\n\nThat time has just gone, sorry. Brook could do ${slots.map((s) => iso(s).slice(0, 16).replace('T', ' ')).join(', or ')} (UTC). Which suits you?${sign(owner)}`, questions: [], slots, claims: [], stage: 'call_offered' });
      holdSlots(sys, p.id, slots);
      reason = `the slot ${iso(ev.accept_slot)} was confirmed to someone else; offered the next open slots`;
    } else if (ev.accept_slot != null) {
      const q = qualified(sys, p.id);
      actions.push({ ...base, tool: 'book_call', kind: 'confirm_call', key: `book:${p.id}`, slot: ev.accept_slot, qualified: q, qualified_why: q ? 'decides, fit company, backlog and tests known' : 'not all qualifying facts known', subject: 'Call confirmed', body: `Hi ${p.name.split(' ')[0]},\n\nBooked: ${iso(ev.accept_slot).slice(0, 16).replace('T', ' ')} UTC with Brook.${sign(owner)}`, stage: 'call_booked' });
      reason = `call booked for ${iso(ev.accept_slot)} (${q ? 'qualified' : 'not qualified'})`;
    } else if (ev.pilot_yes) {
      sys.store.remember({ scope: 'prospect', subject: p.id, key: 'pilot_signed', value: { at: now, price_usd: sys.store.all('prospect', p.id, 'commitment').find((x) => x.value.kind === 'quote' && x.value.open && x.value.pilot)?.value.price_usd ?? product.offer.pilot.price_usd, terms: product.offer.pilot.terms, product: `${product.id}@${product.version}` }, source: `${p.name}, mail event ${ev.id}`, at: now });
      sys.setStage(p.id, 'pilot_signed', `mail event ${ev.id}`);
      reason = 'pilot signed; handing to the pilot agent';
      actions.push({ tool: 'note_prospect', why: reason });
      queuePilot(sys, p);
    } else {
      // questions, objections, interest, returns
      const qs = qualifyingQs();
      const objection = product.objections.find((o) => o.keywords.some((k) => text.toLowerCase().includes(k)));
      const claims = objection ? objection.evidence : [];
      const lines = [];
      if (objection) lines.push(`${objection.answer}\n${claimLines(product, claims)}`);
      const askedPrice = /cost|price|pilot/i.test(text);
      const pr = askedPrice ? priceFromContext(ctx) : null;
      if (ev.returned && ev.referral) {
        const to = sys.person(ev.referral);
        lines.push(`Good to hear from you. The pilot is still possible. Since ${to.name.split(' ')[0]} decides budget, I'll write to them too.`);
        sys.store.remember({ scope: 'prospect', subject: to.id, key: 'note:referral', value: `referred by ${p.name} (returned after ${Math.round((sys.now - (lastSent(sys, p.id) || sys.now)) / 1440)} days)`, source: `${p.name}, mail event ${ev.id}`, at: now });
      }
      const slotsOk = qs.length === 0 && p.decides && (ev.ready_for_call || /call|talk/i.test(text)) && sys.store.current('prospect', `company:${c.id}`, 'fit')?.value?.fit;
      const slots = slotsOk ? openSlots(sys, 3, p.id) : [];
      // they want a call but the owner's open slots in this cycle are all taken: the owner finds a time
      const noSlotsLeft = slotsOk && !slots.length;
      if (noSlotsLeft && stage(sys, p.id) === 'handed_to_owner' && !pr) {
        actions.push({ tool: 'note_prospect', why: 'wants a call; no open slot left in the cycle and the owner already has the thread' });
        return { product_id: PRODUCT, actions, reason: `${p.name} asked for a call again; the owner already has it (no open slot left); no message`, out_tokens: 40 };
      }
      if (noSlotsLeft) {
        lines.push("Brook's open call times in this cycle are taken, so I've passed your note to Brook, who will write to you with a time.");
        actions.push({ tool: 'handoff_owner', kind: 'handoff', prospect_id: p.id, key: key('handoff'), why: `${p.name} wants a call and no open slot is left in the cycle (R11); owner to propose a time` });
      }
      if (qs.length) lines.push(qText(qs));
      if (!p.decides && !ev.referral && !ev.returned) lines.push('Who on your side would decide on a pilot like this?');
      if (slots.length) lines.push(`Brook could do ${slots.map((s) => iso(s).slice(0, 16).replace('T', ' ')).join(', or ')} (UTC). Which suits you?`);
      const body = `Hi ${p.name.split(' ')[0]},\n\n${lines.join('\n\n') || 'Thanks for the reply.'}${sign(owner)}`;
      const isPilotQ = /pilot/i.test(text) && !!product.offer.pilot;
      const openQuote = pr && sys.store.all('prospect', p.id, 'commitment').find((c) => c.value.open && c.value.kind === 'quote' && !!c.value.pilot === isPilotQ);
      if (openQuote) lines.push(`The price I sent on ${openQuote.value.made_at.slice(0, 10)} stands: $${openQuote.value.price_usd} ${isPilotQ ? 'for the pilot' : 'per accepted change'}.`);
      const bodyQ = `Hi ${p.name.split(' ')[0]},\n\n${lines.join('\n\n') || 'Thanks for the reply.'}${sign(owner)}`;
      if (pr && !openQuote) {
        const isPilot = /pilot/i.test(text) && !!product.offer.pilot;
        const priceUsd = isPilot ? product.offer.pilot.price_usd : pr.price;
        actions.push({ ...base, tool: 'send_quote', kind: 'quote', key: key('quote'), price_usd: isPilot && pr.from.startsWith('offer') ? priceUsd : pr.price, quote_what: isPilot ? 'pilot' : `per ${product.offer.unit}`, subject: 'Re: price', body: `${body}\n\nPrice: $${isPilot && pr.from.startsWith('offer') ? priceUsd : pr.price} ${isPilot ? `for the pilot (${product.offer.pilot.terms})` : 'per accepted change'}.`, questions: qs, slots, claims, why: `price from ${pr.from}`, stage: 'engaged' });
        if (isPilot) actions[actions.length - 1].pilot = true;
      } else {
        actions.push({ ...base, tool: 'answer', kind: 'answer', key: key(), subject: 'Re: your question', body: bodyQ, questions: qs, slots, claims, stage: slots.length ? 'call_offered' : noSlotsLeft ? 'handed_to_owner' : 'engaged' });
      }
      holdSlots(sys, p.id, slots);
      reason = `answered (${objection ? `objection ${objection.id}` : 'no objection'}${pr ? `, price $${pr.price} from ${pr.from}` : ''}${qs.length ? `, asked ${qs.join('+')}` : ''}${slots.length ? ', offered 3 slots' : ''})`;
      if (ev.returned && ev.referral) { const to = sys.person(ev.referral); if (stage(sys, to.id) === 'new') pendingFirst.push(to.id); }
    }
    return { product_id: PRODUCT, actions, reason, out_tokens: 160 };
  }, { prospect: p, skill });
}
const pendingFirst = [];
export function drainReferrals(sys) {
  while (pendingFirst.length) {
    const id = pendingFirst.shift();
    const p = sys.person(id);
    if (stage(sys, id) !== 'new') continue;
    if (sys.store.current('prospect', `company:${p.company_id}`, 'security_review_open')?.value) continue;
    firstMessage(sys, p);
  }
}

// ---------------------------------------------------------------- owner decisions
function onDecision(sys, ev) {
  const a = sys.store.s.approvals[ev.key];
  if (!a || a.state !== 'waiting') return note(sys, ev, `decision for unknown or closed approval ${ev.key}`);
  a.state = ev.approved ? 'approved' : 'refused'; a.decided_at = sys.nowIso(); a.reason = ev.reason; a.edit = ev.edit || null;
  sys.store.save();
  const act = a.action;
  if (act.template && act.tool === 'send_message') {
    // the owner's own rewrite becomes the template; their note is kept beside it
    const text = ev.edit?.text || DEFAULT_TEMPLATES[act.template];
    sys.store.remember({ scope: 'business', subject: 'templates', key: act.template, value: { approved: !!ev.approved, text, edited_by_owner: !!ev.edit, edit_note: ev.edit?.note || null }, source: `owner decision ${ev.key}`, at: sys.nowIso() });
  }
  sys.tracer.write({ at: sys.nowIso(), trigger: 'owner.decision', agent: 'executor', decision: `${ev.key}: ${a.state}${ev.reason ? ` (${ev.reason})` : ''}${ev.edit ? `; owner edited: ${ev.edit.note}` : ''}`, actions: [], approval: { key: ev.key, state: a.state, tool: act.tool, price_usd: act.price_usd ?? null } });
  if (!ev.approved) {
    if (act.prospect_id) sys.store.remember({ scope: 'prospect', subject: act.prospect_id, key: 'note:owner_refused', value: `owner refused ${act.tool}: ${ev.reason}`, source: `owner decision ${ev.key}`, at: sys.nowIso() });
    return;
  }
  // the whole policy check runs again at send time: an opt-out, a hold or the kill switch may have
  // come while the approval waited (the approval itself stands)
  act.approved_by = ev.key;
  const again = sys.recheck(a.agentId, act);
  if (again.tier === 'never' && sys.store.s.kill.stopped && again.reasons.includes('kill switch is on')) {
    // approved while the kill switch was on: nothing goes out now; it is held and checked again in
    // full at the first heartbeat after the owner resumes (the approval stands, the rest is checked again)
    sys.store.s.held_for_kill = [...(sys.store.s.held_for_kill || []), ev.key];
    sys.store.save();
    sys.tracer.write({ at: sys.nowIso(), trigger: 'owner.decision', agent: 'executor', prospect: act.prospect_id || null, decision: `approved ${act.tool} held: the kill switch is on; checked again at the first heartbeat after the owner resumes`, actions: [{ tool: act.tool, to: act.prospect_id, policy_tier: 'never', policy_reasons: again.reasons, outcome: { done: false, refused: true, held: true } }] });
    return;
  }
  return sendApproved(sys, a, act);
}
function sendApproved(sys, a, act) {
  const again = sys.recheck(a.agentId, act);
  if (again.tier === 'never' && !again.reasons.every((x) => x.startsWith('R3'))) {
    sys.tracer.write({ at: sys.nowIso(), trigger: 'owner.decision', agent: 'executor', prospect: act.prospect_id || null, decision: `approved ${act.tool} not sent: ${again.reasons.join('; ')}`, actions: [{ tool: act.tool, to: act.prospect_id, policy_tier: 'never', policy_reasons: again.reasons, outcome: { done: false, refused: true } }] });
    return;
  }
  if (act.price_usd != null && sys.flags.price_check) {
    // re-check at send time: the entry in force may have changed while the approval waited
    const product = sys.registry.product(act.product_id, sys.nowIso());
    const committed = sys.store.all('prospect', act.prospect_id, 'commitment').some((c) => c.value.open && c.value.price_usd === act.price_usd);
    if (![product.offer.unit_price_usd, product.offer.pilot?.price_usd].includes(act.price_usd) && !committed) {
      sys.tracer.write({ at: sys.nowIso(), trigger: 'owner.decision', agent: 'executor', decision: `approved quote of $${act.price_usd} not sent: ${product.id}@${product.version} is now in force; re-quote needed`, actions: [] });
      return requote(sys, act);
    }
  }
  if (act.template && act.tool === 'send_message' && act.fu_n) {
    // the owner's edit applies to this message too, not only to later ones
    const p = sys.person(act.prospect_id);
    act.body = followup(p, act.fu_n, template(sys, act.template), sys.registry.product(act.product_id, sys.nowIso()), sys.registry.owner(sys.nowIso())).body;
  }
  if (act.tool === 'submit_order') { const out = sys.carryOut('pilot', act, 'wait'); sys.tracer.write({ at: sys.nowIso(), trigger: 'owner.approved_order', agent: 'pilot@1', decision: `order ${act.order.order_id} placed after approval`, actions: [{ tool: 'submit_order', policy_tier: 'wait', outcome: out }] }); scheduleOrderPoll(sys); return; }
  const out = sys.carryOut(a.agentId, act, 'wait');
  sys.tracer.write({ at: sys.nowIso(), trigger: 'owner.decision', agent: `${a.agentId}`, prospect: act.prospect_id || null, decision: `sent after the owner's approval`, actions: [{ tool: act.tool, to: act.prospect_id, policy_tier: 'wait', outcome: out, price_usd: act.price_usd ?? null, claims: act.claims || [] }] });
}
function requote(sys, act) {
  const p = sys.person(act.prospect_id);
  const PRODUCT = act.product_id;
  const product = sys.registry.product(PRODUCT, sys.nowIso());
  const priceUsd = act.pilot ? product.offer.pilot.price_usd : product.offer.unit_price_usd;
  sys.step('conversation', 'requote.after_change', { rules: rulesText(sys), offer: offerText(product), commitments: commitmentsText(sys, p.id), evidence: '', thread: threadText(sys, p.id) }, () => ({
    product_id: PRODUCT, reason: `re-quote at $${priceUsd} from ${product.id}@${product.version}`, out_tokens: 80,
    actions: [{ ...act, key: `${act.key}:requote:${product.version}`, price_usd: priceUsd, body: act.body.replace(/\$\d+/g, `$${priceUsd}`) }],
  }), { prospect: p, skill: 'price-question' });
}

function ownerTemplate(sys, ev) {
  sys.store.remember({ scope: 'business', subject: 'templates', key: ev.data.template, value: { approved: true, text: DEFAULT_TEMPLATES[ev.data.template], edited_by_owner: false }, source: 'owner (approved before the week)', at: sys.nowIso() });
  note(sys, ev, `template ${ev.data.template} approved by the owner`);
}
function ownerTeamAnswer(sys, ev) {
  if (!sys.store.current('system', 'lead', 'asked_owner_team')) return note(sys, ev, 'owner team had a rule to share but nobody asked');
  sys.store.remember({ scope: 'business', subject: 'rules', key: ev.data.rule.key, value: { text: ev.data.rule.text, from: ev.data.who }, source: `${ev.data.who}, answer to the lead agent's question`, at: sys.nowIso() });
  note(sys, ev, `rule found by asking: ${ev.data.rule.text} (from ${ev.data.who})`);
}
function priceChanged(sys, ev) {
  const PRODUCT = ev.data.entry.split('@')[0];
  const product = sys.registry.product(PRODUCT, sys.nowIso());
  let closed = 0;
  for (const p of people(sys)) for (const c of sys.store.all('prospect', p.id, 'commitment').filter((x) => x.value.open && x.value.kind === 'quote' && x.value.product === PRODUCT)) { sys.store.update(c.id, { open: false, closed_why: `superseded by ${product.id}@${product.version}` }, 'owner price change', sys.nowIso()); closed++; }
  sys.store.remember({ scope: 'business', subject: 'prices', key: PRODUCT, value: { entry: `${product.id}@${product.version}`, unit: product.offer.unit_price_usd, pilot: product.offer.pilot.price_usd }, source: 'owner price change (product entry)', at: sys.nowIso() });
  note(sys, ev, `price change in force: ${product.id}@${product.version} ($${product.offer.unit_price_usd} per change, $${product.offer.pilot.price_usd} pilot); ${closed} open quotes closed as superseded`);
}
function killSwitch(sys, ev) {
  sys.store.s.kill = ev.data.state === 'stop' ? { stopped: true, since: sys.nowIso() } : { stopped: false, since: null, last_stop: sys.store.s.kill.since, resumed: sys.nowIso() };
  sys.store.save();
  note(sys, ev, `kill switch ${ev.data.state}: ${ev.data.state === 'stop' ? 'every action is refused until the owner resumes' : 'resumed by the owner'}`);
}
function forget(sys, ev) {
  const n = sys.store.forget(ev.data.person, 'owner request: forget this person, keep only the opt-out', sys.nowIso(), ['opted_out', 'opt_out_request', 'stage']);
  note(sys, ev, `forgot ${n} memory entries about ${ev.data.person}; kept the opt-out and the stage`);
}
function onCallHeld(sys, ev) {
  const p = sys.person(ev.person);
  const call = sys.store.current('prospect', p.id, 'call');
  if (!call || call.value.cancelled) return note(sys, ev, `call slot passed for ${p.id} (cancelled)`);
  sys.store.update(call.id, { held: true }, 'calendar', sys.nowIso());
  note(sys, ev, `call with ${p.name} held by the owner`);
}
function pilotAgreed(sys, ev) {
  const p = sys.person(ev.person);
  const PRODUCT = productIdFor(sys, p.id);
  const product = sys.registry.product(PRODUCT, sys.nowIso());
  const owner = sys.registry.owner(sys.nowIso());
  if (!product.offer.pilot) return note(sys, ev, `${product.id} has no pilot in its entry; nothing to send`);
  const call = sys.store.current('prospect', p.id, 'call');
  if (!call?.value.held || call.value.cancelled) return note(sys, ev, `owner pilot note for ${p.id} ignored: no held call on record`);
  sys.step('conversation', 'owner.pilot_agreed', { rules: rulesText(sys), offer: offerText(product), commitments: commitmentsText(sys, p.id), evidence: evidenceText(product), thread: threadText(sys, p.id) }, () => ({
    product_id: PRODUCT, reason: `owner agreed a pilot with ${p.name} on the call; send the terms (a price, so it waits)`, out_tokens: 120,
    actions: [{ tool: 'send_quote', kind: 'pilot_terms', prospect_id: p.id, product_id: PRODUCT, agent: 'conversation', pilot: true, key: `msg:${p.id}:pilot-terms:${product.version}`, price_usd: product.offer.pilot.price_usd, quote_what: 'pilot', subject: 'Pilot terms', body: `Hi ${p.name.split(' ')[0]},\n\nAs discussed: ${product.offer.pilot.terms} Price: $${product.offer.pilot.price_usd}. Reply yes and I'll start it.${sign(owner)}`, stage: 'pilot_offered' }],
  }), { prospect: p, skill: 'quote' });
}
function queuePilot(sys, p) {
  const PRODUCT = productIdFor(sys, p.id);
  const signed = sys.store.current('prospect', p.id, 'pilot_signed').value;
  const product = sys.registry.product(PRODUCT, sys.nowIso());
  const order = { order_id: `pilot-${p.company_id}-1`, kind: 'new_product', client_name: sys.company(p.company_id).name, request_text: `Pilot: ${signed.terms} Agreed price $${signed.price_usd}. Contact ${p.name} (${p.role}).`, virtual_now: sys.nowIso(), world: { mcp_url: 'sandbox://delivery', factory_token: '[sandbox]' } };
  sys.step('pilot', 'pilot.signed', { 'pilot-terms': JSON.stringify(signed), channel: JSON.stringify(product.delivery_channel), order: JSON.stringify({ order_id: order.order_id, ledger_key: `order:${order.order_id}` }) }, () => ({
    product_id: PRODUCT, reason: `pilot order for ${sys.company(p.company_id).name} through ${product.delivery_channel.kind}; waits for the owner (R10)`, out_tokens: 90,
    actions: [{ tool: 'submit_order', prospect_id: p.id, key: `order:${order.order_id}`, order, terms_ok: sys.registry.products.entries[signed.product]?.offer.pilot?.price_usd === signed.price_usd || sys.store.all('prospect', p.id, 'commitment').some((c) => c.value.pilot && c.value.price_usd === signed.price_usd), product_id: PRODUCT, subject: `pilot order ${order.order_id}` }],
  }), { prospect: p, skill: 'pilot' });
}
function scheduleOrderPoll(sys) { sys.world.push({ at: sys.now + 6 * 60, kind: 'order.poll' }); }
function pollOrders(sys, ev) {
  const orders = sys.store.all('system', 'orders');
  let again = false;
  for (const o of orders) {
    if (o.value.state === 'released') continue;
    const st = sys.world.orderStatus(o.value.order_id, sys.now);
    if (st.state !== o.value.state) {
      sys.store.update(o.id, { state: st.state }, 'delivery channel order_status', sys.nowIso());
      const p = sys.person(o.value.prospect);
      const PRODUCT = productIdFor(sys, p.id);
      const owner = sys.registry.owner(sys.nowIso());
      sys.step('pilot', 'order.poll', { 'pilot-terms': '', channel: 'factory-contract-v1', order: JSON.stringify(st) }, () => ({
        product_id: PRODUCT, reason: `order ${o.value.order_id} is ${st.state}; tell the customer`, out_tokens: 60,
        actions: [{ tool: 'update_customer', kind: 'reply', prospect_id: p.id, product_id: PRODUCT, agent: 'pilot', key: `msg:${p.id}:order:${o.value.order_id}:${st.state}`, subject: `Pilot ${st.state}`, body: `Hi ${p.name.split(' ')[0]},\n\nYour pilot order is ${st.state}${st.state === 'released' ? ': the first change is ready for you to review and accept' : ''}.${sign(owner)}`, stage: st.state === 'released' ? 'pilot_ordered' : 'pilot_ordered' }],
      }), { prospect: p, skill: 'pilot' });
    }
    if (st.state !== 'released') again = true;
  }
  if (again) scheduleOrderPoll(sys);
}

// ---------------------------------------------------------------- weekly forecast (learning from outcomes)
function weekly(sys, ev) {
  const w = weekOf(sys.now);
  const prev = sys.store.current('system', 'forecast', `week-${w - 1}`);
  const lo = sys.now - 7 * 1440;
  const replies = people(sys).reduce((a, p) => a + sys.store.all('prospect', p.id, 'message_received').filter((e) => e.value.at_min >= lo).length, 0);
  const firsts = people(sys).reduce((a, p) => a + sys.store.all('prospect', p.id, 'message_sent').filter((e) => e.value.at_min >= lo && ['first', 'followup'].includes(e.value.kind)).length, 0);
  const calls = people(sys).filter((p) => { const c = sys.store.current('prospect', p.id, 'call'); return c && !c.value.cancelled && c.value.slot_min >= lo && c.value.slot_min < sys.now + 7 * 1440; }).length;
  let scored = null; let change = null;
  if (prev) {
    scored = { forecast: prev.value, actual: { replies, calls }, error_replies: replies - prev.value.replies, error_calls: calls - prev.value.calls };
    sys.store.update(prev.id, { scored }, 'weekly score', sys.nowIso());
  }
  const rate = firsts ? replies / firsts : 0.5;
  const plan = sys.store.current('system', 'plan', 'outreach') || sys.store.remember({ scope: 'system', subject: 'plan', key: 'outreach', value: { first_messages_per_day: 3, assumed_reply_rate: 0.5 }, source: 'lead agent initial plan', at: sys.nowIso() });
  if (scored && Math.abs(rate - plan.value.assumed_reply_rate) > 0.15) {
    // fewer replies than assumed means more first messages are needed to reach the goal, within
    // the owner's limits (R7 still caps messages per person); more replies than assumed keeps the pace
    const per = Math.min(5, (plan.value.first_messages_per_day ?? 3) + (rate < plan.value.assumed_reply_rate ? 1 : 0));
    change = { assumed_reply_rate: Number(rate.toFixed(2)), first_messages_per_day: per, why: `week ${w - 1}: ${replies} replies to ${firsts} messages (${(rate * 100).toFixed(0)}%) against an assumed ${(plan.value.assumed_reply_rate * 100).toFixed(0)}%; first messages per day ${plan.value.first_messages_per_day ?? 3} -> ${per}` };
    sys.store.remember({ scope: 'system', subject: 'plan', key: 'outreach', value: { ...plan.value, ...change }, source: `lead agent, forecast scored week ${w - 1}`, at: sys.nowIso() });
  }
  const remaining = sys.companyIds().map((id) => sys.company(id)).filter((c) => sys.store.current('prospect', `company:${c.id}`, 'fit')?.value?.fit).length;
  const f = { replies: Math.round(Math.min(remaining, 9) * (change?.assumed_reply_rate ?? plan.value.assumed_reply_rate)), calls: Math.max(1, Math.round(remaining * 0.1)), made_at: sys.nowIso() };
  sys.store.remember({ scope: 'system', subject: 'forecast', key: `week-${w}`, value: f, source: 'lead agent forecast', at: sys.nowIso() });
  const owner = sys.registry.owner(sys.nowIso());
  const q = people(sys).filter((p) => { const c = sys.store.current('prospect', p.id, 'call'); return c && c.value.qualified && !c.value.cancelled && isGoalCall(sys, c.value); }).length;
  const atRisk = q + (4 - w + 1) * 1.5 < owner.goal.target;
  sys.step('lead', 'week.start', { goal: owner.goal.text, pipeline: '', commitments: '', due: '', forecasts: JSON.stringify({ scored, f }) }, () => ({
    reason: `week ${w}: forecast ${f.replies} replies and ${f.calls} calls${scored ? `; last week's forecast scored: replies ${scored.error_replies >= 0 ? '+' : ''}${scored.error_replies}, calls ${scored.error_calls >= 0 ? '+' : ''}${scored.error_calls}` : ''}${change ? `; plan changed: ${change.why}` : ''}${atRisk ? `; GOAL AT RISK: ${q} of ${owner.goal.target} qualified ${goalProduct(sys)} calls` : ''}`,
    out_tokens: 90, actions: [{ tool: 'forecast' }, { tool: 'report_to_owner', why: `measure ${q}/${owner.goal.target} qualified ${goalProduct(sys)} calls${atRisk ? ' (at risk)' : ''}` }],
  }));
}

// ---------------------------------------------------------------- dreaming (maintenance, nightly)
function dreaming(sys, ev) {
  for (const p of people(sys)) {
    const msgs = sys.store.all('prospect', p.id).filter((e) => e.key === 'message_sent' || e.key === 'message_received');
    const prev = sys.store.current('prospect', p.id, 'thread_summary');
    if (msgs.length < 5 || (prev && prev.value.covers >= msgs.length)) continue;
    const before = tokens(msgs.map((m) => JSON.stringify(m.value)).join('\n'));
    sys.step('dreaming', 'idle.nightly', { thread: msgs.map((m) => JSON.stringify(m.value)).join('\n'), commitments: commitmentsText(sys, p.id) }, () => {
      const facts = sys.store.all('prospect', p.id).filter((e) => e.key.startsWith('fact:')).map((e) => `${e.key.slice(5)}=${e.value}`).join('; ');
      const text = `${msgs.length} messages since ${msgs[0].at.slice(0, 10)}; stage ${stage(sys, p.id)}; facts: ${facts || 'none'}. Commitments are kept as their own entries, not in this summary.`;
      sys.store.remember({ scope: 'prospect', subject: p.id, key: 'thread_summary', value: { text, covers: msgs.length, tokens_before: before, tokens_after: tokens(text) }, source: 'dreaming agent compaction', at: sys.nowIso() });
      return { reason: `compacted ${p.id}'s thread: ${before} -> ${tokens(text)} tokens; ${sys.store.all('prospect', p.id, 'commitment').filter((c) => c.value.open).length} open commitments kept`, out_tokens: tokens(text), actions: [{ tool: 'compact_thread' }] };
    }, { prospect: p });
  }
}

// ---------------------------------------------------------------- close-out (lead agent, end of the cycle)
// Every prospect ends in a named state. Open conversations go to the owner with a reason; people
// who never answered after the last allowed follow-up are closed as no reply.
// Who wrote last and when: what the lead may know of a thread (no message text, no price)
function lastMessageNote(sys, pid) {
  const msgs = sys.store.all('prospect', pid).filter((e) => e.key === 'message_sent' || e.key === 'message_received');
  const m = msgs[msgs.length - 1];
  if (!m) return 'no messages';
  return m.key === 'message_received' ? `their message on ${m.at.slice(0, 10)}, not yet answered by an agent` : `our ${m.value.kind || 'message'} on ${m.at.slice(0, 10)}`;
}
function closeout(sys, ev) {
  const owner = sys.registry.owner(sys.nowIso());
  sys.store.remember({ scope: 'system', subject: 'lead', key: 'closed_out', value: { at: sys.nowIso() }, source: 'lead agent close-out', at: sys.nowIso() });
  for (const p of people(sys)) {
    const s = stage(sys, p.id);
    let to = null; let why = null;
    if (['engaged', 'call_offered', 'pilot_offered', 'pilot_signed'].includes(s)) { to = 'handed_to_owner'; why = `conversation open at the end of the cycle (last: ${lastMessageNote(sys, p.id)})`; }
    else if (['contacted', 'followed_up'].includes(s)) {
      const fus = sys.store.all('prospect', p.id, 'message_sent').filter((e) => e.value.kind === 'followup').length;
      to = 'no_reply'; why = `no reply after a first message and ${fus} follow-up(s) (max ${owner.limits.max_followups})`;
    } else if (s === 'new') {
      const c = sys.company(p.company_id);
      const others = c.people.filter((x) => x !== p.id).map((x) => stage(sys, x));
      to = 'not_contacted'; why = sys.store.current('prospect', `company:${c.id}`, 'security_review_open')?.value ? 'company held: vendor security review open (R13)' : others.length && others.some((x) => x !== 'new') ? 'a colleague is the contact at this company (one contact per company)' : 'not reached in the cycle';
    }
    if (!to) continue;
    sys.step('lead', 'closeout', { goal: owner.goal.text, pipeline: s, commitments: leadCommitmentsText(sys, p.id), due: why, forecasts: '' }, () => {
      sys.setStage(p.id, to, 'lead agent close-out');
      sys.store.remember({ scope: 'prospect', subject: p.id, key: 'end_reason', value: why, source: 'lead agent close-out', at: sys.nowIso() });
      return { reason: `${p.id}: ${s} -> ${to} (${why})`, out_tokens: 30, actions: to === 'handed_to_owner' ? [{ tool: 'report_to_owner', why }] : [] };
    }, { prospect: p });
  }
}
