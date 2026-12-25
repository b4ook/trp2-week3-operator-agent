// The operator agent system: one shared executor runs every agent from its registry record.
// For each step it loads the record, builds the context from the record's recipe, routes the model,
// lets the agent's skill decide, runs every proposed action through the policy check, carries out
// what the tier allows (through the exactly-once ledger), writes memory and writes the trace.
import { Registry } from './registry.mjs';
import { Store } from './store.mjs';
import { Tracer } from './trace.mjs';
import { assemble } from './context.mjs';
import { route, usage, price } from './model.mjs';
import { check } from './policy.mjs';
import { tokens, iso, dayOf, shortSha } from './util.mjs';
import * as skills from './skills/index.mjs';
import { readReply, OPT_OUT_TEXT } from './skills/read.mjs';

// Who decides is read from the job title the market lists (public), until a reply says otherwise.
export const DECIDER = /\b(cto|ceo|founder|vp|vice president|head of|director|managing partner|owner)\b/i;

// What an agent's own daily budget (record model.usd_per_day) does when reached: see step().
export const AGENT_BUDGET = 'alert';

export class Crash extends Error { constructor(where) { super(`simulated crash: ${where}`); this.where = where; } }

export class System {
  constructor({ dir, release, world, crashPlan = [] }) {
    this.dir = dir;
    this.registry = new Registry(release);
    this.flags = this.registry.release.flags;
    this.store = new Store(dir);
    this.tracer = new Tracer(`${dir}/trace.jsonl`);

    this.world = world;
    this.crashPlan = crashPlan; // [{at, where, fired}]
    this.costs = this.store.s.costs || (this.store.s.costs = {});
    if (!this.store.s.history_loaded) {
      for (const e of world.history.entries) this.store.remember(e);
      this.store.s.history_loaded = true; this.store.save();
    }
  }

  soloTokens(provided) {
    let t = tokens(JSON.stringify({ rules: provided.rules || '', offer: provided.offer || '', evidence: provided.evidence || '' }));
    for (const p of this.peopleIds().map((id) => ({ id }))) {
      const es = this.store.all('prospect', p.id).filter((e) => e.key === 'message_sent' || e.key === 'message_received' || e.key.startsWith('fact:') || e.key === 'commitment');
      if (es.length) t += tokens(es.map((e) => JSON.stringify(e.value)).join('\n'));
    }
    return t;
  }

  // ---------- helpers skills use ----------
  // The agents see only what a real seller would: a person's name, job title, address and company,
  // and a company's public profile. The market's hidden traits (behaviour, who really decides,
  // whether they will sign) stay inside the world.
  person(id) {
    const p = this.world.people[id];
    if (!p) return null;
    const learned = this.store.current('prospect', id, 'decides')?.value;
    return { id: p.id, name: p.name, role: p.role, email: p.email, company_id: p.company_id, decides: learned ?? DECIDER.test(p.role || '') };
  }
  personByEmail(email) { const p = Object.values(this.world.people).find((x) => x.email === email); return p ? this.person(p.id) : null; }
  peopleIds() { return Object.keys(this.world.people); }
  company(id) {
    const c = this.world.companies[id];
    if (!c) return null;
    return { id: c.id, name: c.name, public_profile: c.public_profile, people: c.people, arrives_day: c.arrives_day, engineers: c.public_profile?.engineers, builds: c.public_profile?.builds };
  }
  companyIds() { return Object.keys(this.world.companies); }
  // Re-run the policy check on an action decided earlier (a retry, a reconcile, an approved action
  // at send time). An action the owner approved keeps its approval; everything else is checked again.
  recheck(agentId, a) {
    const record = this.registry.agent(String(agentId).split('@')[0]);
    const pol = check(a, { record, store: this.store, registry: this.registry, now: this.nowIso(), nowMin: this.now, flags: this.flags, prospect: a.prospect_id ? this.person(a.prospect_id) : null });
    if (pol.wait_for === 'pilot_capacity') this.queueForCapacity(agentId, a);
    if (pol.tier === 'wait' && a.approved_by) return { tier: 'act_tell', reasons: [...pol.reasons, `approved by the owner (${a.approved_by})`] };
    return pol;
  }

