// Unit checks for the parts the sales week leans on: context assembly under budget pressure,
// memory supersession and forgetting, the exactly-once ledger, and the reply reader.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assemble } from '../src/context.mjs';
import { Store } from '../src/store.mjs';
import { readReply } from '../src/skills/read.mjs';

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
console.log(`core: ${n}/${n} checks passed`);
