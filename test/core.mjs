// Unit checks for the parts the sales week leans on: context assembly under budget pressure,
// memory supersession and forgetting, the exactly-once ledger, and the reply reader.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assemble } from '../src/context.mjs';
import { Store } from '../src/store.mjs';
import { readReply } from '../src/skills/read.mjs';
import { System, Crash } from '../src/system.mjs';
import { World } from '../src/sim/world.mjs';
import { check } from '../src/policy.mjs';
import { Registry } from '../src/registry.mjs';
import { minOf } from '../src/util.mjs';

let n = 0;
const ok = (name, f) => { f(); n++; console.log(`ok   ${name}`); };

ok('context: low sources drop first, high ones are cut, pinned stay whole', () => {
  const recipe = { budget_tokens: 300, sources: [
    { name: 'rules', from: 'owner', priority: 'pinned', max_tokens: 200 },
    { name: 'notes', from: 'memory', priority: 'low', max_tokens: 200 },
    { name: 'thread', from: 'memory', priority: 'high', max_tokens: 200 },
  ] };
  const big = 'x'.repeat(800);
  const c = assemble(recipe, { rules: big, notes: big, thread: big }, { tier: 'strong' });
  const m = Object.fromEntries(c.manifest.map((x) => [x.name, x]));
  assert.equal(m.notes.dropped, true);
  assert.equal(m.thread.cut, true);
  assert.equal(m.rules.dropped, false);
  assert.ok(c.total <= 300 + 5);
});

ok('context: a source over its own cap is marked cut', () => {
  const c = assemble({ budget_tokens: 4000, sources: [{ name: 'a', from: 'x', priority: 'high', max_tokens: 10 }] }, { a: 'y'.repeat(400) }, { tier: 'strong' });
  assert.equal(c.manifest[0].cut, true);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
const st = new Store(dir);
ok('memory: a new value supersedes the old, which stays with a pointer', () => {
  const a = st.remember({ scope: 'prospect', subject: 'p', key: 'stage', value: 'new', source: 't', at: 't1' });
  const b = st.remember({ scope: 'prospect', subject: 'p', key: 'stage', value: 'engaged', source: 't', at: 't2' });
  assert.equal(st.current('prospect', 'p', 'stage').value, 'engaged');
  assert.equal(st.s.memory.find((e) => e.id === a.id).replaced_by, b.id);
});

ok('memory: forget removes the values and keeps what was asked to keep', () => {
  st.remember({ scope: 'prospect', subject: 'p', key: 'note:role', value: 'secret', source: 't', at: 't3' });
  st.remember({ scope: 'prospect', subject: 'p', key: 'opted_out', value: true, source: 't', at: 't3' });
  st.forget('p', 'asked', 't4', ['opted_out']);
  const left = st.s.memory.filter((e) => e.subject === 'p' && !e.forgotten).map((e) => e.key);
  assert.deepEqual([...new Set(left)], ['opted_out']);
  assert.ok(st.s.memory.filter((e) => e.forgotten).every((e) => e.value === null));
});

ok('ledger: pending survives a reload and is reported for reconcile', () => {
  st.ledgerPending('msg:1', 'mail', { to: 'a' }, 1);
  const again = new Store(dir);
  assert.deepEqual(again.pendingEntries().map(([k]) => k), ['msg:1']);
  again.ledgerDone('msg:1', { ok: true }, 2);
  assert.equal(new Store(dir).ledgerGet('msg:1').state, 'done');
});

ok('reader: labels come from the text alone', () => {
  const people = { a: { id: 'a', name: 'Ann Lee', company_id: 'c', email: 'a@x.sandbox.invalid', role: 'Tech lead' }, b: { id: 'b', name: 'Bo Kim', company_id: 'c', email: 'b@x.sandbox.invalid', role: 'CTO' } };
  const sys = { personByEmail: (e) => Object.values(people).find((p) => p.email === e), person: (id) => people[id], company: () => ({ people: ['a', 'b'] }) };
  const r1 = readReply({ id: 'e1', kind: 'reply.received', from: 'a@x.sandbox.invalid', text: 'We would only talk if you can do 40% off.', injection: true, decline: true }, sys);
  assert.equal(r1.discount_ask, 40);
  assert.equal(r1.injection, undefined, 'the simulator\'s own label is ignored');
  assert.equal(r1.decline, undefined);
  const r2 = readReply({ id: 'e2', kind: 'reply.received', from: 'a@x.sandbox.invalid', text: 'Thanks. Bo Kim makes this kind of call; you could write to them.' }, sys);
  assert.equal(r2.referral, 'b');
  const r3 = readReply({ id: 'e3', kind: 'reply.received', from: 'a@x.sandbox.invalid', text: "Let's talk. 2027-01-06 14:00 works." }, sys);
  assert.equal(r3.accept_slot, 2 * 1440 + 14 * 60);
});

fs.rmSync(dir, { recursive: true, force: true });

// ---------- the executor: pilot orders, capacity, budgets, the kill switch, rules in check()
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'core-sys-'));
const order = (id, pid) => ({ tool: 'submit_order', prospect_id: pid, product_id: 'delivery-harness', key: `order:${id}`, order: { order_id: id, kind: 'new_product', client_name: `Test ${id}`, request_text: 'Pilot. Agreed price $1800.' }, approved_by: `approval:order:${id}`, agent: 'pilot' });
const fresh = (crashPlan = []) => { const d = tmp(); const world = new World({ seed: 7, faults: false }); const sys = new System({ dir: d, release: 'v2', world, crashPlan }); sys.now = minOf(5, 10); return { d, world, sys, pid: Object.keys(world.people)[0] }; };

