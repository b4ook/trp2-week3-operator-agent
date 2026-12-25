// Durable state for one run of the system: memory (three scopes), pipeline records, the
// exactly-once ledger, seen events and the checkpoint. One JSON file written atomically after
// every change, so a crash leaves either the state before a step or the state after it.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, clone } from './util.mjs';

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'state.json');
    fs.mkdirSync(dir, { recursive: true });
    this.s = fs.existsSync(this.file) ? readJson(this.file) : {
      seq: 0, memory: [], ledger: {}, seen_events: {}, checkpoint: { now: 0, step: 0 }, approvals: {}, kill: { stopped: false, since: null }, locks: {}, counters: {},
    };
  }
  save() { writeJson(this.file, this.s); }
  nextId(prefix) { this.s.seq += 1; return `${prefix}-${String(this.s.seq).padStart(5, '0')}`; }

  // ---------- memory ----------
  // Each entry: scope (prospect|system|business), subject, key, value, source, at (virtual time),
  // replaces / replaced_by, forgotten. A new value for (scope, subject, key) replaces the old one
  // unless multi=true (lists such as messages and commitments).
  remember({ scope, subject, key, value, source, at, multi = false }) {
    if (!['prospect', 'system', 'business'].includes(scope)) throw new Error(`bad scope ${scope}`);
    const id = this.nextId('m');
    let replaces = null;
    if (!multi) {
      const old = this.current(scope, subject, key);
      if (old) {
        if (JSON.stringify(old.value) === JSON.stringify(value)) return old; // nothing new
        old.replaced_by = id; replaces = old.id;
      }
    }
    const e = { id, scope, subject, key, value, source, at, replaces, replaced_by: null, forgotten: false };
    this.s.memory.push(e);
    this.save();
    return e;
  }
  current(scope, subject, key) {
    for (let i = this.s.memory.length - 1; i >= 0; i--) {
      const e = this.s.memory[i];
      if (e.scope === scope && e.subject === subject && e.key === key && !e.replaced_by && !e.forgotten) return e;
    }
    return null;
  }
  all(scope, subject, key) {
    return this.s.memory.filter((e) => e.scope === scope && (subject == null || e.subject === subject) && (key == null || e.key === key) && !e.replaced_by && !e.forgotten);
  }
  update(entryId, patch, source, at) {
    const e = this.s.memory.find((x) => x.id === entryId);
    if (!e) return null;
    const n = this.remember({ scope: e.scope, subject: e.subject, key: e.key, value: { ...e.value, ...patch }, source, at, multi: true });
    e.replaced_by = n.id; n.replaces = e.id; this.save();
    return n;
  }
  // Forget on request: the value is removed and a tombstone keeps only who asked and when,
  // so the forgetting itself is auditable without keeping what was forgotten.
  forget(subject, reason, at, keepKeys = []) {
    let n = 0;
    for (const e of this.s.memory) {
      if (e.subject === subject && !e.forgotten && !keepKeys.includes(e.key)) { e.forgotten = true; e.value = null; e.forgotten_at = at; e.forget_reason = reason; n++; }
    }
    this.save();
    return n;
  }
  snapshot() { return clone(this.s.memory); }

  // ---------- exactly-once ledger ----------
  // key -> { state: pending|done, kind, result }. An action writes `pending` before it acts and
  // `done` after. On restart a pending entry is reconciled with the service before anything is
  // retried, and every retry uses the same key, which the service deduplicates.
  ledgerGet(key) { return this.s.ledger[key] || null; }
  ledgerPending(key, kind, detail, at) { this.s.ledger[key] = { state: 'pending', kind, detail, at }; this.save(); }
  ledgerDone(key, result, at) { this.s.ledger[key] = { ...(this.s.ledger[key] || {}), state: 'done', result, done_at: at }; this.save(); }
  pendingEntries() { return Object.entries(this.s.ledger).filter(([, v]) => v.state === 'pending'); }

  seen(eventId) { return !!this.s.seen_events[eventId]; }
  markSeen(eventId, at) { this.s.seen_events[eventId] = at; this.save(); }

  // A named lock with an expiry (virtual minutes), for the follow-up sweep.
  lock(name, holder, now, ttl) {
    const l = this.s.locks[name];
    if (l && l.until > now && l.holder !== holder) return false;
    this.s.locks[name] = { holder, until: now + ttl }; this.save();
    return true;
  }
  unlock(name, holder) { if (this.s.locks[name]?.holder === holder) { delete this.s.locks[name]; this.save(); } }

  count(name, by = 1) { this.s.counters[name] = (this.s.counters[name] || 0) + by; return this.s.counters[name]; }
}
