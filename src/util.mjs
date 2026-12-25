// Small shared helpers. No dependencies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
export function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, p); // atomic on one filesystem: a crash leaves the old file or the new one
}
export function appendJsonl(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify(obj) + '\n');
}
export function readJsonl(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
export const sha = (s) => crypto.createHash('sha256').update(typeof s === 'string' ? s : JSON.stringify(s)).digest('hex');
export const shortSha = (s) => sha(s).slice(0, 12);

// Token estimate: 4 characters per token. Used for context budgets and for the scripted model's
// usage figures. It is an estimate, and every document that reports tokens says so.
export const tokens = (s) => Math.ceil((typeof s === 'string' ? s : JSON.stringify(s)).length / 4);

// Seeded PRNG (mulberry32) so a sales week replays exactly for a given seed.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Simulated clock. Minutes since the start of the sales week (Mon 2027-01-04 00:00 UTC, virtual).
export const WEEK_START = Date.UTC(2027, 0, 4, 0, 0, 0);
export const iso = (min) => new Date(WEEK_START + min * 60000).toISOString().replace('.000Z', 'Z');
export const dayOf = (min) => Math.floor(min / 1440) + 1; // day 1..28
export const weekOf = (min) => Math.floor(min / (7 * 1440)) + 1; // week 1..4
export const minOf = (day, hh, mm = 0) => (day - 1) * 1440 + hh * 60 + mm;

export function get(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
export const clone = (o) => JSON.parse(JSON.stringify(o));
export const rel = (p) => path.relative(ROOT, p);
