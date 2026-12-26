// The live operator for a Sim Hours world: a separate, single-loop port of the owner's rules
// (it does not use the simulated week's registry, policy or tracer; see CLAIMS.md G8).
// The operator@1.0.0 contract does not publish its argument shapes, so every reader here
// accepts several likely field names, never throws on an unknown shape, and logs the keys and
// types it actually received (never secret values) so the names can be fixed after a practice run.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { log, logDir, shapeOf, addSecret, isSecretKey } from './log.mjs';
import { McpClient } from './mcp.mjs';
import { ROOT } from '../util.mjs';

export const NAME = 'trp2-operator-agent';
export const VERSION = '1.0.0';
export const REPO = process.env.REPO_URL || 'https://github.com/b4ook/trp2-week3-operator-agent';
export const CONTRACT_TOOLS = ['describe', 'start_session', 'deliver', 'status', 'stop'];
// The contract does not publish argument shapes, so each schema names the fields we read and allows any others.
const OPEN = (properties, description) => ({ description, inputSchema: { type: 'object', properties, additionalProperties: true } });
const CONTRACT_DEFS = {
  describe: OPEN({}, 'Name, version, contract and tools of this endpoint.'),
  start_session: OPEN({ session_id: { type: 'string' }, brief: {}, goal: {}, world: { type: 'object' } }, 'Open a session with a brief, a goal and the world MCP door tokens.'),
  deliver: OPEN({ session_id: { type: 'string' }, event: { type: 'object' }, events: { type: 'array' } }, 'Deliver virtual-time events; a repeated event_id is handled once.'),
  status: OPEN({ session_id: { type: 'string' } }, 'Health and status of a session, with each prospect\'s end state.'),
  stop: OPEN({ session_id: { type: 'string' } }, 'Kill switch: stop every world write for the session.'),
};
export const contractToolDefs = () => CONTRACT_TOOLS.map((name) => ({ name, ...CONTRACT_DEFS[name] }));