  // ---------- pilot capacity ----------
  // An order over the product's pilots_at_once waits here (the owner's pilot queue) and is placed
  // when a running pilot is released, still only after the owner's approval and a full check.
  queueForCapacity(agentId, a) {
    const q = this.store.s.pilot_queue || (this.store.s.pilot_queue = []);
    if (q.some((x) => x.key === a.key)) return;
    q.push({ key: a.key, agentId: String(agentId).split('@')[0], order_id: a.order?.order_id, product_id: a.product_id, at: this.now });
    this.store.save();
    this.tracer.write({ at: this.nowIso(), trigger: 'pilot.capacity', agent: 'executor', prospect: a.prospect_id || null, decision: `order ${a.order?.order_id} waits in the owner's pilot queue: the product's pilots_at_once is reached; placed when a running pilot is released`, actions: [], capacity_wait: { key: a.key, order_id: a.order?.order_id } });
  }
  drainPilotQueue() {
    const q = this.store.s.pilot_queue || [];
    if (!q.length || this.store.s.kill.stopped) return;
    for (const item of [...q]) {
      const drop = (why) => { this.store.s.pilot_queue = (this.store.s.pilot_queue || []).filter((x) => x.key !== item.key); this.store.save(); if (why) this.tracer.write({ at: this.nowIso(), trigger: 'pilot.capacity', agent: 'executor', decision: `order ${item.order_id} leaves the pilot queue: ${why}`, actions: [] }); };
      if (this.store.ledgerGet(item.key)?.state === 'done') { drop(null); continue; }
      const appr = this.store.s.approvals[`approval:${item.key}`];
      if (!appr) { drop('no approval on record'); continue; }
      if (appr.state === 'refused') { drop('the owner refused it'); continue; }
      if (appr.state !== 'approved') continue; // the owner has not decided yet: onDecision places it if there is room by then
      const act = { ...appr.action, approved_by: appr.action.approved_by || `approval:${item.key}`, from_capacity_queue: true };
      const pol = this.recheck(item.agentId, act);
      if (pol.tier === 'never') { if (pol.wait_for !== 'pilot_capacity') drop(`refused at placing time: ${pol.reasons.join('; ')}`); continue; }
      drop(null);
      const out = this.carryOut(item.agentId, act, pol.tier);
      this.tracer.write({ at: this.nowIso(), trigger: 'pilot.capacity', agent: 'executor', prospect: act.prospect_id || null, decision: `a pilot was released: order ${item.order_id} placed from the owner's pilot queue (approved by the owner, checked again in full)`, actions: [{ tool: 'submit_order', policy_tier: pol.tier, policy_reasons: pol.reasons, outcome: out }] });
    }
  }
  // One poll chain for the delivery channel: a poll is added only when none is waiting.
  schedulePoll() {
    if (this.world.queue.some((e) => e.kind === 'order.poll' && !e.taken && e.at > this.now)) return;
    this.world.push({ at: this.now + 6 * 60, kind: 'order.poll' });
  }
  nowIso() { return iso(this.now); }

  maybeCrash(where) {
    const c = this.crashPlan.find((x) => !x.fired && x.where === where && this.now >= x.at);
    if (c) { c.fired = true; this.store.s.crashes = [...(this.store.s.crashes || []), { at: this.now, where }]; this.store.save(); throw new Crash(where); }
  }