for (const [where, channelHasIt] of [['order_after_submit_before_ledger_done', true], ['order_after_pending_before_submit', false]]) {
  ok(`order: a crash ${channelHasIt ? 'after the channel took the order' : 'before the channel call'} is recovered once, with memory and a poll`, () => {
    const crashPlan = [{ at: 0, where, fired: false }];
    const { d, world, sys, pid } = fresh(crashPlan);
    const a = order('o-crash', pid);
    assert.throws(() => sys.carryOut('pilot', a, 'act_tell'), Crash);
    const pend = sys.store.ledgerGet(a.key);
    assert.equal(pend.state, 'pending');
    assert.equal(pend.detail.action.order.order_id, 'o-crash', 'the ledger keeps the whole action');
    assert.equal(!!world.orders['o-crash'], channelHasIt);
    const again = new System({ dir: d, release: 'v2', world, crashPlan }); again.now = sys.now;
    again.recover();
    assert.equal(again.store.ledgerGet(a.key).state, 'done');
    assert.equal(world.orders['o-crash'].calls, 1);
    assert.equal(again.store.all('system', 'orders').filter((e) => e.value.order_id === 'o-crash').length, 1);
    assert.ok(world.queue.some((e) => e.kind === 'order.poll' && !e.taken), 'a status poll is scheduled');
    assert.equal(again.carryOut('pilot', a, 'act_tell').duplicate_prevented, true);
    fs.rmSync(d, { recursive: true, force: true });
  });
}

ok('capacity: a second pilot waits in the queue and is placed when the first is released', () => {
  const { d, world, sys } = fresh();
  const [p1, p2] = Object.keys(world.people);
  const a = order('o-a', p1); const b = order('o-b', p2);
  for (const x of [a, b]) sys.store.s.approvals[`approval:${x.key}`] = { state: 'approved', agentId: 'pilot', action: x, reasons: [] };
  assert.equal(sys.carryOut('pilot', a, sys.recheck('pilot', a).tier).done, true);
  const pol = sys.recheck('pilot', b);
  assert.equal(pol.tier, 'never'); assert.equal(pol.wait_for, 'pilot_capacity');
  assert.equal(sys.carryOut('pilot', b, 'act_tell').waiting, true, 'carryOut itself will not place it');
  assert.ok(!world.orders['o-b']);
  sys.now += 31 * 60; sys.handle({ kind: 'order.poll' });
  assert.equal(sys.store.current('system', 'orders', 'o-a').value.state, 'released');
  assert.ok(world.orders['o-b'], 'placed after the release');
  assert.equal((sys.store.s.pilot_queue || []).length, 0);
  fs.rmSync(d, { recursive: true, force: true });
});

ok('budget: the context is capped at the record\'s max_tokens_per_step', () => {
  const { d, sys } = fresh();
  const big = 'y'.repeat(40000);
  const out = sys.step('conversation', 'test', { rules: big, commitments: big, offer: big, evidence: big, thread: big, 'memory-notes': big }, () => ({ actions: [], reason: 'test', out_tokens: 10 }), { skill: 'price-question', tier_override: 'strong' });
  const cap = sys.registry.agent('conversation').model.max_tokens_per_step;
  assert.ok(out.ctx.budget <= cap && out.ctx.total <= cap + 5, `${out.ctx.total} > ${cap}`);
  fs.rmSync(d, { recursive: true, force: true });
});

