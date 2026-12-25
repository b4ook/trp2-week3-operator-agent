// JSONL log for the Sim Hours adapter. Every line passes through redact(): no token, key, secret,
// bearer header or token-like URL parameter is written, at any depth.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../util.mjs';

export const logDir = process.env.LOG_DIR || path.join(ROOT, 'var', 'simhours');
try { fs.mkdirSync(logDir, { recursive: true }); } catch { /* logging falls back to the console */ }
export const logFile = path.join(logDir, `run-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);

// ---------- redaction ----------
const SECRET_VALUES = new Set();
// Register a value that must never appear in a log line (door tokens, the relay key).
export function addSecret(v) {
  if (typeof v !== 'string') return;
  const s = v.replace(/^\s*(bearer|token|basic)\s+/i, '').trim();
  if (s.length >= 8) SECRET_VALUES.add(s);
}

export const SECRET_KEY = /(token|secret|bearer|authori[sz]ation|^auth$|password|passwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|cookie|relay[_-]?key|session[_-]?key|^key$)/i;
const NOT_SECRET_KEY = /^(idempotency_?key|token_paths|key_paths|tokens_used|max_tokens|input_tokens|output_tokens|token_count|tokens_found|has_token)$/i;
export const isSecretKey = (k) => SECRET_KEY.test(String(k)) && !NOT_SECRET_KEY.test(String(k));

export function redactString(s) {
  let out = String(s);
  for (const v of SECRET_VALUES) if (out.includes(v)) out = out.split(v).join('[redacted]');
  out = out.replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{4,}/gi, '$1 [redacted]');
  out = out.replace(/\b(sk|pk|rk|ghp|gho|ghs|xox[abprs])[-_][A-Za-z0-9_-]{8,}/g, '[redacted]');
  out = out.replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}(\.[A-Za-z0-9_-]*)?/g, '[redacted-jwt]');
  out = out.replace(/([?&#;][^=&#\s"'<>]*(token|key|secret|auth|sig|signature|access|code|password|credential|session)[^=&#\s"'<>]*=)[^&#\s"'<>]+/gi, '$1[redacted]');
  out = out.replace(/(https?:\/\/)[^/\s:@"']+:[^/\s@"']+@/gi, '$1[redacted]@');
  return out;
}

export function redact(x, secret = false, depth = 0, seen = new WeakSet()) {
  if (x == null) return x;
  if (typeof x === 'string') return secret ? `[redacted ${x.length} chars]` : redactString(x);
  if (typeof x === 'bigint') return String(x);
  if (typeof x !== 'object') return x;
  if (seen.has(x) || depth > 14) return '[…]';
  seen.add(x);
  if (x instanceof Error) return redactString(String(x.message || x));
  if (Array.isArray(x)) return x.map((v) => redact(v, secret, depth + 1, seen));
  const out = {};
  for (const [k, v] of Object.entries(x)) out[k] = redact(v, secret || isSecretKey(k), depth + 1, seen);
  return out;
}

// Keys and types only, never values: used to learn the real argument shapes from a practice run.
export function shapeOf(x, depth = 0, key = '') {
  if (x === null) return 'null';
  if (Array.isArray(x)) return x.length ? [shapeOf(x[0], depth + 1, key), `(${x.length} items)`] : '[] (0 items)';
  if (typeof x === 'object') {
    if (depth > 6) return 'object';
    const out = {};
    for (const [k, v] of Object.entries(x).slice(0, 60)) out[k] = shapeOf(v, depth + 1, k);
    return out;
  }
  if (typeof x === 'string') {
    if (isSecretKey(key)) return `string(secret, ${x.length} chars)`;
    if (/^https?:\/\//i.test(x)) return 'string(url)';
    if (/^\d{4}-\d\d-\d\d/.test(x)) return 'string(time)';
    return `string(${x.length} chars)`;
  }
  return typeof x;
}

// ---------- the log itself ----------
export const logHooks = []; // tests read the written lines from here

export function log(kind, data = {}) {
  let line;
  try {
    line = JSON.stringify({ t: new Date().toISOString(), kind, ...redact(data) });
    for (const v of SECRET_VALUES) if (line.includes(v)) line = line.split(v).join('[redacted]');
  } catch (e) {
    line = JSON.stringify({ t: new Date().toISOString(), kind, log_error: String(e.message) });
  }
  try { if (process.env.SIMHOURS_NO_LOG !== '1') fs.appendFileSync(logFile, line + '\n'); } catch { /* never crash on a log write */ }
  for (const h of logHooks) { try { h(line); } catch { /* ignore */ } }
  if (process.env.QUIET !== '1') console.log(line.length > 400 ? line.slice(0, 400) + '…' : line);
}