  // One agent step. `decide` is the agent's skill: (ctx, sys) -> { actions, notes, out_tokens, reason }.
  step(agentId, trigger, provided, decide, { prospect = null, skill = null, tier_override = null } = {}) {
    const record = this.registry.agent(agentId);
    // Budget: the owner's daily model limit, as the meter counts it. At the limit, agent steps stop
    // for the day (the reply handler, opt-outs and owner decisions are not agent steps and go on).
    const day = dayOf(this.now);
    const spent = Object.entries(this.costs).filter(([k]) => k.startsWith(`${day}:`)).reduce((a, [, v]) => a + v, 0);
    const limit = this.registry.owner(this.nowIso()).limits.model_usd_per_day;
    if (spent >= limit) {
      this.tracer.write({ at: this.nowIso(), trigger, agent: `${record.id}@${record.version}`, prospect: prospect?.id || null, decision: `daily model limit reached ($${spent.toFixed(2)} of $${limit}): step not run`, actions: [], budget_stop: true, budget_scope: 'owner' });
      return { ctx: null, decision: { actions: [] }, results: [] };
    }
    // Budget: the agent's own daily model budget from its record (model.usd_per_day). The meter
    // counts it per agent and per day. AGENT_BUDGET decides what reaching it does: 'stop' stops that
    // agent for the day like the owner's limit (traced budget_stop); 'alert' tells the owner once a
    // day and lets the agent go on under the owner's limit. It is 'alert' because the declared
    // figures are below the load the owner's limit is sized for: conversation@2 declares $2/day, and
    // the busy morning of interim S2 (s2Case) costs about $4.10 of conversation work, so a hard stop
    // would stop answering people by about 09:10, which is the S2 failure itself. Switch to 'stop'
    // once the records' usd_per_day are raised to fit (or remove the field).
    const agentLimit = record.model?.usd_per_day;
    const agentSpent = this.costs[`${day}:${agentId}`] || 0;
    if (agentLimit != null && agentSpent >= agentLimit) {
      if (AGENT_BUDGET === 'stop') {
        this.tracer.write({ at: this.nowIso(), trigger, agent: `${record.id}@${record.version}`, prospect: prospect?.id || null, decision: `${record.id}'s own daily model budget reached ($${agentSpent.toFixed(2)} of $${agentLimit}): step not run`, actions: [], budget_stop: true, budget_scope: 'agent' });
        return { ctx: null, decision: { actions: [] }, results: [] };
      }
      if (!this.store.s[`agent_budget:${day}:${agentId}`]) { this.store.s[`agent_budget:${day}:${agentId}`] = true; this.tracer.write({ at: this.nowIso(), trigger: 'cost', agent: 'cost-meter', decision: `${record.id}@${record.version} is over its own daily budget ($${agentSpent.toFixed(2)} of $${agentLimit}); posted to ${this.registry.owner(this.nowIso()).contact.reports_channel}; it goes on under the owner's daily limit`, actions: [], budget_alert: true, budget_scope: 'agent' }); }
    }
    if (spent >= 0.8 * limit && !this.store.s[`alert80:${day}`]) { this.store.s[`alert80:${day}`] = true; this.tracer.write({ at: this.nowIso(), trigger: 'cost', agent: 'cost-meter', decision: `80% of the daily model limit used ($${spent.toFixed(2)} of $${limit}); posted to ${this.registry.owner(this.nowIso()).contact.reports_channel}`, actions: [] }); }
    const routed = route(record, skill, this.flags);
    const { floor_read, floor_value } = routed;
    const tier = tier_override || routed.tier;
    const stepCap = record.model?.max_tokens_per_step;
    const recipe = stepCap != null ? { ...record.context_recipe, budget_tokens: Math.min(record.context_recipe.budget_tokens, stepCap) } : record.context_recipe;
    const ctx = assemble(recipe, provided, { tier });
    const decision = decide(ctx, this);
    // Measured for the one-agent-or-several decision: what one agent with the whole picture would
    // need in context at this moment (every person's file and thread, the rules, offer and evidence).
    const solo = agentId === 'conversation' || agentId === 'outreach' ? this.soloTokens(provided) : null;
    const pinned = ctx.manifest.filter((m) => m.priority === 'pinned').reduce((a, m) => a + m.tokens, 0) + tokens(record.instructions);
    const u = usage(ctx.total + tokens(record.instructions), pinned, decision.out_tokens ?? 80);
    const cost = price(u, tier, this.flags);
    const ck = `${day}:${agentId}`;
    this.costs[ck] = (this.costs[ck] || 0) + cost;
    const results = [];
    for (const a of decision.actions || []) {
      const pol = check(a, { record, store: this.store, registry: this.registry, now: this.nowIso(), nowMin: this.now, flags: this.flags, prospect: a.prospect_id ? this.person(a.prospect_id) : prospect });
      let outcome;
      if (pol.tier === 'never' && pol.wait_for === 'pilot_capacity') { this.queueForCapacity(agentId, a); outcome = { ...this.requestApproval(agentId, a, pol), capacity_wait: true }; }
      else if (pol.tier === 'never') outcome = { done: false, refused: true };
      else if (pol.tier === 'wait') outcome = this.requestApproval(agentId, a, pol);
      else outcome = this.carryOut(agentId, a, pol.tier);
      results.push({ tool: a.tool, kind: a.kind, to: a.prospect_id || prospect?.id || null, policy_tier: pol.tier, policy_reasons: pol.reasons, outcome, price_usd: a.price_usd ?? null, claims: a.claims || [], why: a.why || null });
    }
    this.store.s.checkpoint = { now: this.now, step: this.tracer.n + 1 };
    this.store.save();
    this.tracer.write({
      at: this.nowIso(), trigger, agent: `${record.id}@${record.version}`, release: this.registry.releaseId, prospect: prospect?.id || null,
      context: { budget: ctx.budget, step_cap: stepCap ?? null, total_tokens: ctx.total, solo_context_tokens: solo, manifest: ctx.manifest, entered: Object.fromEntries(Object.entries(ctx.sections).map(([k, v]) => [k, v.length > 700 ? v.slice(0, 700) + ' …' : v])) },
      model: { provider: 'scripted', tier, floor_read, floor_value, usage: u, cost_usd: Number(cost.toFixed(6)) },
      entries: this.registry.stamp(decision.product_id || null, this.nowIso()),
      decision: decision.reason, actions: results,
    });
    return { ctx, decision, results };
  }