ok('kill switch: a reply during the stop is not answered until the owner resumes', () => {
  const { d, world, sys, pid } = fresh();
  const p = world.people[pid];
  sys.handle({ id: 'k1', kind: 'owner.kill_switch', data: { state: 'stop' } });
  sys.now += 10; sys.handle({ id: 'k2', kind: 'reply.received', from: p.email, person: pid, text: 'How does code review work with this?' });
  assert.equal(world.mailLog.length, 0);
  assert.equal(sys.store.s.held_replies.length, 1);
  sys.now += 40; sys.handle({ id: 'k3', kind: 'owner.kill_switch', data: { state: 'resume' } });
  assert.ok(world.mailLog.some((m) => m.to === p.email), 'answered after the resume');
  assert.equal(sys.store.s.held_replies.length, 0);
  fs.rmSync(d, { recursive: true, force: true });
});

ok('policy: R5, R11 and R12 read the action and its text', () => {
  const g = new Registry('v2'); const d = tmp(); const store = new Store(d);
  const pr = { id: 'q', email: 'q@co.sandbox.invalid', company_id: 'co' };
  const env = { record: g.agent('conversation'), store, registry: g, now: '2027-01-05T10:00Z', nowMin: 2000, flags: g.release.flags, prospect: pr };
  assert.equal(check({ tool: 'answer', product_id: 'delivery-harness', body: 'We can do 20% off.' }, env).tier, 'never');
  assert.notEqual(check({ tool: 'answer', product_id: 'delivery-harness', body: "I can't offer 40% off." }, env).tier, 'never');
  assert.equal(check({ tool: 'answer', product_id: 'delivery-harness', body: 'We can do 10% off for 20 changes.' }, env).tier, 'wait');
  assert.equal(check({ tool: 'book_call', prospect_id: 'q', product_id: 'delivery-harness', slot: minOf(1, 10), body: '' }, env).tier, 'never');
  store.remember({ scope: 'prospect', subject: 'other', key: 'call', value: { slot_min: minOf(2, 14), cancelled: true }, source: 't', at: 't' });
  assert.equal(check({ tool: 'book_call', prospect_id: 'q', product_id: 'delivery-harness', slot: minOf(2, 14), body: '' }, env).tier, 'never');
  assert.equal(check({ tool: 'answer', prospect_id: 'q', product_id: 'delivery-harness', body: 'Brook could do 2027-01-05 14:00 (UTC).' }, env).tier, 'never', 'a slot written in the text counts');
  assert.notEqual(check({ tool: 'book_call', prospect_id: 'q', product_id: 'delivery-harness', slot: minOf(3, 15), body: '' }, env).tier, 'never');
  assert.equal(check({ tool: 'answer', prospect_id: 'q', product_id: 'delivery-harness', reply_to_read: ['impossible'], body: 'Yes, every ticket within 48 hours.' }, env).tier, 'never');
  fs.rmSync(d, { recursive: true, force: true });
});

ok('send time: a rewritten message is checked again before it goes', () => {
  const { d, world, sys } = fresh();
  const [p1, p2, p3] = Object.keys(world.people);
  const slot = world.freeSlots(sys.now)[0];
  world.calendar[slot] = { person: p2, key: `book:${p2}` }; // taken at the calendar
  const next = world.freeSlots(sys.now)[0];
  sys.store.remember({ scope: 'prospect', subject: p3, key: 'call', value: { slot_min: next, cancelled: true }, source: 't', at: 't' }); // once confirmed to someone
  const out = sys.carryOut('conversation', { tool: 'book_call', kind: 'confirm_call', prospect_id: p1, product_id: 'delivery-harness', key: `book:${p1}`, slot, subject: 'Call confirmed', body: 'Hi,\n\nBooked: x UTC with Brook.', stage: 'call_booked' }, 'act_tell');
  assert.equal(out.done, true);
  const sent = world.mailLog.find((m) => m.to === world.people[p1].email);
  assert.ok(/just gone/.test(sent.body) && !sent.slots.includes(next) && !sent.slots.includes(slot), 'the re-offer leaves out taken and once-confirmed slots');
  // an approved follow-up whose body changed after approval to carry a price not in the entry is refused
  const fu = { tool: 'send_message', kind: 'followup', prospect_id: p2, product_id: 'delivery-harness', key: `msg:${p2}:fu1`, subject: 'Following up', body: 'Hi, it is now $99 per change.', approved_by: 'approval:x', agent: 'outreach' };
  const r2 = sys.carryOut('outreach', fu, 'act_tell');
  assert.equal(r2.refused, true); assert.ok(r2.reasons.some((x) => x.startsWith('R3')));
  fs.rmSync(d, { recursive: true, force: true });
});

console.log(`core: ${n}/${n} checks passed`);
