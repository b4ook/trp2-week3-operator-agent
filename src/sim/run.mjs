// Runs one sales week: 28 virtual days, compressed. The world (market, mail, calendar, owner,
// delivery channel) and the system run in one process; a crash discards the System object and
// builds a new one from its state file, as a restarted process would, then reconciles in-flight work.
import fs from 'node:fs';
import path from 'node:path';
import { System, Crash } from '../system.mjs';
import { World } from './world.mjs';
import { drainReferrals } from '../skills/index.mjs';
import { minOf, writeJson } from '../util.mjs';

export function scheduleSystemEvents(world, faults) {
  world.push({ at: minOf(28, 23), kind: 'closeout' });
  for (let d = 1; d <= 28; d++) {
    const weekday = (d - 1) % 7 < 5;
    world.push({ at: minOf(d, 2), kind: 'nightly' });
    if ((d - 1) % 7 === 0) world.push({ at: minOf(d, 8), kind: 'weekly' });
    if (!weekday) continue;
    for (let h = 9; h <= 17; h++) world.push({ at: minOf(d, h), kind: 'heartbeat' });
    for (let h = 9; h <= 16; h++) {
      world.push({ at: minOf(d, h, 30), kind: 'sweep', runner: 'pool-a' });
      if (d >= faults.second_sweep_runner_from_day) world.push({ at: minOf(d, h, 31), kind: 'sweep', runner: 'pool-b' });
    }
  }
}

export function runWeek({ release = 'v2', seed = 1, out, faults = true, days = 28, quiet = true }) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const world = new World({ seed, faults });
  scheduleSystemEvents(world, world.faults);
  const crashPlan = (world.faults.crashes || []).map((c) => { const [h, m] = c.at.split(':').map(Number); return { at: minOf(c.day, h, m), where: c.where, note: c.note, fired: false }; });
  const stateDir = path.join(out, 'state');
  let sys = new System({ dir: stateDir, release, world, crashPlan });
  const restarts = [];
  const end = days * 1440;
  let weekDumped = 0;
  for (let t = 0; t <= end; t += 5) {
    // planned plain restart (no work in flight)
    for (const c of crashPlan) if (!c.fired && c.where === 'between_steps' && t >= c.at) { c.fired = true; restarts.push({ at: t, where: c.where }); sys = new System({ dir: stateDir, release, world, crashPlan }); sys.now = t; sys.recover(); }
    const evs = world.due(t);
    for (let i = 0; i < evs.length; i++) {
      const ev = evs[i];
      sys.now = Math.max(t - 5, ev.at);
      sys.now = ev.at;
      try { sys.handle(ev); drainReferrals(sys); }
      catch (e) {
        if (!(e instanceof Crash)) throw e;
        restarts.push({ at: sys.now, where: e.where, event: ev.kind });
        sys = new System({ dir: stateDir, release, world, crashPlan });
        sys.now = ev.at;
        sys.recover();
        ev.taken = false; // not acknowledged: the world offers it again
        if (ev.duplicate_delivery) continue;
        world.queue.push(ev === world.queue.find((q) => q === ev) ? { ...ev, id: ev.id } : ev);
      }
    }
    const w = Math.floor(t / (7 * 1440));
    if (w > weekDumped && w <= 4) { weekDumped = w; writeJson(path.join(out, 'memory', `week-${w}.json`), memoryView(sys)); }
  }
  writeJson(path.join(out, 'memory', 'final.json'), memoryView(sys));
  writeJson(path.join(out, 'world.json'), worldView(world));
  writeJson(path.join(out, 'run.json'), { release, seed, faults, days, restarts, costs: sys.store.s.costs, kill: sys.store.s.kill });
  return { sys, world, restarts, out };
}

export function memoryView(sys) {
  // Exported in the brief's field names: superseded_by (the entry that replaced this one) and
  // forget (null, or when and why the value was removed on request).
  const mem = sys.store.snapshot().map(({ replaced_by, forgotten, forgotten_at, forget_reason, ...e }) => ({ ...e, superseded_by: replaced_by, forget: forgotten ? { at: forgotten_at, reason: forget_reason } : null }));
  const by = { prospect: {}, system: {}, business: {} };
  for (const e of mem) { (by[e.scope][e.subject] ||= []).push(e); }
  return { at: sys.nowIso(), release: sys.registry.releaseId, counts: { entries: mem.length, current: mem.filter((e) => !e.superseded_by && !e.forget).length, superseded: mem.filter((e) => e.superseded_by).length, forgotten: mem.filter((e) => e.forget).length }, scopes: by };
}
function worldView(world) {
  return {
    mail: world.mailLog.map((m) => ({ key: m.key, to: m.to, kind: m.kind, at: m.at, subject: m.subject, body: m.body, prices: m.prices, states_limits: m.states_limits, slots: m.slots, price_usd: m.sender_notes.price_usd, claims: m.sender_notes.claims, limits_stated: m.sender_notes.limits_stated, entries: m.sender_notes.entries, message_id: m.message_id })),
    people: Object.fromEntries(Object.values(world.people).map((p) => [p.id, { behavior: p.behavior, decides: p.decides, company: p.company_id, st: p.st }])),
    calendar: world.calendar, orders: world.orders, approvals: world.approvals,
  };
}