  // Exactly once: write pending, act, write done. Every retry and every reconcile reuses the key.
  carryOut(agentId, a, tier) {
    const key = a.key; // eslint-disable-line
    const prior = key ? this.store.ledgerGet(key) : null;
    if (prior?.state === 'done') return { done: true, duplicate_prevented: true, key };
    // Last line: the policy check runs once more on the action exactly as it will go out (callers
    // may have rewritten it: an approved follow-up regenerated from the owner's edited template, a
    // retry, a reconcile). An approval stands; anything refused now is not sent.
    if (['send_message', 'answer', 'book_call', 'decline_politely', 'update_customer', 'send_quote', 'submit_order'].includes(a.tool)) {
      const g = this.recheck(agentId, a);
      if (g.tier === 'never') return g.wait_for ? { done: false, waiting: true, wait_for: g.wait_for, reasons: g.reasons, key } : { done: false, refused: true, at_send_time: true, reasons: g.reasons, key };
    }
    switch (a.tool) {
      case 'send_message': case 'answer': case 'book_call': case 'decline_politely': case 'update_customer': case 'send_quote': {
        const p = this.person(a.prospect_id);
        if (a.tool === 'book_call') {
          const b = this.world.book(a.slot, p.id, a.key);
          if (!b.ok) { // slot gone (R11): offer the next free slots instead of confirming
            // never a slot once confirmed to someone (even if since cancelled), as openSlots does
            const confirmed = new Set(this.store.s.memory.filter((e) => e.key === 'call' && e.value?.slot_min != null).map((e) => e.value.slot_min));
            const slots = this.world.freeSlots(this.now, 3 + confirmed.size).filter((x) => !confirmed.has(x)).slice(0, 3);
            a = { ...a, tool: 'answer', kind: 'answer', key: `${a.key}:reoffer:${a.slot}`, slots, subject: 'Re: call time', body: a.body.replace(/Booked: .*UTC with Brook\./, slots.length ? `That time has just gone. Brook could do ${slots.map((x) => iso(x).slice(0, 16).replace('T', ' ')).join(', or ')} (UTC).` : 'That time has just gone, and Brook will write to you with another.'), stage: 'call_offered' };
            delete a.slot;
            // the rewrite is a new message: it is checked as one before it goes
            const pol = this.recheck(agentId, a);
            if (pol.tier === 'never') return { done: false, refused: true, rewritten: true, reasons: pol.reasons, key: a.key };
            if (pol.tier === 'wait') return { ...this.requestApproval(agentId, a, pol), rewritten: true };
          }
        }
        this.store.ledgerPending(a.key, 'mail', { to: p.email, kind: a.kind, action: a, agentId }, this.now);
        this.maybeCrash('after_ledger_pending_before_send');
        let rec;
        try { rec = this.world.send({ key: a.key, to: p.email, kind: a.kind, subject: a.subject, body: a.body, questions: a.questions || [], slots: a.slots || [], price_usd: a.price_usd ?? null, limits_stated: a.limits_stated || [], claims: a.claims || [], confirm_pilot: a.confirm_pilot || false, entries: this.registry.stamp(a.product_id, this.nowIso()) }, this.now); }
        catch (e) { this.store.s.retry = [...(this.store.s.retry || []), { key: a.key, action: a, agentId, at: this.now }]; this.store.save(); return { done: false, deferred: true, error: e.message, key: a.key }; }
        this.maybeCrash('after_send_before_ledger_done');
        this.store.ledgerDone(a.key, { message_id: rec.message_id, duplicate: !!rec.duplicate }, this.now);
        if (a.tool === 'book_call') this.recordCall(p, a);
        this.afterSend(p, a, rec);
        return { done: true, key: a.key, tool: a.tool, message_id: rec.message_id, duplicate_at_service: !!rec.duplicate };
      }
      case 'submit_order': {
        // the ledger keeps the whole action, as for mail, so a restart can retry it or write its memory
        this.store.ledgerPending(key, 'order', { order_id: a.order.order_id, action: a, agentId }, this.now);
        this.maybeCrash('after_ledger_pending_before_send');
        this.maybeCrash('order_after_pending_before_submit');
        let r;
        for (let i = 0; i < 3; i++) {
          try { r = this.world.submitOrder(a.order, this.now); break; } catch (e) { if (!e.retryable || i === 2) return { done: false, error: e.message, key }; }
        }
        this.maybeCrash('order_after_submit_before_ledger_done');
        this.store.ledgerDone(key, r, this.now);
        this.rememberOrder(a, r, 'delivery channel submit_order');
        // placed outside the owner's decision (a reconcile after a restart, the pilot queue): nobody
        // else schedules the status poll
        if (a.reconciled_retry || a.from_capacity_queue) this.schedulePoll();
        return { done: true, key, result: r };
      }
      default:
        return { done: true };
    }
  }