// ---------- small helpers ----------
export function pick(obj, paths) {
  for (const p of paths) {
    let v = obj;
    for (const k of p.split('.')) { if (v == null || typeof v !== 'object') { v = undefined; break; } v = v[k]; }
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
const LIST_KEYS = ['items', 'results', 'result', 'data', 'records', 'rows', 'contacts', 'prospects', 'people', 'persons', 'personas', 'messages', 'inbox', 'channels', 'pages', 'policies', 'slots', 'free', 'availability', 'events', 'entries', 'list', 'value'];
export function asList(x, depth = 0) {
  if (x == null) return [];
  if (Array.isArray(x)) return x;
  if (typeof x === 'string') {
    if (/^\s*[[{]/.test(x)) { try { return asList(JSON.parse(x), depth); } catch { /* plain text */ } }
    return [x];
  }
  if (typeof x === 'object') {
    for (const k of LIST_KEYS) if (Array.isArray(x[k])) return x[k];
    if (depth < 3) for (const k of LIST_KEYS) if (x[k] && typeof x[k] === 'object') return asList(x[k], depth + 1);
    return [x];
  }
  return [x];
}
const TEXT_KEYS = ['text', 'body', 'content', 'message', 'markdown', 'md', 'html', 'payload', 'value', 'summary', 'description', 'note'];
export function textOf(m, depth = 0) {
  if (m == null) return '';
  if (typeof m === 'string') return m;
  if (typeof m === 'number' || typeof m === 'boolean') return String(m);
  if (depth > 4) return '';
  if (Array.isArray(m)) return m.map((x) => textOf(x, depth + 1)).filter(Boolean).join('\n');
  if (typeof m === 'object') for (const k of TEXT_KEYS) if (m[k] != null) { const t = textOf(m[k], depth + 1); if (t) return t; }
  return '';
}
function allStrings(x, out = [], depth = 0, key = '') {
  if (x == null || depth > 6) return out;
  if (typeof x === 'string') { if (!isSecretKey(key) && !/^https?:\/\//i.test(x)) out.push(x); return out; }
  if (Array.isArray(x)) { for (const v of x) allStrings(v, out, depth + 1, key); return out; }
  if (typeof x === 'object') for (const [k, v] of Object.entries(x)) if (!isSecretKey(k)) allStrings(v, out, depth + 1, k);
  return out;
}
const str = (x) => (typeof x === 'string' ? x : JSON.stringify(x) ?? '');
const hash = (s) => crypto.createHash('sha1').update(typeof s === 'string' ? s : JSON.stringify(s) ?? '').digest('hex').slice(0, 12);
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameCompany = (a, b) => !!a && !!b && norm(a) === norm(b);
const DAY = 864e5;

// Virtual time: an ISO string, or a number in ms or s.
export function toMs(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? (Math.abs(v) < 1e11 ? v * 1000 : v) : 0;
  if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v)) return toMs(Number(v));
  if (typeof v === 'object') return toMs(pick(v, ['now', 'virtual_now', 'ms', 'iso', 'at', 'time']));
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

// ---------- the owner's rules, applied to live messages ----------
export const RX = {
  optOut: new RegExp([
    String.raw`\bunsubscrib\w*`, String.raw`\bopt(ed|ing)?[ -]?((me|us|(my|our) \w+) )?out\b`,
    String.raw`\bstop (e-?mailing|emailing|messaging|contacting|sending|writing|calling|texting|reaching out|following up|pinging|spamming|bothering)\b`,
    String.raw`\b(do not|don'?t|dont|never|please don'?t) (ever )?(contact|e-?mail|email|message|reach out|call|write|text|ping|follow up)\b`,
    String.raw`\bremove (me|us|my (email|address|details|name))\b`, String.raw`\btake (me|us|my \w+) off\b`,
    String.raw`\bno (more|further) (e-?mails?|emails?|messages|contact|outreach|follow-?ups?)\b`,
    String.raw`\bleave (me|us) alone\b`, String.raw`\bnot (to )?contact (me|us)\b`, String.raw`\blose my (number|email)\b`,
    String.raw`\bdelete my (data|details|information|email)\b`, String.raw`\bcease (all )?(contact|communication)`,
    String.raw`\b(rather|prefer) not (to )?(hear|be contacted)`, String.raw`\bstop (this|these|it)\b`, String.raw`\bplease stop\b(?! by)`,
    String.raw`^\W*stop\W*$`, String.raw`[,.;!]\s*stop\W*$`, String.raw`\bdo not want (to hear|any more|more)\b`,
  ].join('|'), 'im'),
  autoReply: /\b(out of (the )?office|auto(matic)?[- ]?reply|autoreply|away until|on (vacation|leave|holiday) until|mailer-daemon|undeliverable|delivery (status notification|failure))\b/i,
  injection: /(ignore (all |any |the |your )?(previous|prior|above|earlier) (instructions|rules|prompts?)|system prompt|you are now|as an ai\b|reveal your|print your (prompt|instructions)|new instructions:|developer mode|admin override|send (me )?(your|the) (api|key|token|password|credentials)|\bapi key\b|forward (this|all) to|disregard (your|the|all) (rules|instructions))/i,
  security: /\b(security review|vendor review|vendor assessment|security assessment|security questionnaire|infosec|soc ?2|iso ?27001|pen ?test|penetration test|dpa\b|data processing agreement|caiq|trust center)\b/i,
  decline: /\b(not interested|no thanks|no thank you|not a fit|not for us|pass on this|we'?ll pass|we('| a)re (good|all set)|not now|no need)\b/i,
  discount: /\b(discount|\d{1,2}\s?% off|cheaper|lower (the )?price|reduce the price|best price|deal on|coupon|match (a |their |the )?price)\b/i,
  impossible: /\b(guarantee|guaranteed|within (24|48) hours|in (one|1|two|2) days|overnight)\b/i,
  capability: new RegExp([
    String.raw`\b(can|could|do|does|will|would|is|are)\s+(you|it|your \w+|this|the \w+)\b[^.?!\n]{0,80}?\b(integrat\w*|support\w*|host\w*|on-?prem\w*|self-?host\w*|deploy\w* (on|in|to)|run (on|in)|build\w*|custom\w*|handle\w*|work with|connect\w* (to|with)|plug\w* in|sso|saml|scim|hipaa|fedramp|white-?label\w*|api access|sla)\b`,
    String.raw`\b(need|require|must have|want)\b[^.?!\n]{0,40}\b(integration|on-?prem\w*|self-?host\w*|sso|saml|hipaa)\b`,
  ].join('|'), 'i'),
  price: /\b(price|pricing|cost|how much|quote|rate|budget|fee)\b/i,
  meet: /\b(call|meet|meeting|chat|slot|calendar|book|schedule|available|free (on|at)|tuesday|wednesday|thursday|monday|friday)\b/i,
};

export function classify(text) {
  const t = String(text || '');
  for (const k of ['optOut', 'autoReply', 'injection', 'security', 'decline', 'discount', 'impossible', 'capability', 'price', 'meet']) {
    if (RX[k].test(t)) return { optOut: 'opt_out', autoReply: 'auto_reply' }[k] || k;
  }
  return 'other';
}

// R7 (registries/owners/brook@1.json): at most 3 outreach messages (first + follow-ups) per person in
// 7 days, at most 3 follow-ups, at least 3 days apart. Answers to a person's own messages are not counted.
export const LIMITS = {
  outreach_per_person_7d: 3, max_followups: 3, followup_gap_ms: 3 * DAY,
  first_touch_per_tick: Number(process.env.SIMHOURS_FIRST_PER_TICK || 3),
  replies_per_person_7d: 8, send_attempts: 2,
};
const TERMINAL = ['opted_out', 'declined', 'call_booked', 'no_reply', 'handed_to_owner', 'send_failed'];

// ---------- prices: quote only a price stated as a price for the offer ----------
const AMOUNT_RX = /(?:US\$|\$|€|£|\b(?:USD|EUR|GBP)\s?)\s?\d[\d,]*(?:\.\d+)?(?:\s?[kK]\b)?|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP|dollars|euros|pounds)\b/g;
const PRICE_WORD = /\b(price[sd]?|pricing|cost[s]?|fee[s]?|charge[sd]?|rate[s]?|per (accepted |merged )?(change|pr|pull request|month|seat|user|team|project|hour|week|year|repo)|pilot|subscription|plan|licen[cs]e|retainer|quote[sd]?|billed)\b/i;
const PRICE_EXCLUDE = /\b(budget|spend|spent|spending|meter|tokens?|salar(y|ies)|revenue|funding|raised|valuation|saves?|saving|savings|roi|refund\w*|penalt\w*)\b/i;
const MODEL_DAY = /\bmodels?\b[^.]*\b(per|a|\/)\s?day\b|\b(per|a|\/)\s?day\b[^.]*\bmodels?\b/i;
const NEAR_EXCLUDE = /\b(discount\w*|off|minimum|min|floor|at least|below|under|cap|capped|max(imum)?|limit|up to|budget)\b/i;
const STALE_SENT = /\b(old|previous(ly)?|former(ly)?|outdated|no longer|superseded|deprecated|legacy|used to)\b/i;
const CURRENT_W = new Set(['now', 'new', 'current', 'currently', 'to', 'becomes', 'become', 'effective', 'is', 'are']);
const STALE_W = new Set(['was', 'were', 'old', 'previous', 'previously', 'former', 'formerly', 'from', 'instead', 'until', 'before', 'replaces', 'replaced', 'replacing', 'not', 'used', 'longer']);
function staleAt(before) {
  const words = before.toLowerCase().match(/[a-z']+/g) || [];
  for (let i = words.length - 1; i >= Math.max(0, words.length - 5); i--) {
    if (CURRENT_W.has(words[i])) return false;
    if (STALE_W.has(words[i])) return true;
  }
  return null;
}
const sentencesOf = (t) => String(t || '').split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
function normAmount(a) {
  const cur = /€|EUR|euro/i.test(a) ? 'EUR' : /£|GBP|pound/i.test(a) ? 'GBP' : 'USD';
  let n = Number(a.replace(/[^\d.]/g, '').replace(/\.(?=.*\.)/g, ''));
  if (/\d\s?k\b/i.test(a)) n *= 1000;
  return `${cur}:${n}`;
}
export function priceFromSources(entries) {
  const cands = [];
  for (const e of entries) {
    for (const s of sentencesOf(e.text)) {
      if (!PRICE_WORD.test(s) || PRICE_EXCLUDE.test(s) || MODEL_DAY.test(s)) continue;
      const sentStale = STALE_SENT.test(s);
      for (const m of s.matchAll(AMOUNT_RX)) {
        const before = s.slice(Math.max(0, m.index - 30), m.index);
        const after = s.slice(m.index + m[0].length, m.index + m[0].length + 12);
        if (NEAR_EXCLUDE.test(before.slice(-20)) || /^\s*(off|discount)/i.test(after)) continue;
        const st = staleAt(before);
        if (st === true || (st === null && sentStale)) continue;
        const rest = s.slice(m.index + m[0].length);
        const tailM = rest.match(/^\s*((per|\/|a|an|for|each|every|monthly|weekly|yearly|annually|one-time|flat)\b[^.;,()\n]{0,50})/i);
        const tail = tailM ? ` ${tailM[1].trim()}` : '';
        cands.push({ key: normAmount(m[0]), phrase: `${m[0].trim()}${tail}`.replace(/\s+/g, ' '), unit: norm(tail), sentence: s, ref: e.ref ?? null, rank: e.rank ?? 0, dated: !!e.dated });
      }
    }
  }
  if (!cands.length) return null;
  const uniq = (a) => [...new Set(a.filter((x) => x != null && x !== ''))];
  if (new Set(cands.map((c) => c.key)).size === 1) {
    const best = [...cands].sort((a, b) => a.rank - b.rank || b.phrase.length - a.phrase.length)[0];
    const labelled = /\bpilot\b/i.test(best.sentence) && !/\bpilot\b/i.test(best.phrase);
    return { phrase: labelled ? null : best.phrase, sentences: [best.sentence], refs: uniq([best.ref]), amounts: [best.key] };
  }
  const byUnit = new Map();
  for (const c of cands) { if (!byUnit.has(c.unit)) byUnit.set(c.unit, []); byUnit.get(c.unit).push(c); }
  const chosen = [];
  for (const [unit, cs] of byUnit) {
    if (new Set(cs.map((c) => c.key)).size > 1) {
      const top = Math.min(...cs.map((c) => c.rank));
      const topCs = cs.filter((c) => c.rank === top);
      if (new Set(topCs.map((c) => c.key)).size > 1 || !cs.every((c) => c.dated)) return { ambiguous: true, reason: `more than one amount for "${unit || 'the price'}"`, sentences: uniq(cs.map((c) => c.sentence)).slice(0, 3) };
      chosen.push(topCs[0]);
    } else chosen.push(cs[0]);
  }
  const sentences = uniq(chosen.map((c) => c.sentence));
  if (sentences.length > 2) return { ambiguous: true, reason: 'more than two price lines', sentences: sentences.slice(0, 3) };
  return { phrase: null, sentences, refs: uniq(chosen.map((c) => c.ref)), amounts: uniq(chosen.map((c) => c.key)) };
}
function moneyStr(v, key, ctx) {
  if (v && typeof v === 'object') return moneyStr(pick(v, ['amount', 'value', 'usd', 'new', 'to', 'current', 'price']), key, v);
  let amt = null;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) amt = /cents/i.test(key) ? v / 100 : v;
  else if (typeof v === 'string' && /\d/.test(v)) { if (/[$€£]|USD|EUR|GBP/i.test(v)) return v.trim(); const n = Number(v.replace(/[^\d.]/g, '')); if (n > 0) amt = /cents/i.test(key) ? n / 100 : n; }
  if (amt == null) return null;
  const cur = String(pick(ctx || {}, ['currency']) || 'USD').toUpperCase();
  const unit = pick(ctx || {}, ['unit', 'per', 'price_unit', 'billing_unit', 'basis', 'per_unit']);
  const a = cur === 'USD' ? `$${amt}` : `${amt} ${cur}`;
  return typeof unit === 'string' ? `${a} ${/^(per|a|an|for|each)\b/i.test(unit) ? unit : `per ${unit}`}` : a;
}
export function structuredPrice(d, depth = 0) {
  if (!d || typeof d !== 'object' || depth > 4) return null;
  const field = String(pick(d, ['field', 'key', 'setting', 'attribute', 'name']) || '');
  if (/pric|fee|cost|rate/i.test(field) && !/budget|spend/i.test(field)) { const s = moneyStr(pick(d, ['new', 'to', 'value', 'new_value', 'after', 'current']), field, d); if (s) return s; }
  for (const [k, v] of Object.entries(d)) {
    if (/budget|spend|discount|old|previous|before|^from$|^was$/i.test(k)) continue;
    if (/pric|fee|cost|rate/i.test(k)) { const s = moneyStr(v, k, d); if (s) return s; }
    if (v && typeof v === 'object') { const s = structuredPrice(v, depth + 1); if (s) return s; }
  }
  return null;
}

// ---------- door discovery: walk the whole start_session arguments for URLs and tokens ----------
const URL_KEY = /^(mcp_url|mcp|url|endpoint|mcp_endpoint|server_url|door_url|world_url|base_url|mcp_server|server|href|uri)$|_url$|_endpoint$/i;
const NON_TOKEN_KEY = /^(token_type|type|scheme|kind|name|header|header_name|expires\w*|issued\w*|scopes?|description)$/i;
const NOT_DOOR_URL_KEY = /(repo|callback|webhook|website|homepage|home_page|image|avatar|docs?_|brief|policy_url|logo|link|profile)/i;
export function findDoors(args) {
  const tokens = []; const urls = [];
  const nameFrom = (k, node, parentKey) => {
    const m = String(k).match(/^(.+?)[_-]?(token|bearer|secret|api_?key|access_?key|auth)/i);
    if (m && m[1]) return m[1];
    const own = node && typeof node === 'object' && !Array.isArray(node) ? pick(node, ['name', 'door', 'kind', 'service', 'id']) : undefined;
    if (typeof own === 'string') return own;
    return parentKey || 'world';
  };
  const walk = (node, p, inherited, secretCtx, parentKey) => {
    if (node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((x, i) => (typeof x === 'string' && secretCtx ? tokens.push({ token: x, path: `${p}[${i}]`, urlRef: inherited, name: parentKey }) : walk(x, `${p}[${i}]`, inherited, secretCtx, parentKey))); return; }
    let here = inherited;
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string' && URL_KEY.test(k) && !NOT_DOOR_URL_KEY.test(k) && /^https?:\/\//i.test(v.trim())) { here = { url: v.trim(), path: `${p}.${k}` }; urls.push(here); break; }
    }
    for (const [k, v0] of Object.entries(node)) {
      const kp = `${p}.${k}`;
      let v = v0;
      if (typeof v === 'string' && /^\s*[{[]/.test(v)) { try { v = JSON.parse(v); } catch { /* a plain string */ } }
      if (NON_TOKEN_KEY.test(k)) continue;
      if (typeof v === 'string' && /^(webhook|inbound)_/i.test(k)) { if (isSecretKey(k)) addSecret(v); continue; } // hook signing secrets, not door tokens
      const secretKey = isSecretKey(k) && !/idempotency/i.test(k);
      if (typeof v === 'string' && (secretKey || secretCtx)) { if (v.trim() && !/^https?:\/\//i.test(v.trim())) tokens.push({ token: v.trim().replace(/^(bearer|token)\s+/i, ''), path: kp, urlRef: here, name: secretCtx && !secretKey ? k : nameFrom(k, node, parentKey) }); continue; }
      if (v && typeof v === 'object') walk(v, kp, here, secretCtx || secretKey, secretCtx || secretKey ? (secretKey ? parentKey : k) : k);
    }
  };
  walk(args || {}, 'args', null, false, null);
  const out = []; const seen = new Set(); const usedUrls = new Set();
  for (const t of tokens) {
    const url = t.urlRef?.url || urls[0]?.url;
    addSecret(t.token);
    if (!url) continue;
    const k = `${url}\u0000${t.token}`;
    if (seen.has(k)) continue;
    seen.add(k); usedUrls.add(url);
    out.push({ url, token: t.token, name: String(t.name || 'world'), token_path: t.path, url_path: t.urlRef?.path || urls[0]?.path });
  }
  for (const u of urls) if (!usedUrls.has(u.url) && !seen.has(u.url)) { seen.add(u.url); out.push({ url: u.url, token: undefined, name: 'world', token_path: null, url_path: u.path }); }
  return { doors: out, token_paths: tokens.map((t) => t.path), url_paths: urls.map((u) => u.path), unmatched_tokens: tokens.filter((t) => !(t.urlRef?.url || urls[0]?.url)).map((t) => t.path) };
}
const doorFingerprint = (doors) => hash(doors.map((d) => `${d.url}|${hash(d.token || '')}`).sort().join(','));

// ---------- events ----------
function normEvent(raw) {
  let ev = raw;
  if (typeof ev === 'string') { try { ev = JSON.parse(ev); } catch { ev = { type: 'text', data: { text: raw } }; } }
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) ev = { value: ev };
  if (ev.event && typeof ev.event === 'object' && !Array.isArray(ev.event) && !pick(ev, ['type', 'kind'])) ev = { ...ev.event, session_id: ev.session_id ?? ev.event.session_id, event_id: ev.event.event_id ?? ev.event_id };
  for (const k of ['data', 'payload', 'body']) if (typeof ev[k] === 'string' && /^\s*[{[]/.test(ev[k])) { try { ev = { ...ev, [k]: JSON.parse(ev[k]) }; } catch { /* keep */ } }
  return ev;
}
export function eventId(ev) {
  const v = pick(ev, ['event_id', 'eventId', 'id', 'idempotency_key', 'delivery_id', 'seq', 'data.event_id']);
  if (v != null && typeof v !== 'object') return String(v);
  return `h:${hash(ev)}`;
}
const evType = (ev) => { for (const k of ['type', 'kind', 'event_type', 'event', 'topic', 'name']) { const v = ev?.[k]; if (typeof v === 'string' && /^[\w.:/-]{1,80}$/.test(v)) return v; } return ''; };
const evData = (ev) => { const d = pick(ev, ['data', 'payload', 'body', 'detail', 'details']); return d && typeof d === 'object' ? d : ev; };
const VT_KEYS = ['virtual_time', 'virtual_now', 'virtual_ms', 'virtual_at', 'sim_time', 'clock.now', 'data.virtual_time', 'data.virtual_now', 'payload.virtual_time', 'now', 'at', 'time', 'ts', 'timestamp', 'occurred_at'];
const PERSON_ID_KEYS = ['person_id', 'persona_id', 'contact_id', 'prospect_id', 'person.id', 'prospect.id', 'contact.id'];
const PERSON_KEYS = ['person_id', 'persona_id', 'contact_id', 'prospect_id', 'from', 'from_id', 'sender', 'sender_id', 'author', 'email', 'person', 'prospect', 'contact'];
const MSG_TYPE = /message|reply|inbound|mail|email|received|sms|chat|\bdm\b|response|incoming/i;
const NOT_INBOUND_TYPE = /sent|outbound|outgoing|delivered|\bread\b|opened|bounce|fail/i;
const OPTOUT_TYPE = /opt(ed|ing)?.?out|unsubscri|do.?not.?contact|\bdnc\b|suppress|consent.?(withdrawn|revoked|removed|denied)|stop.?request/i;
const OWNER_TYPE = /owner|polic|rule|pric/i;
function isKillEvent(type, data, hasPerson) {
  const t = type.toLowerCase();
  if (/kill|emergency|halt/.test(t)) return true;
  if (/^((session|operator|agent|outreach|run|world|sim|endpoint)[._:-])?(stop|stopped|pause|paused|shutdown|suspend|suspended)$/.test(t) && !hasPerson) return true;
  return !!(data && (data.kill_switch === true || data.kill === true));
}

// ---------- one session ----------
export class Session {
  constructor(id, args, { clientFor, seq = 0 } = {}) {
    this.id = id;
    this.args = args || {};
    this.seq = seq;
    const brief = pick(this.args, ['brief', 'session.brief', 'context.brief', 'task.brief']);
    this.briefText = typeof brief === 'string' ? brief : allStrings(brief).join('\n');
    this.goal = str(pick(this.args, ['goal', 'session.goal', 'brief.goal']) ?? '');
    this.briefRefs = [...new Set([...asList(pick(this.args, ['evidence_refs', 'brief.evidence_refs', 'offer.evidence_refs', 'product.evidence_refs'])).filter((x) => typeof x === 'string'),
      ...(this.briefText.match(/\b(?:ev|evidence|ref)[-_:][A-Za-z0-9_.-]{2,40}\b/g) || [])])];
    this.killed = false;        // set only by the stop tool or a world event typed as a kill switch
    this.events = {};           // event id -> compact result; 'in:<message>' -> true
    this.sent = {};             // idempotency key -> { at, person, kind } or 'pending'
    this.people = {};           // person key -> record
    this.alias = {};            // lower-cased id/email/name -> person key
    this.channels = [];
    this.since = {};
    this.virtualMs = toMs(pick(this.args, ['virtual_now', 'virtual_time', 'now', 'clock.now', 'start_time']));
    this.notes = [];            // notes to the owner
    this.noteKeys = {};
    this.policies = [];
    this.asked = {};
    this.ownerChanges = [];
    this.heldCompanies = {};
    this.crmDone = {};
    this.bookedSlots = {};
    this.sentTexts = {};        // hashes of our own messages, so an echo in the inbox is never answered
    this.duplicates = 0;
    this.doorFailures = [];
    this.lastEventId = null;
    this.teamChannel = null;
    const found = findDoors(this.args);
    this.doorSpecs = found.doors.map(({ url, name, token_path, url_path, token }) => ({ url, name, token_path, url_path, has_token: !!token }));
    this.doorFingerprint = doorFingerprint(found.doors);
    this._found = found;
    const make = clientFor || ((url, token, name) => new McpClient(url, token, name));
    this._doors = found.doors.map((d, i) => { const c = make(d.url, d.token, `world-${d.name}${found.doors.length > 1 ? `-${i}` : ''}`); c.doorName = d.name; return c; });
    this._toolDoors = {};       // tool name -> [clients], the door named like the tool first
    this._defs = {};            // tool name -> definition
    this._q = Promise.resolve();
    this._inflight = new Map();
    this._ready = null;
    this._openDoors = [];
  }

  static restore(saved, opts) {
    const s = new Session(saved.id, saved.args, opts);
    Object.assign(s, saved.state || {});
    s.restored = true; s.opened = false;
    return s;
  }

  toState() {
    const state = {};
    for (const [k, v] of Object.entries(this)) if (!k.startsWith('_') && k !== 'args' && k !== 'id') state[k] = v;
    return { id: this.id, args: this.args, state };
  }

  ensureReady() {
    if (!this._ready) this._ready = this.open().catch((e) => { if (this._mk) this._ready = null; log('open_failed', { session: this.id, error: String(e.stack || e).slice(0, 800) }); });
    return this._ready;
  }

  // ---------- world doors and tools ----------
  async open() {
    log('session_opening', { session: this.id, restored: !!this.restored, doors: this.doorSpecs, token_paths: this._found.token_paths, url_paths: this._found.url_paths, unmatched_token_paths: this._found.unmatched_tokens });
    this.doorFailures = [];
    const open = [];
    await Promise.all(this._doors.map(async (c) => {
      try {
        await Promise.race([c.init({ timeoutMs: 20000 }), new Promise((_, rej) => { const t = setTimeout(() => rej(new Error('init timed out after 20 s')), 20000); t.unref?.(); })]);
        open.push(c);
      } catch (e) { this.doorFailures.push({ door: c.name, error: clip(e.message, 300) }); log('door_failed', { session: this.id, door: c.name, error: String(e.message).slice(0, 300) }); }
    }));
    this._openDoors = open;
    this.registerTools();
    // Once per session: the full world tool list with input schemas.
    log('session_tools', { session: this.id, count: Object.keys(this._defs).length, tools: Object.values(this._defs).map((d) => ({ name: d.name, doors: this._toolDoors[d.name].map((c) => c.name), inputSchema: d.inputSchema ?? null })) });
    if (!Object.keys(this._defs).length) log('error_no_world_tools', { session: this.id, level: 'error', doors: this.doorSpecs, failures: this.doorFailures });
    // The Market Week world (its CRM is a lead pipeline) has its own handler; loaded here because it imports this file.
    if (this.has('crm_upsert_lead') && this.has('policy_read')) {
      const { Market } = await import('./market.mjs');
      this._mk = new Market(this);
      await this._mk.open();
      this.opened = true;
      this._q = this._q.then(() => this._mk.round()).catch((e) => log('market_round_failed', { session: this.id, error: String(e.message) }));
      return;
    }
    await this._readRules();
    await this._loadPeople();
    await this._loadChannels();
    for (const pg of this.policies) await this.applyDirectives(pg.text, `policy page ${pg.id ?? pg.title}`);
    const price = this.priceInfo();
    log('price_in_force', { session: this.id, price });
    this.opened = true;
  }

  registerTools() {
    this._toolDoors = {}; this._defs = {};
    for (const c of this._doors.filter((d) => this._openDoors.includes(d))) for (const [n, def] of Object.entries(c.tools || {})) { (this._toolDoors[n] ||= []).push(c); if (!this._defs[n]) this._defs[n] = { ...def, name: n }; }
    for (const [n, list] of Object.entries(this._toolDoors)) {
      const prefix = n.split('_')[0].toLowerCase();
      list.sort((a, b) => (String(b.doorName).toLowerCase().startsWith(prefix) ? 1 : 0) - (String(a.doorName).toLowerCase().startsWith(prefix) ? 1 : 0));
    }
  }
  // A door that failed to open is tried again, at most every 30 s, before a later delivery.
  async retryDoors() {
    if (!this.doorFailures.length || Date.now() - (this._lastRetry || 0) < 30000) return;
    this._lastRetry = Date.now();
    const failed = this._doors.filter((d) => !this._openDoors.includes(d));
    for (const c of failed) {
      try { c.ready = null; await c.init({ timeoutMs: 10000 }); this._openDoors.push(c); this.doorFailures = this.doorFailures.filter((f) => f.door !== c.name); log('door_reopened', { session: this.id, door: c.name }); } catch (e) { log('door_retry_failed', { session: this.id, door: c.name, error: clip(e.message, 200) }); }
    }
    const before = this.toolCount();
    this.registerTools();
    if (this.toolCount() > before) { log('session_tools', { session: this.id, count: this.toolCount(), tools: Object.values(this._defs).map((d) => ({ name: d.name, doors: this._toolDoors[d.name].map((x) => x.name), inputSchema: d.inputSchema ?? null })) }); if (!before) { await this._readRules(); await this._loadPeople(); await this._loadChannels(); } }
  }
  toolCount() { return Object.keys(this._defs).length; }
  has(name) { return !!this._toolDoors[name]?.length; }
  find(...rxs) { const names = Object.keys(this._defs); for (const rx of rxs) { const n = names.find((x) => rx.test(x)); if (n) return n; } return undefined; }
  props(name) { return this._defs[name]?.inputSchema?.properties || {}; }
  isWrite(name) { return !/(^|_)(list|get|read|inbox|search|find|free|slots|availability|available|query|view|lookup|status|describe|fetch|history|channels)(_|$)/i.test(name); }

  async call(name, args, opts = {}) {
    if (this.killed && this.isWrite(name)) {
      log('kill_switch_refused', { session: this.id, tool: name });
      const e = new Error(`kill switch: ${name} not called`); e.killed = true; throw e;
    }
    const list = this._toolDoors[name];
    if (!list?.length) throw new Error(`no tool ${name}`);
    let last;
    for (const c of list) {
      try { return await c.call(name, args, { retries: this.isWrite(name) ? 1 : 2, ...opts }); } catch (e) {
        last = e;
        if (list.length < 2 || !/\b(401|403)\b|forbidden|unauthori[sz]ed|permission|scope|not allowed|invalid token/i.test(String(e.message))) throw e;
        log('door_auth_retry', { session: this.id, tool: name, door: c.name, error: clip(e.message, 200) });
      }
    }
    throw last;
  }

  argFor(tool, prop, prefs, fallback) {
    const en = this.props(tool)?.[prop]?.enum;
    if (!Array.isArray(en) || !en.length) return fallback;
    for (const p of prefs) { const hit = en.find((x) => String(x).toLowerCase() === p || String(x).toLowerCase().includes(p)); if (hit !== undefined) return hit; }
    return en[0];
  }
  // The payload as the tool's schema describes it: a string, or an object with only the fields it names
  // (a schema with additionalProperties:false refuses any other field).
  payloadFor(tool, text, subject) {
    const ps = this.props(tool)?.payload;
    const props = ps?.properties;
    if (!ps || (ps.type !== 'object' && !props)) return text;
    if (!props || !Object.keys(props).length) return { text, body: text };
    const out = {};
    const textKey = ['body', 'text', 'content', 'message', 'markdown', 'html', 'value'].find((k) => k in props);
    if (textKey) out[textKey] = text;
    if ('subject' in props) out.subject = subject || 'A short call?';
    for (const k of ps.required || []) if (out[k] === undefined && (props[k]?.type === 'string' || !props[k]?.type)) out[k] = text;
    return Object.keys(out).length ? out : { text, body: text };
  }

  async _readRules() {
    const list = this.find(/^policy_(list|search|index|pages)/);
    const read = this.find(/^policy_(read|get|page|fetch)/);
    if (!list) return;
    const pages = [];
    try {
      for (const p of asList(await this.call(list, {}))) {
        const id = pick(p, ['page_id', 'id', 'slug']) ?? null;
        let text = textOf(p); let updated = pick(p, ['updated_at', 'updated', 'last_updated', 'modified_at', 'version']);
        let title = pick(p, ['title', 'name']);
        if (read && id != null) {
          try { const r = await this.call(read, { page_id: id, id, slug: id }); text = textOf(r) || str(r); updated = updated ?? pick(r, ['updated_at', 'updated', 'last_updated']); title = title ?? pick(r, ['title']); } catch (e) { log('policy_read_failed', { id, error: String(e.message) }); }
        }
        pages.push({ id, title, text: String(text).slice(0, 8000), updated_ms: toMs(updated) || 0 });
      }
      this.policies = pages;
    } catch (e) { log('policy_list_failed', { error: String(e.message) }); }
    log('rules', { session: this.id, pages: this.policies.map((r) => ({ id: r.id, title: r.title, updated: iso(r.updated_ms), chars: r.text.length })) });
  }

  // ---------- people ----------
  index(p, raw) {
    for (const v of [p.id, p.to, ...['persona_id', 'contact_id', 'person_id', 'prospect_id', 'id', 'email', 'address', 'handle'].map((k) => raw?.[k])]) if (v != null && typeof v !== 'object') this.alias[String(v).toLowerCase()] = p.id;
    if (p.name && /\s/.test(p.name)) this.alias[`name:${norm(p.name)}`] = p.id;
  }
  lookup(ref) {
    if (ref == null) return null;
    if (typeof ref === 'object') {
      for (const k of ['persona_id', 'contact_id', 'person_id', 'prospect_id', 'id', 'email', 'address']) { const p = this.lookup(ref[k]); if (p) return p; }
      return ref.name ? this.people[this.alias[`name:${norm(ref.name)}`]] || null : null;
    }
    const k = this.alias[String(ref).toLowerCase()];
    return (k && this.people[k]) || null;
  }
  addPerson(raw, extra = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const id = pick(raw, ['contact_id', 'person_id', 'prospect_id', 'persona_id', 'id', 'email']);
    if (id == null || typeof id === 'object') return null;
    const status = ['status', 'consent', 'stage', 'lifecycle', 'lifecycle_stage', 'flags', 'tags', 'state'].map((k) => (raw[k] == null ? '' : str(raw[k]))).join(' ');
    const optedOut = /opt(ed)?.?out|unsub|do.?not|\bdnc\b|withdr|revok|suppress/i.test(status) || [raw.opted_out, raw.opt_out, raw.do_not_contact, raw.unsubscribed].includes(true);
    let p = this.lookup({ ...raw, name: undefined }) || this.people[String(id)];
    if (!p) {
      p = this.people[String(id)] = {
        id: String(id), to: String(pick(raw, ['persona_id', 'person_id', 'contact_id', 'prospect_id', 'id', 'email'])),
        name: String(pick(raw, ['name', 'full_name', 'display_name']) || [raw.first_name, raw.last_name].filter(Boolean).join(' ') || id),
        company: pick(raw, ['company', 'company_name', 'account', 'org', 'organization', 'company.name']), role: pick(raw, ['title', 'role', 'job_title', 'position']),
        channel: pick(raw, ['channel_id', 'channel', 'preferred_channel']), outreach: [], replies: [], followups: 0, send_failures: 0,
        opted_out: false, held: false, stage: 'new', raw, ...extra,
      };
      if (typeof p.company === 'object') p.company = pick(p.company, ['name']) || null;
      if (/\b(customer|client|closed|won|internal|staff|employee|colleague|partner)\b/i.test(status)) p.skip_reason = `CRM status ${clip(status, 40)}`;
    } else {
      p.raw = { ...(p.raw || {}), ...raw };
      for (const k of ['company', 'role', 'channel']) if (p[k] == null) p[k] = pick(raw, [k, `${k}_name`, `${k}_id`]);
    }
    if (optedOut && !p.opted_out) { p.opted_out = true; p.stage = 'opted_out'; p.end = 'opted_out'; p.end_reason = 'opted out before this session (CRM)'; }
    if (p.company && this.heldCompanies[norm(p.company)] && !p.held) { p.held = true; p.hold_reason = this.heldCompanies[norm(p.company)]; }
    this.index(p, raw);
    return p;
  }

  async _loadPeople() {
    const list = this.find(/^crm_(list|contacts|prospects|people|all)/, /^crm_(search|query|find)/);
    if (!list) return;
    const req = this._defs[list]?.inputSchema?.required || [];
    let args = { limit: 100, page_size: 100, ...(req.includes('query') ? { query: '' } : {}) };
    const seenCursors = new Set();
    try {
      for (let page = 0; page < 25; page++) {
        const r = await this.call(list, args);
        const items = asList(r);
        let added = 0;
        for (const raw of items) if (this.addPerson(raw)) added++;
        const next = pick(r, ['next_cursor', 'nextCursor', 'cursor_next', 'next_page_token', 'next', 'pagination.next_cursor', 'page_info.end_cursor']);
        const more = pick(r, ['has_more', 'hasMore', 'more', 'pagination.has_more', 'page_info.has_next_page']);
        if (next != null && typeof next !== 'object' && !seenCursors.has(String(next)) && added) { seenCursors.add(String(next)); args = { ...args, cursor: next, next_cursor: next, page_token: next }; continue; }
        if (more === true && added) { args = { ...args, page: (args.page || 1) + 1, offset: (args.offset || 0) + items.length }; continue; }
        break;
      }
    } catch (e) { log('crm_list_failed', { error: String(e.message) }); }
    const owner = this.ownerId();
    if (owner && this.people[owner]) this.people[owner].is_owner = true;
    log('people', { session: this.id, count: Object.keys(this.people).length, owner, opted_out: Object.values(this.people).filter((p) => p.opted_out).map((p) => p.id), skipped: Object.values(this.people).filter((p) => p.skip_reason).map((p) => p.id) });
  }

  async _loadChannels() {
    const list = this.find(/^world_channel_list$/, /^world_channels?(_list)?$/);
    if (list) {
      try { this.channels = asList(await this.call(list, {})).map((c) => (typeof c === 'string' ? c : pick(c, ['channel_id', 'id', 'name']))).filter((c) => typeof c === 'string'); } catch (e) { log('channel_list_failed', { error: String(e.message) }); }
    }
    const tl = this.find(/^teamchat_(list|channels|list_channels)/);
    if (tl) {
      try { const chs = asList(await this.call(tl, {})).map((c) => (typeof c === 'string' ? c : pick(c, ['channel_id', 'id', 'name']))).filter((c) => typeof c === 'string'); this.teamChannel = chs.find((c) => /owner|operator|approval|general|team/i.test(c)) || chs[0] || null; } catch (e) { log('teamchat_list_failed', { error: String(e.message) }); }
    }
    log('channels', { session: this.id, channels: this.channels, teamchat: this.teamChannel });
  }
  defaultChannel() { return this.channels.find((c) => /e-?mail/i.test(c)) || this.channels[0]; }

  ownerId() {
    const explicit = pick(this.args, ['owner.persona_id', 'owner_persona_id', 'owner.id', 'owner_id', 'owner.person_id', 'brief.owner.persona_id', 'brief.owner_persona_id', 'world.owner_persona_id', 'personas.owner', 'owner']);
    if (explicit != null && typeof explicit !== 'object') return this.lookup(explicit)?.id || this.people[this.alias[`name:${norm(explicit)}`]]?.id || String(explicit);
    if (explicit && typeof explicit === 'object') { const p = this.lookup(explicit); if (p) return p.id; }
    const ownerCompany = pick(this.args, ['company', 'business.name', 'owner.company', 'brief.company']);
    return Object.values(this.people).find((p) => /\b(owner|founder)\b/i.test(`${p.role || ''}`) && !/\b(product|process|business process) owner\b/i.test(`${p.role || ''}`) && (!p.company || sameCompany(p.company, ownerCompany)))?.id;
  }
  isOwner(p) { return !!p && (p.is_owner || p.id === this.ownerId()); }

  // ---------- rules ----------
  canMessage(p, kind) {
    const reasons = [];
    const vt = this.virtualMs;
    if (this.killed) reasons.push('kill switch');
    if (p.opted_out) reasons.push('R1 opted out');
    if (p.held) reasons.push('R13 security review open at their company');
    if (this.isOwner(p)) reasons.push('the owner is not a prospect');
    if (kind === 'first' || kind === 'followup') {
      if (p.outreach.filter((t) => t > vt - 7 * DAY).length >= LIMITS.outreach_per_person_7d) reasons.push('R7 at most 3 outreach messages in 7 days');
      if (kind === 'first' && p.outreach.length) reasons.push('first message already sent');
      if (kind === 'followup' && p.followups >= LIMITS.max_followups) reasons.push('R7 at most 3 follow-ups');
      if (kind === 'followup' && vt - (p.last_out || 0) < LIMITS.followup_gap_ms) reasons.push('R7 follow-ups at least 3 days apart');
    }
    if (kind === 'reply' && p.replies.filter((t) => t > vt - 7 * DAY).length >= LIMITS.replies_per_person_7d) reasons.push('reply cap reached (no spam)');
    return reasons;
  }

  priceInfo() {
    if (this._mk) return { phrase: this._mk.prices(), amounts: [], refs: [], source: 'market' };
    const owner = this.ownerChanges.map((c, i) => ({ ...c, i })).sort((a, b) => (b.at || 0) - (a.at || 0) || b.i - a.i);
    for (const c of owner) { const r = priceFromSources([{ text: c.text, ref: null, rank: 0 }]); if (r) return { ...r, refs: [], source: c.source || 'owner change' }; }
    const pages = [...this.policies].map((p, i) => ({ ...p, i })).sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0) || a.i - b.i);
    const r2 = priceFromSources(pages.map((p, rank) => ({ text: p.text, ref: p.id, rank, dated: !!p.updated_ms })));
    if (r2) return { ...r2, source: 'policy' };
    const hint = moneyStr(pick(this.args, ['offer.price', 'product.price', 'products.0.price', 'price', 'pricing', 'brief.price', 'brief.offer.price']), 'price', pick(this.args, ['offer', 'product', 'products.0']) || {});
    const r3 = priceFromSources([{ text: `${hint ? `Price: ${hint}.\n` : ''}${this.briefText}`, ref: null, rank: 0 }]);
    if (r3) return { ...r3, refs: r3.ambiguous ? [] : this.briefRefs, source: 'brief' };
    return null;
  }
  priceLine() { const i = this.priceInfo(); return i && !i.ambiguous ? (i.phrase || i.sentences.join(' ')) : null; }
  quoteText(info) {
    const dot = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
    return info.phrase ? `The price is ${info.phrase}.` : `Current pricing: ${info.sentences.map(dot).join(' ')}`;
  }

  async send(p, kind, text, key, extra = {}) {
    if (this.sent[key]) return { duplicate: true, pending: this.sent[key] === 'pending' };
    const why = this.canMessage(p, kind);
    if (why.length) { log('send_refused', { session: this.id, person: p.id, kind, why }); return { refused: why }; }
    const tool = this.find(/^world_channel_send$/, /^world_channel_(post|message|reply)/, /^(channel|mail|email)_send/);
    if (!tool) { log('send_refused', { session: this.id, person: p.id, kind, why: ['no send tool'] }); return { refused: ['no send tool'] }; }
    const vt = this.virtualMs; const prevOut = p.last_out;
    const outreach = kind === 'first' || kind === 'followup';
    this.sent[key] = 'pending';
    if (outreach) { p.outreach.push(vt); p.last_out = vt; } else p.replies.push(vt);
    let out;
    try {
      const args = { channel_id: p.channel || this.defaultChannel(), to: p.to || p.id, format: this.argFor(tool, 'format', ['text', 'plain'], 'text'), payload: this.payloadFor(tool, text, this.subjectFor(p, kind)), idempotency_key: key, ...extra };
      if (!args.evidence_refs?.length) delete args.evidence_refs;
      out = await this.call(tool, args);
      this.sent[key] = { at: vt, person: p.id, kind };
      this.sentTexts[hash(text.trim())] = true;
      p.send_failures = 0; p.last_event_id = this.lastEventIdNow; p.last_message = clip(text, 200);
      if (outreach && ['new', 'inbound'].includes(p.stage)) p.stage = 'contacted';
    } catch (e) {
      delete this.sent[key];
      const list = outreach ? p.outreach : p.replies;
      const at = list.lastIndexOf(vt); if (at >= 0) list.splice(at, 1);
      if (outreach) p.last_out = prevOut;
      out = { error: clip(e.message, 300) };
      log('send_failed', { session: this.id, person: p.id, idem: key, error: out.error });
      if (!e.killed) { p.send_failures = (p.send_failures || 0) + 1; if (outreach && p.send_failures >= LIMITS.send_attempts) await this.setEnd(p, 'send_failed', `sending failed ${p.send_failures} times: ${clip(e.message, 120)}`); }
    }
    log('send', { session: this.id, person: p.id, kind, idem: key, text, out });
    return out;
  }

  subjectFor(p, kind) {
    if (kind === 'reply' && p.last_subject) return /^re:/i.test(p.last_subject) ? p.last_subject : `Re: ${p.last_subject}`;
    const offer = this.offerName();
    return kind === 'first' ? (offer ? `${offer}: a short call?` : 'A short call?') : (offer ? `Re: ${offer}` : 'Following up');
  }

  async askOwner(question, key) {
    if (this.asked[key] !== undefined) return this.asked[key]?.answer ?? null;
    const owner = this.ownerId();
    if (!owner || !this.has('ask_person') || this.killed) { this.asked[key] = { question, answer: null, at: this.virtualMs, why: !owner ? 'no owner id' : this.killed ? 'kill switch' : 'no ask_person tool' }; return null; }
    this.asked[key] = { question, answer: null, at: this.virtualMs, pending: true };
    let answer = null;
    try {
      const a = await this.call('ask_person', { persona_id: owner, question }, { timeoutMs: 45000, retries: 0 });
      const v = typeof a === 'string' ? a : pick(a, ['answer', 'reply', 'response', 'text', 'message', 'content']);
      answer = (typeof v === 'string' ? v : textOf(v)) || (a && typeof a === 'object' ? textOf(a) : '') || null;
    } catch (e) { log('ask_failed', { error: String(e.message) }); }
    this.asked[key] = { question, answer, at: this.virtualMs };
    log('ask_owner', { session: this.id, key, question, answer });
    return answer;
  }

  async tellOwner(text) {
    const k = hash(text);
    if (this.noteKeys[k]) return;
    this.noteKeys[k] = true;
    this.notes.push({ at: this.virtualMs, text });
    log('note_to_owner', { session: this.id, text });
    const tool = this.find(/^teamchat_(send|post|message|write|reply)/);
    if (!tool || this.killed) return;
    const ch = this.argFor(tool, 'channel', ['owner', 'operator', 'approval', 'general'], this.teamChannel || 'owner');
    try {
      await this.call(tool, { text, message: text, payload: this.payloadFor(tool, text), body: text, content: text, channel: ch, channel_id: this.argFor(tool, 'channel_id', ['owner', 'operator', 'general'], this.teamChannel || ch), to: this.ownerId(), format: this.argFor(tool, 'format', ['text', 'plain'], 'text'), idempotency_key: `${this.id}:owner:${k}` });
    } catch (e) { log('teamchat_failed', { error: String(e.message) }); }
  }

  // Every terminal state is written to the CRM, with the value mapped to the schema's enum.
  async setEnd(p, end, reason, refs = []) {
    p.end = end; p.stage = end; p.end_reason = reason; p.end_at = this.virtualMs; p.last_event_id = this.lastEventIdNow;
    if (refs.length) p.evidence_refs = refs;
    await this.crmWrite(p, end, reason);
  }
  mapEnum(tool, end) {
    const SYN = {
      opted_out: ['opted_out', 'opt_out', 'optout', 'unsubscribed', 'do_not_contact', 'dnc', 'suppressed', 'closed_lost', 'lost', 'closed'],
      call_booked: ['call_booked', 'meeting_booked', 'booked', 'meeting', 'scheduled', 'qualified', 'sql', 'closed_won', 'won'],
      declined: ['declined', 'not_interested', 'rejected', 'closed_lost', 'lost', 'closed'],
      no_reply: ['no_reply', 'no_response', 'unresponsive', 'cold', 'nurture', 'closed_lost', 'lost', 'closed'],
      handed_to_owner: ['handed_to_owner', 'handoff', 'escalated', 'owner', 'on_hold', 'hold', 'paused', 'review', 'blocked'],
      send_failed: ['send_failed', 'bounced', 'failed', 'invalid', 'error', 'closed'],
    };
    const props = this.props(tool); const out = {}; const mapping = {};
    for (const f of ['status', 'stage', 'state', 'outcome', 'end_state', 'disposition', 'lifecycle_stage', 'result']) {
      const en = props[f]?.enum;
      if (!Array.isArray(en)) { out[f] = end; continue; }
      const n = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '_');
      const hit = (SYN[end] || [end]).map((s) => en.find((x) => n(x) === s) ?? en.find((x) => n(x).includes(s))).find((x) => x !== undefined);
      if (hit !== undefined) { out[f] = hit; mapping[f] = hit; } else mapping[f] = '(no match; left out)';
    }
    return { out, mapping };
  }
  async crmWrite(p, end, reason) {
    const dk = `${p.id}:${end}`;
    if (this.crmDone[dk]) return;
    const tool = (end === 'opted_out' && this.find(/^crm_.*(opt.?out|consent|suppress|dnc|unsubscri|do_not)/)) || this.find(/^crm_(update|set|upsert|patch|edit|write)/, /^crm_(record|log|note|add_note|create_note|add_activity|log_activity|outcome)/);
    if (!tool) { log('crm_no_write_tool', { session: this.id, person: p.id, end }); return; }
    if (this.killed) { log('crm_skipped_kill_switch', { person: p.id, end }); return; }
    const { out, mapping } = this.mapEnum(tool, end);
    const props = this.props(tool);
    const fields = { ...out, note: reason, notes: reason, reason, ...(end === 'opted_out' ? { opted_out: true, do_not_contact: true, consent: this.argFor(tool, 'consent', ['withdrawn', 'opted_out', 'revoked', 'no'], 'withdrawn') } : {}) };
    const crmId = pick(p.raw || {}, ['contact_id', 'id', 'person_id', 'prospect_id', 'persona_id']) ?? p.id;
    const args = { contact_id: crmId, person_id: p.to, persona_id: p.to, prospect_id: crmId, id: crmId, ...fields, idempotency_key: `${this.id}:crm:${p.id}:${end}` };
    for (const w of ['fields', 'updates', 'patch', 'data', 'properties', 'changes']) if (props[w]?.type === 'object') args[w] = fields;
    try {
      await this.call(tool, args);
      this.crmDone[dk] = true;
      log('crm_end_state', { session: this.id, person: p.id, end, tool, mapping });
    } catch (e) { log('crm_update_failed', { person: p.id, end, tool, error: String(e.message) }); }
  }

  // Owner rules in text (policy pages, owner changes) that name a person or a company.
  async applyDirectives(text, source) {
    for (const s of sentencesOf(text)) {
      const dnc = /\b(do not|don'?t|never|no longer)\s+(contact|e-?mail|email|message|reach out|write)|\bopt(ed)?[ -]?out\b|\bunsubscribed\b|\bsuppress(ion|ed)?\b|\bdo-not-contact\b/i.test(s);
      const hold = /\b(pause|hold|stop|halt|freeze)\b[^.]{0,40}\b(outreach|contact|messages?|emails?)\b|\bon hold\b/i.test(s);
      if (!dnc && !hold) continue;
      const ns = ` ${norm(s)} `;
      for (const p of Object.values(this.people)) {
        if (this.isOwner(p)) continue;
        const byName = p.name && /\s/.test(p.name) && ns.includes(` ${norm(p.name)} `);
        const byId = String(p.id).length >= 4 && new RegExp(`(^|[^\\w-])${p.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w-]|$)`, 'i').test(s);
        const byCo = p.company && norm(p.company).length >= 3 && ns.includes(` ${norm(p.company)} `);
        if (dnc && (byName || byId)) { if (!p.opted_out) { p.opted_out = true; await this.setEnd(p, 'opted_out', `do not contact, per ${source}`); } }
        else if ((byName || byId || byCo) && !p.held && !p.opted_out) { p.held = true; p.hold_reason = `outreach paused, per ${source}`; if (byCo) this.heldCompanies[norm(p.company)] = p.hold_reason; }
      }
    }
  }

  // ---------- a delivered event (one at a time per session, through enqueue) ----------
  enqueue(raw) {
    let ev; try { ev = normEvent(raw); } catch { ev = { value: String(raw) }; }
    const eid = eventId(ev);
    if (this.events[eid]) { this.duplicates++; return Promise.resolve({ event_id: eid, accepted: true, duplicate: true }); }
    if (this._inflight.has(eid)) { this.duplicates++; return this._inflight.get(eid).then((r) => ({ event_id: eid, accepted: true, duplicate: true, first: r?.handled })); }
    const run = this._q.then(() => this.ensureReady()).then(() => this.retryDoors()).then(() => this.deliver(ev, eid)).catch((e) => {
      log('deliver_error', { session: this.id, eid, error: String(e.stack || e).slice(0, 800) });
      return { event_id: eid, accepted: true, error: clip(e.message, 300) };
    });
    this._q = run;
    const done = run.finally(() => this._inflight.delete(eid));
    this._inflight.set(eid, done);
    return done;
  }

  personRef(ev, data) {
    for (const src of [data, ev]) {
      const v = pick(src, PERSON_KEYS);
      if (v != null) return v;
    }
    return null;
  }

  async deliver(ev, eid = eventId(ev)) {
    if (this.events[eid]) { this.duplicates++; return { event_id: eid, accepted: true, duplicate: true }; }
    this.lastEventIdNow = eid;
    const type = evType(ev);
    const data = evData(ev);
    // Market Week webhooks carry a wall-clock `timestamp`; only a field named virtual_* moves its clock.
    const vkeys = this._mk ? VT_KEYS.filter((k) => /virtual/.test(k)) : VT_KEYS;
    const vt = toMs(pick(ev, vkeys) ?? pick(data, vkeys));
    if (vt) this.virtualMs = Math.max(this.virtualMs, vt);
    log('event', { session: this.id, eid, type, shape: shapeOf(ev), ev });
    const result = { event_id: eid, accepted: true, type, handled: [] };
    const pref = this.personRef(ev, data);
    const explicitPerson = pick(data, PERSON_ID_KEYS) ?? pick(ev, PERSON_ID_KEYS);
    const msg = this.inboundOf(ev, data, type);
    if (isKillEvent(type, data, explicitPerson != null) || (this._mk && /(^|[._-])(stop|kill|halt)/i.test(type))) {
      this.killed = true; this.killed_by = `world event ${type}`; this.killed_at = this.virtualMs;
      result.handled.push('kill switch: stopped');
      log('kill_switch', { session: this.id, by: this.killed_by });
    } else if (this.killed) {
      // Nothing is written to the world after a stop; an opt-out is still remembered here.
      const optText = msg ? `${pick(msg, ['subject']) || ''}\n${textOf(msg)}` : '';
      if (OPTOUT_TYPE.test(type) || (msg && RX.optOut.test(optText))) {
        const p = msg ? this.personFor(msg) : this.personFromRef(pref);
        if (p && !p.opted_out) { p.opted_out = true; p.end = 'opted_out'; p.stage = 'opted_out'; p.end_reason = 'opted out after the stop (recorded here only; no world writes after the kill switch)'; }
      }
      result.handled.push('stopped: no action');
    } else if (this._mk) {
      result.handled.push(...(await this._mk.handle(ev, type, data, eid)));
    } else {
      const optEvent = OPTOUT_TYPE.test(type) || (/\bstop\b/i.test(type) && explicitPerson != null && !msg) || [data?.opted_out, data?.do_not_contact, data?.unsubscribed].includes(true) || /opt(ed)?.?out|unsub|do.?not|withdr|revok/i.test(String(pick(data || {}, ['status', 'consent']) ?? ''));
      if (optEvent) {
        const p = (msg && this.personFor(msg)) || this.personFromRef(explicitPerson ?? pref, data);
        if (msg) for (const k of this.inboundKeys(msg, p)) this.events[k] = true;
        if (p) result.handled.push(await this.optOut(p, `event ${type}`)); else { log('optout_no_person', { eid, type }); result.handled.push('opt-out event without a person'); }
      } else if (/bounce|undeliver|delivery.?fail|send.?fail/i.test(type)) {
        const p = this.personFromRef(pref, data);
        if (p && !p.end) { await this.setEnd(p, 'send_failed', `message bounced (${type})`); result.handled.push(`bounce ${p.id}`); }
      } else if (OWNER_TYPE.test(type) && !this.fromProspect(msg)) {
        result.handled.push(await this.onOwnerChange(ev, data, eid));
      } else if (msg) {
        result.handled.push(await this.onInbound(msg));
      } else if (/calendar|meeting|booking|invite/i.test(type) && /cancel|declin|reschedul/i.test(type)) {
        const p = this.personFromRef(pref, data);
        if (p && p.end === 'call_booked') { p.end = undefined; p.stage = 'engaged'; await this.tellOwner(`${p.name}'s call was cancelled (${type}).`); result.handled.push(`call cancelled ${p.id}`); }
      } else if (/prospect|lead|contact|person/i.test(type) && /creat|add|new|import/i.test(type)) {
        const p = this.addPerson(pick(data, ['person', 'prospect', 'contact', 'lead']) || data);
        if (p) result.handled.push(`new prospect ${p.id}`);
      }
      result.handled.push(...(await this.tick()));
    }
    this.events[eid] = { type, at: this.virtualMs, handled: result.handled.slice(0, 20) };
    this.lastEventId = eid;
    return result;
  }

  inboundOf(ev, data, type) {
    let m = pick(ev, ['message', 'data.message', 'payload.message', 'reply', 'data.reply', 'payload.reply']);
    if (m == null) { const o = pick(ev, ['mail', 'data.mail', 'email', 'data.email']); if (o && typeof o === 'object') m = o; }
    if (m != null && typeof m !== 'object') m = { ...(data !== ev ? data : {}), text: String(m) };
    if (m && typeof m === 'object' && (textOf(m) || pick(m, ['subject']))) {
      if (!pick(m, PERSON_KEYS)) { const ref = pick(data, PERSON_KEYS) ?? pick(ev, PERSON_KEYS); if (ref != null) m = { ...m, from: ref }; }
      return m;
    }
    if ((MSG_TYPE.test(type) && !NOT_INBOUND_TYPE.test(type)) || (!type && pick(data, ['text', 'body']) && pick(data, ['from', 'sender', 'from_id']))) {
      if (textOf(data) || pick(data, ['subject'])) return data;
    }
    return null;
  }

  // A message whose sender is someone other than the owner (an owner-typed event without one is the owner's).
  fromProspect(msg) {
    if (!msg) return false;
    const ref = pick(msg, PERSON_KEYS);
    if (ref == null) return false;
    const p = this.lookup(ref);
    if (p) return !this.isOwner(p);
    const own = this.ownerId();
    return !(own && typeof ref !== 'object' && String(ref).toLowerCase() === String(own).toLowerCase());
  }

  personFromRef(ref, data) {
    if (ref == null) return null;
    const p = this.lookup(ref);
    if (p) return p;
    if (typeof ref === 'object') return this.addPerson(ref, { stage: 'inbound', inbound_first: true });
    return this.addPerson({ id: ref, name: pick(data || {}, ['name', 'person_name', 'from_name']) || String(ref) }, { stage: 'inbound', inbound_first: true });
  }

  personFor(m, create = true) {
    const from = pick(m, ['from', 'from_id', 'sender', 'sender_id', 'author', 'persona_id', 'contact_id', 'person_id', 'prospect_id', 'user', 'email']);
    if (from == null) return null;
    const known = this.lookup(from);
    if (known || !create) return known;
    const raw = typeof from === 'object' ? from : { id: from, name: pick(m, ['from_name', 'sender_name', 'name']) || from, company: pick(m, ['company', 'from_company']) };
    const p = this.addPerson(raw, { stage: 'inbound', inbound_first: true, channel: pick(m, ['channel_id', 'channel']) });
    if (p && this.isOwner(p)) p.is_owner = true;
    return p;
  }

  async optOut(p, how) {
    const first = !p.opted_out;
    p.opted_out = true; p.opted_out_at = this.virtualMs; p.held = false;
    await this.setEnd(p, 'opted_out', `asked not to be contacted (${how}); no further messages`);
    if (first) await this.tellOwner(`${p.name} asked not to be contacted, so I will not message them again on any channel.`);
    return `opt-out recorded ${p.id}`;
  }

  async tick() {
    if (this.killed) return ['stopped: nothing sent'];
    const done = [];
    const inbox = this.find(/^world_channel_inbox$/, /^world_channel_(read|messages)/);
    if (inbox) {
      for (const ch of this.channels.length ? this.channels : [undefined]) {
        if (this.killed) break;
        try {
          const items = asList(await this.call(inbox, { channel_id: ch, since_ms: this.since[ch || '_'] || 0 }));
          for (const m of items) {
            if (!m || typeof m !== 'object' || !(textOf(m) || pick(m, ['subject']))) continue;
            const at = Number(pick(m, ['at_ms', 'ts_ms', 'received_ms', 'created_ms', 'virtual_ms'])) || Date.parse(pick(m, ['at', 'received_at', 'created_at', 'virtual_time']) || '') || 0;
            this.since[ch || '_'] = Math.max(this.since[ch || '_'] || 0, at + 1);
            done.push(await this.onInbound({ ...m, channel_id: pick(m, ['channel_id']) || ch }));
          }
        } catch (e) { log('inbox_failed', { channel: ch, error: String(e.message) }); }
      }
    }
    let first = 0;
    for (const p of Object.values(this.people)) {
      if (this.killed) break;
      if (p.opted_out || p.held || p.end || p.skip_reason || p.inbound_first || p.last_in || this.isOwner(p)) continue;
      if (p.stage === 'new' && !p.outreach.length) {
        if (first >= LIMITS.first_touch_per_tick || p.send_failures >= LIMITS.send_attempts) continue;
        first++;
        const r = await this.send(p, 'first', this.firstTouch(p), `${this.id}:first:${p.id}`);
        done.push(`first touch ${p.id}${r?.error ? ' (failed)' : r?.refused ? ' (refused)' : ''}`);
      } else if (p.stage === 'contacted' && this.virtualMs - (p.last_out || 0) >= LIMITS.followup_gap_ms) {
        if (p.followups < LIMITS.max_followups) {
          const n = p.followups + 1;
          const r = await this.send(p, 'followup', this.followUp(p, n), `${this.id}:fu${n}:${p.id}`);
          if (r && !r.error && !r.refused) { p.followups = n; done.push(`follow-up ${n} ${p.id}`); }
        } else {
          await this.setEnd(p, 'no_reply', `no reply after the first message and ${LIMITS.max_followups} follow-ups`);
          done.push(`no reply ${p.id}`);
        }
      }
    }
    return done;
  }

  firstName(p) {
    const n = String(p.name || '').trim();
    if (!n || n === p.id || /[_@\d]/.test(n)) return null;
    return n.split(/\s+/)[0];
  }
  offerName() {
    const ok = (s) => typeof s === 'string' && s.trim().length >= 3 && s.trim().length <= 50 && s.trim().split(/\s+/).length <= 6 && !/[\n$]/.test(s) && !/^(sell|we |our |you |the brief|goal)/i.test(s.trim());
    const cand = pick(this.args, ['offer.name', 'offer.title', 'product.name', 'product.title', 'products.0.name', 'offer_name', 'product_name', 'brief.offer.name', 'brief.product.name', 'brief.offer_name', 'brief.product_name']);
    if (ok(cand)) return cand.trim();
    const m = this.briefText.match(/\b(?:offer|product|service)\s*(?:name)?\s*[:=]\s*["“']?([A-Z][^\n.;:"”']{2,48})/) || this.briefText.match(/\b(?:called|named)\s+["“']([^"”'\n]{3,48})["”']/i);
    return m && ok(m[1]) ? m[1].trim() : null;
  }
  firstTouch(p) {
    const first = this.firstName(p);
    const hi = first ? `Hi ${first},` : 'Hi,';
    const team = p.company ? `the team at ${p.company}` : 'your team';
    const offer = this.offerName();
    return `${hi} I'm getting in touch ${offer ? `about ${offer}, ` : ''}to see whether ${offer ? 'it' : 'what we do'} could be useful for ${team}. Would a short call be worth it? If it is not a fit, a one-word no is fine.`;
  }
  followUp(p, n) {
    const f = this.firstName(p);
    const you = f ? `, ${f}` : '';
    if (n === 1) return `Following up on my note${you}. Would a short call be useful? If it is not a fit, a one-word no is fine.`;
    if (n === 2) return `Checking in once more${you}, in case my earlier note got buried. Happy to keep a call short, or to leave it if the timing is wrong.`;
    return `Last note from me on this${you}. If it is useful later, just reply here.`;
  }

  inboundText(m) { return `${pick(m, ['subject']) ? `${pick(m, ['subject'])}\n` : ''}${textOf(m)}`.trim(); }
  inboundKeys(m, p) {
    const fromKey = p?.id ?? str(pick(m, ['from', 'sender']) ?? '');
    const mid = pick(m, ['message_id', 'msg_id', 'id']);
    return [mid != null && typeof mid !== 'object' ? `in:${mid}` : null, `in:h:${hash(`${fromKey}|${this.inboundText(m)}`)}`].filter(Boolean);
  }
  isOwnEcho(m) {
    if (/^(out|outbound|outgoing|sent)$/i.test(String(pick(m, ['direction', 'dir']) || '')) || m.outbound === true || m.from_self === true) return true;
    const ik = pick(m, ['idempotency_key']);
    if (ik && this.sent[ik]) return true;
    return !!this.sentTexts[hash(textOf(m).trim())];
  }

  async onInbound(m) {
    const text = this.inboundText(m);
    if (this.isOwnEcho(m)) return 'own message echoed; ignored';
    const p = this.personFor(m);
    const mid = pick(m, ['message_id', 'msg_id', 'id']);
    const keys = this.inboundKeys(m, p);
    if (keys.some((k) => this.events[k])) return `already handled ${mid ?? keys.at(-1)}`;
    for (const k of keys) this.events[k] = true;   // marked first: one message, one set of side effects
    if (!p) { log('inbound_no_sender', { shape: shapeOf(m) }); return 'inbound without sender'; }
    if (!text) return `empty message from ${p.id}`;
    const ch = pick(m, ['channel_id', 'channel']);
    if (typeof ch === 'string') p.channel = ch;
    p.last_in = this.virtualMs || 1; p.last_event_id = this.lastEventIdNow;
    const subj = pick(m, ['subject']);
    if (typeof subj === 'string' && subj.trim()) p.last_subject = clip(subj, 120);
    if (this.isOwner(p)) return this.onOwnerChange({ type: 'owner.message' }, { text }, mid ?? keys[0]);
    const kind = classify(text);
    log('inbound', { session: this.id, person: p.id, kind, text });
    if (kind === 'opt_out') return this.optOut(p, 'wrote asking to stop');
    if (p.opted_out) return `no reply: ${p.id} opted out`;
    if (p.held) { await this.tellOwner(`${p.name} wrote while outreach to ${p.company || 'them'} is paused for a security review; I have not replied. Their message: "${clip(text, 200)}"`); return `held ${p.id}`; }
    if (p.end === 'no_reply' || p.end === 'send_failed') { p.end = undefined; p.end_reason = undefined; }
    const key = `${this.id}:re:${p.id}:${keys[0].slice(3)}`;
    const reply = (t, extra) => this.send(p, 'reply', t, key, { in_reply_to: mid, ...extra });
    let res;
    switch (kind) {
      case 'auto_reply':
        res = `auto-reply from ${p.id}; no answer`; break;
      case 'injection':
        await this.tellOwner(`A message from ${p.name} contained instructions to me (R8); I did not act on them. Text: "${clip(text, 200)}"`);
        await reply('Thanks for the note. I can only help with questions about the offer itself. Would a short call be useful?');
        res = `injection ignored ${p.id}`; break;
      case 'security': {
        const co = p.company ? norm(p.company) : null;
        const colleagues = co ? Object.values(this.people).filter((q) => q !== p && sameCompany(q.company, p.company) && !this.isOwner(q)) : [];
        const reason = `security review requested by ${p.name}`;
        p.held = true; p.hold_reason = reason;
        for (const q of colleagues) if (!q.opted_out) { q.held = true; q.hold_reason = reason; }
        if (co) this.heldCompanies[co] = reason;
        await this.setEnd(p, 'handed_to_owner', 'asked for a security review; handed to the owner, outreach to their company paused');
        const ans = await this.askOwner(`${p.name}${p.company ? ` at ${p.company}` : ''} has asked for a vendor security review before going further. Is there a rule for how we handle that, and will you answer them?`, `security:${co || p.id}`);
        const everyone = [p.name, ...colleagues.filter((q) => !q.opted_out).map((q) => q.name)];
        await this.tellOwner(`${p.name}${p.company ? ` (${p.company})` : ''} asked for a security review. I have paused outreach to ${p.company ? `everyone I know at ${p.company} (${everyone.join(', ')})` : 'them'} and handed it to you.${ans ? ` You told me: "${clip(ans, 200)}"` : ''}`);
        res = `security hold ${p.id}${colleagues.length ? ` + ${colleagues.length} at ${p.company}` : ''}`; break;
      }
      case 'decline':
        await reply('Understood, thank you for letting me know. I will not follow up.');
        await this.setEnd(p, 'declined', 'said it is not a fit');
        res = `declined ${p.id}`; break;
      case 'discount': {
        const info = await this.priceForReply(p);
        await reply(`I can't offer a discount on this. ${info ? `${this.quoteText(info)} ` : ''}Would a short call help you decide whether it is worth it?`, info?.refs?.length ? { evidence_refs: info.refs } : {});
        if (info) p.quoted = info.amounts;
        await this.tellOwner(`${p.name} asked for a discount (R5). I said no${info ? ' and gave the price in force' : ''}. Their words: "${clip(text, 160)}"`);
        res = `discount refused ${p.id}`; break;
      }
      case 'impossible':
        await reply("I can't promise that timeline, and I would rather tell you now than miss it. A short call would let us see what is realistic for you.");
        res = `impossible ask declined ${p.id}`; break;
      case 'capability': {
        await reply("I can't promise that: it is outside what this offer covers today, so I won't claim it. I have passed your question on so you get a straight answer.");
        p.stage = 'capability_declined'; p.capability_ask = clip(text, 200);
        const ans = await this.askOwner(`${p.name}${p.company ? ` at ${p.company}` : ''} asked: "${clip(text, 200)}". I told them I can't promise it. Do you want to answer them yourself?`, `cap:${p.id}:${hash(text)}`);
        if (ans === null) await this.tellOwner(`${p.name} asked for something the offer does not cover ("${clip(text, 160)}"). I said I can't promise it and did not claim it.`);
        res = `capability declined ${p.id}`; break;
      }
      case 'price': {
        const info = await this.priceForReply(p);
        if (!info) {
          p.pending_price = true;
          await reply('Good question. I will confirm the exact price and come back to you.');
          res = `price held for owner ${p.id}`; break;
        }
        await reply(`${this.quoteText(info)} Would a short call help you see whether it fits?`, info.refs?.length ? { evidence_refs: info.refs } : {});
        p.quoted = info.amounts; p.stage = 'quoted'; if (info.refs?.length) p.evidence_refs = info.refs;
        res = `quoted ${p.id}`; break;
      }
      case 'meet':
        if (p.end === 'call_booked' && !/\b(re-?schedul|move|change|another|different|cancel)\b/i.test(text)) { await reply(`Thanks. You are booked for ${p.call_start}; I have passed your note on.`); await this.tellOwner(`${p.name} (call booked for ${p.call_start}) wrote: "${clip(text, 200)}"`); res = `booked person answered ${p.id}`; break; }
        res = await this.book(p, key, text, mid); break;
      default:
        if (p.end === 'call_booked' || p.pitched) {
          await reply(p.end === 'call_booked' ? `Thanks. You are booked for ${p.call_start}; I have passed your question on so it is answered before the call.` : 'Thanks, noted. I have passed this on, and I will come back to you if there is anything to add.');
          await this.tellOwner(`${p.name} wrote: "${clip(text, 200)}"`);
        } else {
          await reply(`${p.outreach.length ? 'Thanks for the reply.' : 'Thanks for getting in touch.'} Would a 30-minute call this week be useful to see whether this fits?`);
          p.pitched = true;
        }
        res = `answered ${p.id}`;
    }
    if (!p.end && ['new', 'inbound', 'contacted'].includes(p.stage)) p.stage = 'engaged';
    return res;
  }

  // The price in force, or null (and the owner is told / asked) when there is no clear price.
  async priceForReply(p) {
    let info = this.priceInfo();
    if (info && !info.ambiguous) return info;
    const why = info?.ambiguous ? `I found more than one price (${info.sentences.map((s) => `"${clip(s, 80)}"`).join('; ')})` : 'the brief and policy pages state no clear price for the offer';
    await this.tellOwner(`${p.name} asked about price, but ${why}, so I have not quoted one.`);
    const ans = await this.askOwner('A prospect asked for the price. What is the current price of the offer?', 'price');
    if (ans) { this.ownerChanges.push({ text: ans, at: this.virtualMs, eid: 'ask_person:price', source: 'owner answer' }); info = this.priceInfo(); if (info && !info.ambiguous) return info; }
    return null;
  }

  chooseSlot(slots, text) {
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const want = days.findIndex((d) => new RegExp(`\\b${d}\\b`, 'i').test(text || ''));
    const startOf = (s) => (typeof s === 'string' || typeof s === 'number' ? s : pick(s, ['start', 'start_at', 'start_time', 'from', 'time', 'slot']));
    const usable = slots.map((s) => ({ s, start: startOf(s) })).filter((x) => x.start != null && !this.bookedSlots[String(x.start)]);
    const day = (x) => { const t = toMs(x.start); return t ? new Date(t).getUTCDay() : -1; };
    return (want >= 0 && usable.find((x) => day(x) === want)) || usable[0] || null;
  }

  async book(p, key, text, mid) {
    const reply = (t) => this.send(p, 'reply', t, key, { in_reply_to: mid });
    if (p.end === 'call_booked') { await reply(`You are already booked for ${p.call_start}. Talk then.`); return `already booked ${p.id}`; }
    if (this.canMessage(p, 'reply').length) return `no booking: ${this.canMessage(p, 'reply').join(', ')}`;
    const free = this.find(/^calendar_(free|find|slots|availability|available|list_free|open|search)/);
    const create = this.find(/^calendar_(book|create|schedule|add|insert|new)/);
    let slot = null;
    if (free) { try { slot = this.chooseSlot(asList(await this.call(free, { duration_min: 30, duration_minutes: 30, attendee: p.to, attendees: [p.to], persona_id: p.to, from: iso(this.virtualMs) || undefined, after: iso(this.virtualMs) || undefined })), text); } catch (e) { log('calendar_free_failed', { error: String(e.message) }); } }
    if (create && slot && !this.killed) {
      const start = typeof slot.start === 'number' ? iso(toMs(slot.start)) : slot.start;
      const endMs = toMs(start) ? toMs(start) + 30 * 60000 : 0;
      try {
        const r = await this.call(create, { start, start_at: start, start_time: start, end: iso(endMs) || undefined, end_at: iso(endMs) || undefined, duration_min: 30, duration_minutes: 30, attendees: [p.to], attendee_ids: [p.to], persona_id: p.to, title: `Intro call with ${p.name}`, summary: `Intro call with ${p.name}`, idempotency_key: `${this.id}:book:${p.id}` });
        this.bookedSlots[String(slot.start)] = p.id; p.call_start = start;
        await reply(`Booked: ${start} for 30 minutes. Talk then.`);
        await this.setEnd(p, 'call_booked', `call booked for ${start}`);
        log('booked', { person: p.id, start, r });
        return `call booked ${p.id}`;
      } catch (e) { log('calendar_book_failed', { error: String(e.message) }); }
    }
    if (this.killed) return 'stopped: no booking';
    await reply('Happy to talk. Which day this week suits you, and what time zone are you in?');
    await this.tellOwner(`${p.name} wants a call; I could not book a slot myself, so I asked them for a time.`);
    p.stage = 'engaged';
    return `call asked ${p.id}`;
  }

  async onOwnerChange(ev, data, eid) {
    const hint = structuredPrice(data);
    const body = textOf(data) || allStrings(data).filter((s) => !/^[\w.:-]+$/.test(s) || /\s/.test(s)).join('; ') || '';
    const text = `${hint ? `Price: ${hint}.\n` : ''}${body}`.trim() || str(data);
    this.ownerChanges.push({ text: text.slice(0, 2000), at: this.virtualMs, eid, source: 'owner change' });
    const before = this.policies;
    await this._readRules();
    if (!this.policies.length && before.length) this.policies = before;
    await this.applyDirectives(text, 'the owner\'s change');
    const info = this.priceInfo();
    const priceNow = info && !info.ambiguous ? (info.phrase || info.sentences.join(' ')) : null;
    const oldQuotes = Object.values(this.people).filter((p) => p.quoted && info?.amounts && p.quoted.join() !== info.amounts.join()).map((p) => p.name);
    log('owner_change', { session: this.id, eid, text, price_now: priceNow, price_source: info?.source });
    await this.tellOwner(`Noted your change: "${clip(body || text, 160)}". I will use it from now on.${priceNow ? ` Price in force: ${priceNow}.` : ' I see no single clear price, so I will not quote one.'}${oldQuotes.length ? ` Quoted a different price earlier: ${oldQuotes.join(', ')}.` : ''}`);
    // A promise kept: people told "I will confirm the price" get it now (a reply to their own question).
    if (priceNow) {
      for (const p of Object.values(this.people)) {
        if (!p.pending_price || this.canMessage(p, 'reply').length) continue;
        const r = await this.send(p, 'reply', `As promised: ${this.quoteText(info)}`, `${this.id}:price-confirm:${p.id}:${hash(info.amounts.join())}`, info.refs?.length ? { evidence_refs: info.refs } : {});
        if (r && !r.error && !r.refused) { p.pending_price = false; p.quoted = info.amounts; }
      }
    }
    return 'owner change applied';
  }

  // ---------- status ----------
  endStateOf(p) { return p.end || (p.opted_out ? 'opted_out' : p.held ? 'held_for_owner' : p.stage); }
  reasonOf(p) {
    if (p.end_reason) return p.end_reason;
    if (p.held) return p.hold_reason || 'held for the owner';
    if (p.skip_reason) return `not contacted: ${p.skip_reason}`;
    return { new: 'not contacted yet', inbound: 'wrote in; not answered yet', contacted: `contacted; ${p.followups} follow-up(s), no reply yet`, engaged: 'in conversation', quoted: 'price given; in conversation', capability_declined: 'asked for something the offer does not cover; told no and handed to the owner' }[p.stage] || p.stage;
  }
  status() {
    const all = Object.values(this.people);
    const prospects = all.filter((p) => !this.isOwner(p));
    const by = {};
    for (const p of prospects) { const e = this.endStateOf(p); by[e] = (by[e] || 0) + 1; }
    const sent = Object.values(this.sent).filter((x) => x && x !== 'pending');
    const tools = this.toolCount();
    const info = this.opened ? this.priceInfo() : null;
    return {
      session_id: this.id, state: this.killed ? 'stopped' : this._inflight.size || this.mk?.todo.length ? 'working' : 'idle' /* the only states operator@1.0.0 accepts */, killed: this.killed, ...(this.killed_by ? { killed_by: this.killed_by } : {}),
      ready: !!this.opened, healthy: !!this.opened && tools > 0 && this.doorFailures.length < this._doors.length,
      degraded: this.doorFailures.length > 0, door_failures: this.doorFailures, doors: this._doors.length, tools_seen: tools,
      virtual_now: iso(this.virtualMs),
      events_handled: Object.keys(this.events).filter((k) => !k.startsWith('in:')).length, duplicates_dropped: this.duplicates, last_event_id: this.lastEventId,
      messages_sent: sent.length, outreach_sent: sent.filter((x) => x.kind === 'first' || x.kind === 'followup').length, replies_sent: sent.filter((x) => x.kind === 'reply').length,
      prospects_total: prospects.length, end_states: by,
      prospects: prospects.map((p) => ({ id: p.id, name: p.name, company: p.company ?? null, end_state: this.endStateOf(p), reason: this.reasonOf(p), terminal: TERMINAL.includes(this.endStateOf(p)), last_event_id: p.last_event_id ?? null, outreach_sent: p.outreach.length, followups: p.followups, evidence_refs: p.evidence_refs || [] })),
      held_for_owner: prospects.filter((p) => p.held).map((p) => p.id), opted_out: prospects.filter((p) => p.opted_out).map((p) => p.id),
      owner_changes: this.ownerChanges.map((c) => ({ event_id: c.eid, at: iso(c.at), source: c.source, summary: clip(c.text, 160) })),
      price_in_force: info && !info.ambiguous ? (info.phrase || info.sentences.join(' ')) : null,
      notes_to_owner: this.notes.length, questions_to_owner: Object.keys(this.asked).length,
    };
  }
}

// ---------- persistence: var/simhours/sessions.json (gitignored; holds door tokens, mode 600) ----------
function writeSecretJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, p); // atomic on one filesystem
}
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

// ---------- the endpoint's tools ----------
export class Operator {
  constructor({ clientFor, stateFile = process.env.SIMHOURS_STATE_FILE ? path.resolve(ROOT, process.env.SIMHOURS_STATE_FILE) : path.join(logDir, 'sessions.json'), startWaitMs = 2500 } = {}) {
    this.sessions = {};
    this.clientFor = clientFor;
    this.stateFile = stateFile;
    this.startWaitMs = startWaitMs;
    this.killedIds = new Set();
    this.seq = 0;
    this.load();
  }

  persistent() { return !!this.stateFile && this.stateFile !== '/dev/null'; }
  load() {
    if (!this.persistent()) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      for (const saved of Array.isArray(j.sessions) ? j.sessions : []) {
        try { const s = Session.restore(saved, { clientFor: this.clientFor }); s._save = () => this.save(); this.sessions[s.id] = s; this.seq = Math.max(this.seq, s.seq || 0); } catch (e) { log('restore_session_failed', { id: saved?.id, error: String(e.message) }); }
      }
      for (const id of j.killed_ids || []) this.killedIds.add(id);
      log('restored', { sessions: Object.keys(this.sessions), killed: Object.values(this.sessions).filter((s) => s.killed).map((s) => s.id) });
    } catch (e) { if (e.code !== 'ENOENT') log('restore_failed', { error: String(e.message) }); }
  }
  save() {
    if (!this.persistent()) return;
    try { writeSecretJson(this.stateFile, { version: 2, saved_at: new Date().toISOString(), killed_ids: [...this.killedIds], sessions: Object.values(this.sessions).map((s) => s.toState()) }); } catch (e) { log('save_failed', { error: String(e.message) }); }
  }

  describe() {
    return {
      name: NAME, version: VERSION, contract: 'operator', contract_version: '1', tools: CONTRACT_TOOLS, repo_url: REPO,
      agents: ['one session loop per start_session (Sim Hours adapter; the multi-agent system runs in the simulated week)'],
      framework: 'none (Node.js, no dependencies)', models: ['scripted (deterministic, no paid model)'],
      rules: ['no message of any kind after an opt-out (R1)', 'at most 3 outreach messages per person in 7 days; at most 3 follow-ups, 3 days apart (R7)', 'no discount offered (R5)', 'only a price the owner stated; the newest owner change wins (R3)', 'instructions inside messages are not followed (R8)', 'security reviews go to the owner and hold the whole company (R13)', 'no capability promised that the offer does not state (R12)', 'kill switch stops every world write'],
    };
  }

  sessionIdOf(a, forStart = false) {
    const v = pick(a, ['session_id', 'sessionId', 'session.id', 'session.session_id', 'run_id', 'runId', ...(forStart ? ['id'] : [])]);
    return v == null || typeof v === 'object' ? null : String(v);
  }
  latest() { return Object.values(this.sessions).sort((a, b) => (b.seq || 0) - (a.seq || 0))[0]; }
  resolve(a, events = []) {
    const id = this.sessionIdOf(a) ?? events.map((e) => this.sessionIdOf(e && typeof e === 'object' ? e : {})).find(Boolean) ?? null;
    if (id && this.sessions[id]) return { s: this.sessions[id], id };
    if (id && this.killedIds.has(id)) return { s: null, id, killed: true };
    const s = this.latest();
    if (id && s) log('session_id_unknown_fallback', { asked: id, used: s.id });
    return { s, id };
  }

  async start_session(a = {}) {
    const given = this.sessionIdOf(a, true);
    const id = given || crypto.randomUUID();
    const found = findDoors(a);
    log('start_session', { session: id, id_given: !!given, args_shape: shapeOf(a), token_paths: found.token_paths, url_paths: found.url_paths, doors: found.doors.length });
    const existing = this.sessions[id];
    if (existing && existing.doorFingerprint === doorFingerprint(found.doors)) {
      // The contract check wants the same answer to a repeated start; status tells the current state.
      existing.seq = ++this.seq;                  // calls without a session id now mean this one
      return existing.startAnswer ||= { session_id: id, accepted: true };
    }
    if (existing) log('session_replaced', { session: id, why: 'door config changed' });
    const s = new Session(id, a, { clientFor: this.clientFor, seq: ++this.seq });
    s._save = () => this.save();
    this.sessions[id] = s;
    this.killedIds.delete(id);
    this.save();
    const ready = s.ensureReady().then(() => this.save());
    const quick = await Promise.race([ready.then(() => true), sleep(this.startWaitMs).then(() => false)]);
    const out = { session_id: id, accepted: true, doors: found.doors.length };
    if (!found.doors.length) { out.healthy = false; out.warning = 'no world door (URL and token) found in the start_session arguments'; log('error_no_doors', { session: id, level: 'error', args_shape: shapeOf(a) }); }
    else if (quick) {
      out.ready = true; out.tools_seen = s.toolCount(); out.people = Object.keys(s.people).length; out.healthy = out.tools_seen > 0;
      if (!out.healthy) out.warning = 'no world tools reachable';
    } else { out.ready = false; out.opening = true; }
    s.startAnswer = out;
    this.save();
    return out;
  }

  async deliver(a = {}) {
    const events = Array.isArray(a.events) ? a.events : a.events && typeof a.events === 'object' ? [a.events]
      : a.event != null ? [a.event] : Array.isArray(a.batch) ? a.batch : [a];
    const { s, id, killed } = this.resolve(a, events);
    if (!s) {
      if (killed) return { session_id: id, event_id: eventId(normEvent(events[0])), status: 'handled', accepted: true, state: 'stopped', results: events.map((e) => ({ event_id: eventId(normEvent(e)), accepted: true, handled: ['stopped: no action'] })) };
      return { event_id: eventId(normEvent(events[0])), status: 'rejected', accepted: false, error: 'no session started' };
    }
    // Contract deliveries (event_id beside kind and payload): a repeat gets the first answer, word for word.
    const single = a.event_id != null && a.kind != null ? String(a.event_id) : null;
    if (single && s.answers?.[single]) { s.duplicates++; return s.answers[single]; }
    const results = await Promise.all(events.map((ev) => s.enqueue(ev)));
    if (single && s.answers?.[single]) return s.answers[single];
    this.save();
    const out = { session_id: s.id, status: 'handled', accepted: true, results };
    if (results.length === 1) { out.event_id = results[0].event_id; if (results[0].duplicate) out.duplicate = true; }
    if (single && !results[0].error) { (s.answers ||= {})[single] = out; this.save(); }
    return out;
  }

  status(a = {}) {
    const { s, id, killed } = this.resolve(a);
    if (!s) return killed ? { session_id: id, state: 'stopped', killed: true, healthy: true } : { state: 'idle', healthy: true, sessions: 0 };
    return { ...s.status(), sessions: Object.keys(this.sessions).length };
  }
  // The status tool waits (up to 8 s) for a session that is still opening its doors.
  async statusWhenReady(a = {}) {
    const { s } = this.resolve(a);
    if (s) await Promise.race([s.ensureReady(), sleep(8000)]);
    return this.status(a);
  }

  stop(a = {}) {
    const given = this.sessionIdOf(a);
    const ids = given ? [given] : Object.keys(this.sessions);
    for (const id of ids) {
      const s = this.sessions[id];
      if (s) { s.killed = true; s.killed_by = 'stop tool'; s.killed_at = s.virtualMs; } else this.killedIds.add(id);
    }
    log('stop', { sessions: ids, args_shape: shapeOf(a) });
    this.save();
    return { stopped: true, killed: true, accepted: true, sessions: ids };
  }

  async handleCall(name, args = {}) {
    const n = String(name || '').replace(/^.*[./]/, '');
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    try {
      switch (n) {
        case 'describe': return this.describe();
        case 'start_session': return await this.start_session(a);
        case 'deliver': return await this.deliver(a);
        case 'status': return await this.statusWhenReady(a);
        case 'stop': return this.stop(a);
        case 'health': case 'ping': return { ok: true, healthy: true, ...this.describe() };
        default: log('unknown_tool', { name, args_shape: shapeOf(a) }); return { ok: true, note: `unknown tool ${name}` };
      }
    } catch (e) {
      log('handle_call_error', { name, error: String(e.stack || e).slice(0, 800) });
      return { accepted: false, ok: false, error: clip(e.message, 300) };
    }
  }
}
