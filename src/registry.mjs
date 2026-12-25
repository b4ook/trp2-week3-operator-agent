// Registries: owners, products and agents are JSON entries checked against JSON schemas.
// An entry that fails its schema is never read by an agent (it is reported and left out).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, shortSha, clone } from './util.mjs';

const DIR = path.join(ROOT, 'registries');

// A small JSON Schema subset: type, required, properties, additionalProperties:false, enum,
// items, minItems, pattern, minimum, maximum, const. Enough for our schemas, and no dependency.
export function validate(schema, value, at = '$') {
  const errs = [];
  const t = schema.type;
  const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v);
  if (t) {
    const ok = (Array.isArray(t) ? t : [t]).some((x) => x === typeOf(value) || (x === 'number' && typeof value === 'number'));
    if (!ok) return [`${at}: expected ${t}, got ${typeOf(value)}`];
  }
  if (schema.const !== undefined && value !== schema.const) errs.push(`${at}: must be ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${at}: ${JSON.stringify(value)} not in ${schema.enum.join('|')}`);
  if (schema.pattern && typeof value === 'string' && !new RegExp(schema.pattern).test(value)) errs.push(`${at}: does not match ${schema.pattern}`);
  if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${at}: below ${schema.minimum}`);
  if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${at}: above ${schema.maximum}`);
  if (schema.minItems !== undefined && Array.isArray(value) && value.length < schema.minItems) errs.push(`${at}: needs at least ${schema.minItems} items`);
  if (schema.items && Array.isArray(value)) value.forEach((v, i) => errs.push(...validate(schema.items, v, `${at}[${i}]`)));
  if (schema.properties && value && typeof value === 'object' && !Array.isArray(value)) {
    for (const r of schema.required || []) if (!(r in value)) errs.push(`${at}: missing ${r}`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties[k]) errs.push(...validate(schema.properties[k], v, `${at}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${at}: unknown field ${k}`);
    }
  }
  return errs;
}

function loadKind(kind) {
  const schema = readJson(path.join(DIR, 'schemas', `${kind}.schema.json`));
  const dir = path.join(DIR, `${kind}s`);
  const entries = {};
  const rejected = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const entry = readJson(path.join(dir, f));
    const errors = validate(schema, entry);
    const key = `${entry.id}@${entry.version}`;
    if (errors.length) rejected.push({ file: `registries/${kind}s/${f}`, key, errors });
    else entries[key] = { ...entry, _file: `registries/${kind}s/${f}`, _hash: shortSha(entry) };
  }
  return { entries, rejected };
}

// Agent records inherit from a base record: the instance overrides only what differs.
// Fields named in the base's `locked` list cannot be overridden (rules that must hold for every agent).
function resolveAgent(entries, key, seen = new Set()) {
  const rec = entries[key];
  if (!rec) throw new Error(`agent ${key} not in the registry (or rejected by its schema)`);
  if (!rec.extends) return clone(rec);
  if (seen.has(key)) throw new Error(`agent inheritance loop at ${key}`);
  seen.add(key);
  const base = resolveAgent(entries, rec.extends, seen);
  const out = { ...base, ...clone(rec) };
  for (const f of base.locked || []) out[f] = base[f];
  // tools and skills merge: an instance adds to the base, it cannot remove the base's never-tier tools
  out.tools = { ...(base.tools || {}), ...(rec.tools || {}) };
  for (const [t, tier] of Object.entries(base.tools || {})) if (tier === 'never') out.tools[t] = 'never';
  out.skills = [...new Set([...(base.skills || []), ...(rec.skills || [])])];
  out.evals = [...new Set([...(base.evals || []), ...(rec.evals || [])])];
  out.abstract = rec.abstract || false;
  return out;
}

export class Registry {
  constructor(release = 'v2') {
    this.owners = loadKind('owner');
    this.products = loadKind('product');
    this.agents = loadKind('agent');
    this.releaseId = release;
    this.release = readJson(path.join(DIR, 'releases', `${release}.json`));
  }
  get rejected() { return [...this.owners.rejected, ...this.products.rejected, ...this.agents.rejected]; }
  // Several versions of one entry can be in a release; the one in force at virtual time `now`
  // is the newest whose effective_from has passed. That is how an owner's mid-week change applies
  // from the moment it is made, with no code change.
  _current(kind, keys, id, now) {
    const c = keys.map((k) => this[kind].entries[k]).filter((e) => e && e.id === id && (e.effective_from == null || Date.parse(e.effective_from) <= Date.parse(now)));
    c.sort((a, b) => (a.effective_from ? Date.parse(a.effective_from) : 0) - (b.effective_from ? Date.parse(b.effective_from) : 0));
    return c.length ? clone(c[c.length - 1]) : null;
  }
  owner(now = '9999') { return this._current('owners', this.release.owners, this.release.owner_id, now); }
  products_(now = '9999') {
    const ids = [...new Set(this.release.products.map((k) => k.split('@')[0]))];
    return ids.map((id) => this._current('products', this.release.products, id, now)).filter((p) => p && p.status === 'live');
  }
  product(id, now = '9999') { return this.products_(now).find((p) => p.id === id); }
  agent(id) { return resolveAgent(this.agents.entries, this.release.agents[id]); }
  agentIds() { return Object.keys(this.release.agents); }
  // Every message records which entry versions it used (so each claim traces to the entry that was true then).
  stamp(productId, now) {
    const o = this.owner(now);
    const p = productId ? this.product(productId, now) : null;
    return { release: this.releaseId, owner: `${o.id}@${o.version}#${o._hash}`, product: p ? `${p.id}@${p.version}#${p._hash}` : null };
  }
}