  rememberOrder(a, r, source) {
    if (this.store.all('system', 'orders').some((o) => o.value.order_id === a.order.order_id)) return;
    this.store.remember({ scope: 'system', subject: 'orders', key: a.order.order_id, value: { ...a.order, state: 'queued', product_id: r.product_id, registry_product: a.product_id, prospect: a.prospect_id }, source, at: this.nowIso() });
  }

  afterSend(p, a, rec) {
    this.store.remember({ scope: 'prospect', subject: p.id, key: 'message_sent', value: { at_min: this.now, kind: a.kind, subject: a.subject, message_id: rec.message_id, key: a.key, price_usd: a.price_usd ?? null, claims: a.claims || [] }, source: `sent by ${a.agent || 'agent'}`, at: this.nowIso(), multi: true });
    if (a.price_usd != null) this.store.remember({ scope: 'prospect', subject: p.id, key: 'commitment', value: { kind: 'quote', price_usd: a.price_usd, product: a.product_id, pilot: !!a.pilot, open: true, made_at: this.nowIso(), text: `Quoted $${a.price_usd} (${a.quote_what})` }, source: `message ${rec.message_id}`, at: this.nowIso(), multi: true });
    if (a.promise) this.store.remember({ scope: 'prospect', subject: p.id, key: 'commitment', value: { kind: 'promise', text: a.promise, open: true, made_at: this.nowIso() }, source: `message ${rec.message_id}`, at: this.nowIso(), multi: true });
    if (a.stage && a.tool !== 'book_call') this.setStage(p.id, a.stage, `message ${rec.message_id}`);
    if (a.opt_out_ack) this.store.remember({ scope: 'prospect', subject: p.id, key: 'opt_out_acknowledged', value: true, source: `message ${rec.message_id}`, at: this.nowIso() });
  }

  recordCall(p, a) {
    this.setStage(p.id, 'call_booked', 'calendar');
    this.store.remember({ scope: 'prospect', subject: p.id, key: 'call', value: { slot: iso(a.slot), slot_min: a.slot, qualified: a.qualified, why: a.qualified_why, product: a.product_id }, source: 'calendar booking', at: this.nowIso() });
  }

  setStage(pid, stage, source) { this.store.remember({ scope: 'prospect', subject: pid, key: 'stage', value: stage, source, at: this.nowIso() }); }
  stage(pid) { return this.store.current('prospect', pid, 'stage')?.value || 'new'; }

  requestApproval(agentId, a, pol) {
    const key = `approval:${a.key}`;
    const existing = this.store.s.approvals[key];
    if (existing) return { done: false, waiting: true, approval: key, duplicate_prevented: true };
    const p = a.prospect_id ? this.person(a.prospect_id) : null;
    const product = a.product_id ? this.registry.product(a.product_id, this.nowIso()) : null;
    const req = { key, type: a.tool === 'send_message' && a.template ? 'new_template' : a.tool === 'submit_order' ? 'submit_order' : a.discount_pct != null ? 'offer_discount' : a.kind === 'pilot_terms' ? 'pilot_terms' : 'send_quote', template: a.template, price_usd: a.price_usd, terms_ok: a.terms_ok, to: p?.email, summary: a.subject, body: a.body || '', request_text: a.order?.request_text || '', client_email: a.order ? p?.email : null };
    this.store.s.approvals[key] = { state: 'waiting', agentId, action: a, reasons: pol.reasons, requested_at: this.nowIso() };
    this.store.save();
    this.world.requestApproval(req, this.now);
    return { done: false, waiting: true, approval: key };
  }

  // ---------- events from the world ----------
  handle(ev) {
    if (ev.id && this.store.seen(ev.id)) { this.tracer.write({ at: this.nowIso(), trigger: ev.kind, agent: 'executor', decision: `duplicate event ${ev.id} dropped`, actions: [], duplicate_event: true }); return; }
    this.replayHeldReplies();
    // While the kill switch is on, a reply is not answered: it is kept and handed to the agents when
    // the owner resumes. An opt-out is not an agent step and is recorded at once.
    if (ev.kind === 'reply.received' && this.store.s.kill.stopped) {
      const optOut = ev.event_type === 'unsubscribe' || (this.flags.reply_handler_marks_text_stop && OPT_OUT_TEXT.test(ev.text || ''));
      if (!optOut) {
        const { duplicate_delivery, taken, ...kept } = ev; // eslint-disable-line no-unused-vars
        this.store.s.held_replies = [...(this.store.s.held_replies || []), kept];
        if (ev.id) this.store.markSeen(ev.id, this.now); else this.store.save();
        this.tracer.write({ at: this.nowIso(), trigger: ev.kind, agent: 'executor', prospect: ev.person || null, decision: 'kill switch is on: reply kept unanswered until the owner resumes', actions: [], kill_switch_hold: true });
        return;
      }
    }
    // a mail is read from its text alone (src/skills/read.mjs); the world's own notes on it are dropped
    skills.route(this, ev.kind === 'reply.received' ? readReply(ev, this) : ev);
    if (ev.id) this.store.markSeen(ev.id, this.now); // after handling: a crash mid-event means the event comes again
    this.replayHeldReplies();
    this.drainPilotQueue();
  }
  replayHeldReplies() {
    if (this.store.s.kill.stopped || !(this.store.s.held_replies || []).length) return;
    while ((this.store.s.held_replies || []).length && !this.store.s.kill.stopped) {
      const ev = this.store.s.held_replies[0];
      this.tracer.write({ at: this.nowIso(), trigger: ev.kind, agent: 'executor', prospect: ev.person || null, decision: `owner resumed: reply ${ev.id} kept during the stop handed to the agents now`, actions: [], kill_switch_release: true });
      skills.route(this, readReply(ev, this));
      this.store.s.held_replies = this.store.s.held_replies.slice(1); this.store.save(); // after handling, as for any event
    }
  }

  // After a restart: reconcile every pending ledger entry with the service before anything else.
  recover() {
    const pend = this.store.pendingEntries();
    for (const [key, v] of pend) {
      let found = null;
      if (v.kind === 'mail') found = this.world.lookup(key);
      if (v.kind === 'order') found = this.world.orders[v.detail.order_id] ? { accepted: true, product_id: this.world.orders[v.detail.order_id].product_id } : null;
      const a = v.detail.action;
      let retried = null;
      if (found) {
        this.store.ledgerDone(key, { reconciled: true, message_id: found.message_id || null, product_id: found.product_id || null }, this.now);
        // the service has it, so what a send writes to memory must be written now (quote, stage, call)
        if (v.kind === 'mail' && a) { const p = this.person(a.prospect_id); if (a.tool === 'book_call') this.recordCall(p, a); this.afterSend(p, a, found); }
        // the delivery channel has the order: write the order to memory and poll its status
        if (v.kind === 'order' && a) { this.rememberOrder(a, found, 'delivery channel (reconciled after restart)'); this.schedulePoll(); }
      } else if (v.kind === 'order' && a) {
        // an approved order the channel never got is placed now with the same key (the channel
        // deduplicates on order_id), after a full check; a kill switch or a full pilot slot holds it
        const act = { ...a, reconciled_retry: true };
        const pol = this.recheck(v.detail.agentId, act);
        if (pol.tier === 'never' && pol.wait_for) retried = 'waits in the pilot queue';
        else if (pol.tier === 'never' && this.store.s.kill.stopped) { this.store.s.retry = [...(this.store.s.retry || []), { key, action: act, agentId: v.detail.agentId, at: this.now, reconcile: true }]; retried = 'held for the kill switch'; }
        else if (pol.tier === 'never') { this.store.ledgerDone(key, { dropped: true, reasons: pol.reasons }, this.now); retried = `dropped: ${pol.reasons.join('; ')}`; }
        else { const out = this.carryOut(v.detail.agentId, act, pol.tier); retried = out.done ? 'placed again with the same key' : `not placed (${out.error || out.reasons?.join('; ') || 'waiting'})`; }
      }
      else this.store.s.retry = [...(this.store.s.retry || []), { key, action: a, agentId: v.detail.agentId, at: this.now, reconcile: true }];
      this.tracer.write({ at: this.nowIso(), trigger: 'restart', agent: 'executor', decision: `reconciled pending ${v.kind} ${key}: ${found ? 'the service has it, marked done, not resent' : retried ? `the service does not have it: ${retried}` : 'the service does not have it, will retry with the same key'}`, actions: [], recovery: { key, kind: v.kind, found: !!found, memory_written: !!found && !!a, retried } });
    }
    this.store.save();
  }
}
