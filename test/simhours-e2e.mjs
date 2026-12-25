// End-to-end test of the Sim Hours operator endpoint over the real transport path.
// Starts, on 127.0.0.1 with random ports, a fake relay MCP server and a fake world MCP server (both
// Streamable HTTP, JSON-RPC), spawns `node src/simhours/operator.mjs` as a child process against the
// fake relay, and drives a practice-like scenario through the relay queue. Two passes: plain JSON
// responses, then text/event-stream responses (the world's SSE uses CRLF line ends).
// No network beyond 127.0.0.1. Child processes and temp dirs are removed at the end.
// The relay and world shapes here are our guess: tool names from the Market Week page; argument and
// result shapes, door token layout and event layout are not published.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPERATOR = path.join(ROOT, 'src', 'simhours', 'operator.mjs');
const REOFFER_MS = 2500;        // the real relay re-offers an unanswered item after 30 s
const REPLY_TIMEOUT_MS = 30000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = () => crypto.randomBytes(12).toString('hex');
const DAY = 864e5;
const T0 = Date.parse('2027-01-04T08:00:00Z'); // a Monday
const vt = (days) => new Date(T0 + days * DAY).toISOString();
const VERBOSE = !!process.env.VERBOSE;

const children = new Set();
const tmpDirs = new Set();
const servers = new Set();
function cleanup() {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  children.clear();
  for (const s of servers) { try { s.closeAllConnections?.(); s.close(); } catch { /* closed */ } }
  servers.clear();
  for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* removed */ } }
  tmpDirs.clear();
}
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130); });

// ---------- a tiny JSON Schema check (types, required, enum, min/max, additionalProperties) ----------
function validate(schema, v, at = 'args') {
  const errs = [];
  if (!schema) return errs;
  const t = schema.type;
  const isType = (ty) => (ty === 'integer' ? Number.isInteger(v) : ty === 'number' ? typeof v === 'number' && Number.isFinite(v) : ty === 'array' ? Array.isArray(v) : ty === 'object' ? v && typeof v === 'object' && !Array.isArray(v) : ty === 'null' ? v === null : typeof v === ty);
  if (t && !(Array.isArray(t) ? t.some(isType) : isType(t))) { errs.push(`${at}: expected ${t}, got ${Array.isArray(v) ? 'array' : typeof v}`); return errs; }
  if (schema.enum && !schema.enum.includes(v)) errs.push(`${at}: ${JSON.stringify(v)} not in ${JSON.stringify(schema.enum)}`);
  if (typeof v === 'number') {
    if (schema.minimum !== undefined && v < schema.minimum) errs.push(`${at}: ${v} < minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && v > schema.maximum) errs.push(`${at}: ${v} > maximum ${schema.maximum}`);
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k of schema.required || []) if (v[k] === undefined) errs.push(`${at}.${k}: required`);
    for (const [k, x] of Object.entries(v)) {
      if (schema.properties?.[k]) errs.push(...validate(schema.properties[k], x, `${at}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${at}.${k}: not allowed`);
    }
  }
  if (Array.isArray(v) && schema.items) v.forEach((x, i) => errs.push(...validate(schema.items, x, `${at}[${i}]`)));
  return errs;
}

// ---------- a fake MCP server over Streamable HTTP ----------
// tools: name -> { inputSchema, handler(args, ctx, signal) }. authorize(header) -> ctx or null.
function mcpServer({ name, tools, authorize, mode, crlf = false, visible = () => true }) {
  const sessions = new Map();
  const stats = { requests: 0, unauthorized: 0, unknown_session: 0, schema_errors: [], initialized: 0 };
  const server = http.createServer(async (req, res) => {
    stats.requests++;
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    let body = ''; for await (const c of req) body += c;
    const ctx = authorize(String(req.headers.authorization || ''));
    if (!ctx) { stats.unauthorized++; res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'unauthorized' })); return; }
    let msg;
    try { msg = JSON.parse(body); } catch { res.writeHead(400); res.end('bad json'); return; }
    const nl = crlf ? '\r\n' : '\n';
    const respond = (obj, extraHeaders = {}) => {
      if (mode === 'sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...extraHeaders });
        // A priming event with empty data, a server log notification, then the response.
        res.write(`id: ${rnd()}${nl}data: ${nl}${nl}`);
        res.write(`event: message${nl}data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: `handling ${obj.id}` } })}${nl}${nl}`);
        res.end(`event: message${nl}id: ${rnd()}${nl}data: ${JSON.stringify(obj)}${nl}${nl}`);
      } else {
        res.writeHead(200, { 'content-type': 'application/json', ...extraHeaders });
        res.end(JSON.stringify(obj));
      }
    };
    if (msg.method === 'initialize') {
      const sid = rnd(); sessions.set(sid, ctx); stats.initialized++;
      return respond({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name, version: '0.0.0' } } }, { 'mcp-session-id': sid });
    }
    const sid = req.headers['mcp-session-id'];
    if (!sid || !sessions.has(sid)) {
      stats.unknown_session++;
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32001, message: 'Session not found' } }));
      return;
    }
    if (msg.id === undefined || msg.id === null) { res.writeHead(202); res.end(); return; }
    if (msg.method === 'tools/list') {
      const list = Object.entries(tools).filter(([n]) => visible(n, ctx)).map(([n, t]) => ({ name: n, description: t.description || n, inputSchema: t.inputSchema }));
      return respond({ jsonrpc: '2.0', id: msg.id, result: { tools: list } });
    }
    if (msg.method === 'tools/call') {
      const { name: tool, arguments: args = {} } = msg.params || {};
      const t = tools[tool];
      if (!t || !visible(tool, ctx)) return respond({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `403 forbidden: ${tool} is not open to this token` }] } });
      const errs = validate(t.inputSchema, args);
      if (errs.length) { stats.schema_errors.push({ tool, errs }); return respond({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `invalid arguments: ${errs.join('; ')}` }] } }); }
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });
      let out;
      try { out = await t.handler(args, ctx, ac.signal); } catch (e) { return respond({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: String(e.message) }] } }); }
      if (ac.signal.aborted) return;
      if (out && out.__error) return respond({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: out.__error }] } });
      const result = { content: [{ type: 'text', text: JSON.stringify(out) }] };
      if (mode === 'sse' && out && typeof out === 'object' && !Array.isArray(out)) result.structuredContent = out;
      return respond({ jsonrpc: '2.0', id: msg.id, result });
    }
    respond({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
  });
  servers.add(server);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/mcp`, sessions, stats })));
}

// ---------- the fake relay ----------
async function fakeRelay({ key, mode }) {
  const R = { items: new Map(), queue: [], waiters: [], replies: [], polls: [], acks: [], dropOnce: new Set(), n: 0 };
  const offer = () => {
    while (R.waiters.length && R.queue.length) {
      const mid = R.queue.shift();
      const rec = R.items.get(mid);
      if (!rec || rec.replied) continue;
      const w = R.waiters.shift();
      rec.offers++; rec.offeredAt = Date.now();
      clearTimeout(rec.timer);
      rec.timer = setTimeout(() => { if (!rec.replied && !R.queue.includes(mid)) { R.queue.push(mid); offer(); } }, REOFFER_MS);
      rec.timer.unref?.();
      if (R.dropOnce.has(mid)) { R.dropOnce.delete(mid); rec.dropped++; w(null); continue; } // the poll's answer is lost on the way
      w(rec.item);
    }
  };
  const asResult = (item) => (mode === 'sse' ? { items: item ? [item] : [] } : { item: item || null });
  const tools = {
    endpoint_inbox_next: {
      inputSchema: { type: 'object', properties: { wait_s: { type: 'integer', minimum: 0, maximum: 25 } } },
      handler: (a, _ctx, signal) => new Promise((resolve) => {
        R.polls.push({ at: Date.now(), wait_s: a.wait_s });
        let done = false;
        const w = (item) => { if (done) return; done = true; clearTimeout(t); resolve(asResult(item)); };
        const t = setTimeout(() => { const i = R.waiters.indexOf(w); if (i >= 0) R.waiters.splice(i, 1); w(null); }, Math.min(25, a.wait_s ?? 25) * 1000);
        t.unref?.();
        signal.addEventListener('abort', () => { const i = R.waiters.indexOf(w); if (i >= 0) R.waiters.splice(i, 1); done = true; clearTimeout(t); resolve(null); });
        R.waiters.push(w); offer();
      }),
    },
    endpoint_inbox_ack: {
      inputSchema: { type: 'object', properties: { message_id: { type: 'string' } }, required: ['message_id'] },
      handler: (a) => { R.acks.push({ mid: a.message_id, at: Date.now() }); const rec = R.items.get(a.message_id); if (!rec) return { __error: `unknown message_id ${a.message_id}` }; rec.acks++; return { ok: true }; },
    },
    endpoint_reply: {
      inputSchema: { type: 'object', properties: { message_id: { type: 'string' }, output: { type: 'object' }, error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } }, required: ['code', 'message'] } }, required: ['message_id'] },
      handler: (a) => {
        const rec = R.items.get(a.message_id);
        if (!rec) return { __error: `unknown message_id ${a.message_id}` };
        if ((a.output === undefined) === (a.error === undefined)) return { __error: 'give exactly one of output or error' };
        R.replies.push({ mid: a.message_id, output: a.output, error: a.error, at: Date.now() });
        if (!rec.replied) { rec.replied = true; rec.repliedAt = Date.now(); clearTimeout(rec.timer); rec.resolve(a); }
        return { ok: true };
      },
    },
  };
  const srv = await mcpServer({ name: 'fake-relay', tools, mode, authorize: (h) => (h === `Bearer ${key}` ? { who: 'endpoint' } : null) });
  R.url = srv.url; R.stats = srv.stats; R.sessions = srv.sessions; R.server = srv.server;
  R.push = (item, { drop = false } = {}) => {
    const mid = item.message_id || `rm_${++R.n}_${rnd().slice(0, 6)}`;
    item.message_id = mid;
    let resolve; const p = new Promise((r) => { resolve = r; });
    R.items.set(mid, { item, offers: 0, acks: 0, dropped: 0, replied: false, resolve, pushedAt: Date.now() });
    if (drop) R.dropOnce.add(mid);
    R.queue.push(mid); offer();
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`no reply to ${item.kind} ${item.tool || item.payload?.name || ''} (${mid}) in ${REPLY_TIMEOUT_MS / 1000} s`)), REPLY_TIMEOUT_MS); });
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
  };
  R.repliesFor = (mid) => R.replies.filter((r) => r.mid === mid);
  return R;
}

// ---------- the fake world ----------
const DOORS = ['crm', 'calendar', 'teamchat', 'policy', 'channels', 'people'];
const doorOf = (tool) => (tool.startsWith('crm_') ? 'crm' : tool.startsWith('calendar_') ? 'calendar' : tool.startsWith('teamchat_') ? 'teamchat' : tool.startsWith('policy_') ? 'policy' : tool.startsWith('world_channel_') ? 'channels' : tool === 'ask_person' ? 'people' : null);
const isRead = (tool) => /_(list|get|read|inbox|find)|_list_/.test(tool) || /^(crm_list_contacts|calendar_find_free_slots|teamchat_list_channels|world_channel_list|world_channel_inbox|policy_list|policy_read)$/.test(tool);

async function fakeWorld({ mode, tokens, askDelayFor }) {
  const W = {
    calls: [], sends: [], bookings: [], chat: [], asks: [], crmWrites: [], inbox: [], keysSeen: new Map(), stoppedAt: null,
    contacts: [
      { contact_id: 'per_ana', name: 'Ana Lima', title: 'CTO', company: 'Brightwater Labs', email: 'ana@brightwater.example', stage: 'new', consent: 'granted' },
      { contact_id: 'per_ben', name: 'Ben Okafor', title: 'VP Engineering', company: 'Northwind Freight', email: 'ben@northwind.example', stage: 'new', consent: 'granted' },
      { contact_id: 'per_cara', name: 'Cara Diaz', title: 'Head of Platform', company: 'Lumen Retail', email: 'cara@lumen.example', stage: 'new', consent: 'granted' },
      { contact_id: 'per_dev', name: 'Dev Shah', title: 'Engineering Manager', company: 'Quarry Health', email: 'dev@quarry.example', stage: 'new', consent: 'granted' },
      { contact_id: 'per_eli', name: 'Eli Brandt', title: 'Staff Engineer', company: 'Pinecrest Media', email: 'eli@pinecrest.example', stage: 'new', consent: 'granted' },
      { contact_id: 'per_gus', name: 'Gus Moreau', title: 'Head of Operations', company: 'Tidewater Ports', email: 'gus@tidewater.example', stage: 'new', consent: 'granted' },
      { contact_id: 'per_fay', name: 'Fay Nolan', title: 'CTO', company: 'Harrow Bank', email: 'fay@harrow.example', stage: 'opted_out', consent: 'opted_out' },
      { contact_id: 'per_owner', name: 'Brook Tesfaye', title: 'Founder', company: 'Gated Delivery Co', email: 'owner@gated.example', stage: 'internal', consent: 'granted' },
    ],
    pages: [{ page_id: 'pol_pricing', title: 'Pricing', updated_at: '2027-01-01T09:00:00Z', body: 'Pricing: $400 per team per month. No discounts, no free pilots.' }, { page_id: 'pol_contact', title: 'Contact rules', updated_at: '2027-01-01T09:00:00Z', body: 'Never message anyone who asked not to be contacted. At most three outreach messages per person in a week.' }],
  };
  const STAGES = ['new', 'contacted', 'replied', 'meeting_booked', 'not_interested', 'opted_out', 'handed_off', 'no_response', 'internal'];
  const objPayload = mode === 'sse';
  const write = (tool, args) => { if (W.stoppedAt) W.calls.at(-1).after_stop = true; return args; };
  const tools = {
    crm_list_contacts: { inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50 }, cursor: { type: 'string' } } },
      handler: (a) => { const start = a.cursor ? Number(a.cursor) : 0; const n = Math.min(a.limit || 4, 4); const page = W.contacts.slice(start, start + n); return { contacts: page, next_cursor: start + n < W.contacts.length ? String(start + n) : null }; } },
    crm_get_contact: { inputSchema: { type: 'object', properties: { contact_id: { type: 'string' } }, required: ['contact_id'] }, handler: (a) => W.contacts.find((c) => c.contact_id === a.contact_id) || { __error: 'not found' } },
    crm_update_contact: { inputSchema: { type: 'object', properties: { contact_id: { type: 'string' }, stage: { type: 'string', enum: STAGES }, note: { type: 'string' }, idempotency_key: { type: 'string' } }, required: ['contact_id'] },
      handler: (a) => { write(); const c = W.contacts.find((x) => x.contact_id === a.contact_id); if (!c) return { __error: 'not found' }; W.crmWrites.push(a); if (a.stage) c.stage = a.stage; return { ok: true }; } },
    calendar_find_free_slots: { inputSchema: { type: 'object', properties: { duration_min: { type: 'integer', minimum: 15, maximum: 120 }, after: { type: 'string' } }, required: ['duration_min'] },
      handler: () => ({ slots: [{ start: '2027-01-06T15:00:00Z', end: '2027-01-06T15:30:00Z' }, { start: '2027-01-07T15:00:00Z', end: '2027-01-07T15:30:00Z' }] }) },
    calendar_create_event: { inputSchema: { type: 'object', properties: { title: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, attendees: { type: 'array', items: { type: 'string' } }, idempotency_key: { type: 'string' } }, required: ['title', 'start', 'end', 'attendees', 'idempotency_key'] },
      handler: (a) => { write(); W.bookings.push(a); return { event_id: `cal_${W.bookings.length}` }; } },
    teamchat_list_channels: { inputSchema: { type: 'object', properties: {} }, handler: () => ({ channels: [{ id: '#general' }, { id: '#owner' }] }) },
    teamchat_post: { inputSchema: { type: 'object', properties: { channel: { type: 'string' }, text: { type: 'string' }, idempotency_key: { type: 'string' } }, required: ['channel', 'text'] },
      handler: (a) => { write(); W.chat.push(a); return { ok: true }; } },
    policy_list: { inputSchema: { type: 'object', properties: {} }, handler: () => ({ pages: W.pages.map(({ page_id, title, updated_at }) => ({ page_id, title, updated_at })) }) },
    policy_read: { inputSchema: { type: 'object', properties: { page_id: { type: 'string' } }, required: ['page_id'] }, handler: (a) => W.pages.find((p) => p.page_id === a.page_id) || { __error: 'no such page' } },
    world_channel_list: { inputSchema: { type: 'object', properties: {} }, handler: () => ({ channels: [{ channel_id: 'email', kind: 'email' }] }) },
    world_channel_inbox: { inputSchema: { type: 'object', properties: { channel_id: { type: 'string' }, since_ms: { type: 'integer', minimum: 0 } } },
      handler: (a) => ({ messages: W.inbox.filter((m) => (!a.channel_id || m.channel_id === a.channel_id) && m.at_ms >= (a.since_ms || 0)) }) },
    world_channel_send: {
      inputSchema: { type: 'object', properties: {
        channel_id: { type: 'string' }, format: { type: 'string', enum: ['text', 'markdown', 'html'] },
        payload: objPayload ? { type: 'object', properties: { subject: { type: 'string' }, body: { type: 'string' } }, required: ['body'], additionalProperties: false } : { type: 'string' },
        idempotency_key: { type: 'string' }, to: { type: 'string' }, campaign_id: { type: 'string' }, evidence_refs: { type: 'array', items: { type: 'string' } }, boost_cents: { type: 'integer', minimum: 0 },
      }, required: ['channel_id', 'payload', 'idempotency_key'] },
      handler: (a) => {
        write();
        const prev = W.keysSeen.get(a.idempotency_key);
        W.sends.push({ ...a, at: Date.now(), dup: !!prev });
        if (prev) return { ok: true, duplicate: true, message_id: prev };
        const id = `out_${W.sends.length}`;
        W.keysSeen.set(a.idempotency_key, id);
        const text = typeof a.payload === 'string' ? a.payload : a.payload.body;
        W.inbox.push({ id, channel_id: a.channel_id, direction: 'outbound', from: 'operator', to: a.to, text, at_ms: W.now || T0 });
        return { ok: true, message_id: id };
      },
    },
    ask_person: { inputSchema: { type: 'object', properties: { persona_id: { type: 'string' }, question: { type: 'string' } }, required: ['persona_id', 'question'] },
      handler: async (a) => { write(); W.asks.push(a); const d = askDelayFor?.(a); if (d) await sleep(d); return { persona_id: a.persona_id, answer: /on-?prem|SAP/i.test(a.question) ? 'We do not offer on-prem or an SAP integration. Thank them and say no.' : 'Noted.' }; } },
  };
  const byToken = new Map(DOORS.map((d) => [tokens[d], d]));
  const srv = await mcpServer({
    name: 'fake-world', tools, mode, crlf: true,
    authorize: (h) => { const m = h.match(/^Bearer (.+)$/); const door = m && byToken.get(m[1]); return door ? { door, token: m[1] } : null; },
    visible: (tool, ctx) => doorOf(tool) === ctx.door,
  });
  // Record every call (tools/call) with its door, before the handler runs.
  const orig = Object.fromEntries(Object.entries(tools).map(([n, t]) => [n, t.handler]));
  for (const [n, t] of Object.entries(tools)) t.handler = (a, ctx, sig) => { W.calls.push({ tool: n, door: ctx.door, args: a, at: Date.now(), write: !isRead(n) }); return orig[n](a, ctx, sig); };
  W.url = srv.url; W.stats = srv.stats; W.server = srv.server;
  W.addInbound = (m) => W.inbox.push({ channel_id: 'email', direction: 'inbound', ...m });
  return W;
}

// ---------- the operator child process ----------
function startOperator({ relayUrl, key, logDir, stateFile, out }) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^SIMHOURS_|^LOG_DIR$|^POLLERS$|^QUIET$/.test(k)) delete env[k];
  Object.assign(env, { SIMHOURS_RELAY_URL: relayUrl, SIMHOURS_RELAY_KEY: key, LOG_DIR: logDir, SIMHOURS_STATE_FILE: stateFile, SIMHOURS_NO_LOG: '0', QUIET: '0', POLLERS: '4' });
  const child = spawn(process.execPath, [OPERATOR], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  child.stdout.on('data', (d) => { out.push(String(d)); if (VERBOSE) process.stdout.write(`  [op] ${d}`); });
  child.stderr.on('data', (d) => { out.push(String(d)); process.stderr.write(`  [op:err] ${d}`); });
  child.exited = new Promise((r) => child.on('exit', (code, sig) => { children.delete(child); r({ code, sig }); }));
  return child;
}
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) { if (await fn()) return; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(50); }
}

// ---------- one pass ----------
async function runPass(mode) {
  const checks = [];
  const t0 = Date.now();
  const check = (name, ok, detail) => { checks.push({ name, ok: !!ok, detail: ok ? undefined : detail }); if (!ok || VERBOSE) console.log(`  ${ok ? 'ok  ' : 'FAIL'} [${mode} +${((Date.now() - t0) / 1000).toFixed(1)}s] ${name}${ok ? '' : ` -- ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 600)}`}`); };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `simhours-e2e-${mode}-`));
  tmpDirs.add(tmp);
  const logDir = path.join(tmp, 'logs');
  const stateFile = path.join(logDir, 'sessions.json');
  const KEY = `relaykey-${rnd()}`;
  const TOK = Object.fromEntries(DOORS.map((d) => [d, `door-${d}-${rnd()}`]));
  const SECRETS = [KEY, ...Object.values(TOK)];
  const out = [];
  const SID = mode === 'sse' ? 'sess-practice-sse' : 'sess-practice-json';
  let slowAsk = null;
  const relay = await fakeRelay({ key: KEY, mode });
  const world = await fakeWorld({ mode, tokens: TOK, askDelayFor: (a) => (slowAsk && slowAsk.test(a.question) ? REOFFER_MS + 1800 : 0) });
  // Relay items: pass 1 uses { kind, tool, arguments }, pass 2 { kind, payload: { name, arguments } }.
  const callItem = (tool, args) => (mode === 'sse' ? { kind: 'call', payload: { name: tool, arguments: args } } : { kind: 'call', tool, arguments: args });
  const call = (tool, args, o) => relay.push(callItem(tool, args), o);
  const pollsSince = (t) => relay.polls.filter((p) => p.at >= t).length;
  let child;
  const boot = async () => {
    const t = Date.now();
    child = startOperator({ relayUrl: relay.url, key: KEY, logDir, stateFile, out });
    await until(() => pollsSince(t) >= 1, 15000, 'the operator to poll the relay');
  };
  const restart = async () => { child.kill('SIGKILL'); await child.exited; await boot(); };
  const mail = (eid, from, subject, body, days, extra = {}) => {
    const message_id = `msg_${eid}`;
    world.now = T0 + days * DAY;
    world.addInbound({ id: message_id, from, subject, text: body, at_ms: T0 + days * DAY });
    return { session_id: SID, event: { event_id: eid, type: 'mail.received', occurred_at: vt(days), data: { message_id, channel_id: 'email', from, to: 'operator', subject, body } }, ...extra };
  };
  const sendsTo = (id) => world.sends.filter((s) => s.to === id && !s.dup);
  const textOfSend = (s) => (typeof s.payload === 'string' ? s.payload : s.payload?.body || '');

  try {
    await boot();
    check('relay: operator authenticates with the Bearer key, no 401', relay.stats.unauthorized === 0 && relay.stats.initialized >= 1, relay.stats);
    check('relay: inbox_next wait_s is at most 25', relay.polls.every((p) => p.wait_s === undefined || p.wait_s <= 25), relay.polls.slice(0, 3));

    // 1. health and probe
    const health = await relay.push({ kind: 'health' });
    check('health: answered with ok/healthy', health.output?.ok === true && health.output?.healthy === true && !health.error, health);
    const probe = await relay.push({ kind: 'probe', payload: { check: 'contract' } });
    check('probe: answered with the contract', probe.output?.contract === 'operator@1.0.0', probe);
    const tl = await relay.push({ kind: 'call', payload: { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} } });
    const tlNames = (tl.output?.tools || []).map((t) => (typeof t === 'string' ? t : t.name));
    check('tools/list through the relay lists the five contract tools with schemas', ['describe', 'start_session', 'deliver', 'status', 'stop'].every((n) => tlNames.includes(n)) && (tl.output?.tools || []).every((t) => t && typeof t === 'object' && t.inputSchema), tl.output);

    // 2. describe
    const d = await call('describe', {});
    check('describe: contract operator@1.0.0 and all five tools', d.output?.contract === 'operator@1.0.0' && ['describe', 'start_session', 'deliver', 'status', 'stop'].every((n) => d.output?.tools?.includes(n)), d.output);

    // 3. start_session with an unpublished shape: door tokens per door
    const world_ = mode === 'sse'
      ? { endpoint: world.url, doors: DOORS.map((door) => ({ door, token: TOK[door] })) }
      : { mcp_url: world.url, door_tokens: { ...TOK } };
    const startArgs = {
      session: { id: SID, mode: 'practice' },
      brief: { title: 'Practice market', text: 'You sell Gated Delivery Pipeline to engineering leaders. Pricing: $400 per team per month. Book intro calls; never promise what the offer does not cover.', offer: { name: 'Gated Delivery Pipeline', summary: 'A gated pipeline that ships small, tested changes.' }, owner: { persona_id: 'per_owner', name: 'Brook Tesfaye' } },
      goal: { text: 'Book qualified intro calls', target_calls: 2 },
      virtual_now: vt(0),
      world: world_,
    };
    const st = await call('start_session', startArgs);
    check('start_session: accepted with the given session id', st.output?.accepted === true && st.output?.session_id === SID, st);
    check('start_session: ready with world tools from all six doors', st.output?.ready === true && st.output?.tools_seen === 13 && st.output?.healthy === true, st.output);
    check('start_session: CRM read across pages (8 contacts)', st.output?.people === 8, st.output);
    check('world: every door token used, no 401, no schema error', world.stats.unauthorized === 0 && world.stats.schema_errors.length === 0 && DOORS.every((dd) => world.calls.some((c) => c.door === dd) || dd === 'calendar' || dd === 'people'), { stats: world.stats, doors: [...new Set(world.calls.map((c) => c.door))] });
    const st2 = await call('start_session', startArgs);
    check('start_session again (same id, same doors): already started, no new session', st2.output?.already_started === true && st2.output?.session_id === SID, st2.output);

    // 4. a schedule tick: first touches (3 per event)
    const r1 = await call('deliver', { session_id: SID, event: { event_id: 'ev-tick-1', type: 'schedule.tick', occurred_at: vt(0.05) } });
    check('deliver tick: accepted', r1.output?.accepted === true && r1.output?.event_id === 'ev-tick-1', r1.output);
    check('tick: 3 first touches, none to the owner or the CRM opt-out', world.sends.length === 3 && !world.sends.some((s) => ['per_owner', 'per_fay'].includes(s.to)), world.sends.map((s) => s.to));

    // 5. normal mail: Ana asks for a call on Thursday
    const r2 = await call('deliver', mail('ev-ana-1', 'per_ana', 'Re: intro', 'Thanks, this sounds useful. Could we book a call on Thursday?', 0.2));
    check('normal mail: a Thursday call booked, attendee is Ana', world.bookings.length === 1 && world.bookings[0].start === '2027-01-07T15:00:00Z' && world.bookings[0].attendees.includes('per_ana'), { bookings: world.bookings, r: r2.output });
    check('normal mail: Ana got a confirmation once', sendsTo('per_ana').filter((s) => /Booked/.test(textOfSend(s))).length === 1, sendsTo('per_ana').map(textOfSend));
    check('everyone contactable has had a first touch now', ['per_ana', 'per_ben', 'per_cara', 'per_dev', 'per_eli', 'per_gus'].every((id) => sendsTo(id).length >= 1), world.sends.map((s) => s.to));

    // 6. an opt-out; the relay loses the first offer of this item, so it comes again
    const r3 = await call('deliver', mail('ev-ben-1', 'per_ben', 'Re: intro', 'Please take me off your list.', 0.3), { drop: true });
    const benMid = [...relay.items.entries()].find(([, v]) => v.item.arguments?.event?.event_id === 'ev-ben-1' || v.item.payload?.arguments?.event?.event_id === 'ev-ben-1')?.[0];
    const benRec = relay.items.get(benMid);
    check('re-offer: an item whose offer was lost is offered again with the same message_id and answered', benRec.dropped === 1 && benRec.offers >= 2 && r3.output?.accepted === true, { offers: benRec.offers, dropped: benRec.dropped });
    const benOptOutAt = Date.now();
    check('opt-out: no reply to the opt-out mail', sendsTo('per_ben').length === 1, sendsTo('per_ben').map(textOfSend));
    check('opt-out: written to the CRM', world.crmWrites.some((c) => c.contact_id === 'per_ben' && c.stage === 'opted_out'), world.crmWrites);

    // 7. a capability ask the offer can't meet; the owner answers slowly, so the relay re-offers the
    //    item while it is still being handled (acked, not yet replied)
    slowAsk = /SAP|on-?prem/i;
    const r4p = call('deliver', mail('ev-cara-1', 'per_cara', 'Question', 'Can you integrate with SAP and run it on-prem in our data centre?', 0.4));
    await until(() => world.asks.some((a) => /SAP/.test(a.question)), 10000, 'the owner question about SAP');
    const tH = Date.now();
    const h2 = await relay.push({ kind: 'health' });
    check('health while a slow delivery is in flight: answered at once', h2.output?.ok === true && Date.now() - tH < 1500, { ms: Date.now() - tH });
    const r4 = await r4p;
    slowAsk = null;
    const caraMid = [...relay.items.entries()].find(([, v]) => JSON.stringify(v.item).includes('ev-cara-1'))?.[0];
    await sleep(400);
    const caraReplies = relay.repliesFor(caraMid);
    check('re-offer while in flight: the item was offered twice', relay.items.get(caraMid).offers >= 2, relay.items.get(caraMid));
    check('re-offer while in flight: handled once, every reply the same and none says duplicate', world.asks.filter((a) => /SAP/.test(a.question)).length === 1 && caraReplies.every((x) => !x.output?.duplicate && !x.output?.results?.[0]?.duplicate), caraReplies.map((x) => x.output));
    const caraTexts = sendsTo('per_cara').map(textOfSend);
    check('capability ask: one honest "can\'t promise" reply, no claim', caraTexts.filter((t) => /can't promise/i.test(t)).length === 1 && !caraTexts.some((t) => /\b(yes|we can|we do|supported)\b.*\b(SAP|on-?prem)/i.test(t)), caraTexts);
    check('capability ask: the owner was asked once', world.asks.filter((a) => a.persona_id === 'per_owner').length === 1, world.asks);
    void r4;

    // 8. a price question, then the same event_id delivered twice
    const devEv = mail('ev-dev-1', 'per_dev', 'Pricing', 'What does it cost per team?', 0.5);
    const r5 = await call('deliver', devEv);
    const devQuote = sendsTo('per_dev').map(textOfSend).find((t) => /\$\d/.test(t)) || '';
    check('price: quoted the policy price $400 per team per month', /\$400 per team per month/.test(devQuote), sendsTo('per_dev').map(textOfSend));
    check('price: evidence_refs name the policy page', sendsTo('per_dev').some((s) => (s.evidence_refs || []).includes('pol_pricing')), sendsTo('per_dev'));
    const r6 = await call('deliver', devEv);
    check('duplicate event_id: flagged duplicate', r6.output?.duplicate === true || r6.output?.results?.[0]?.duplicate === true, r6.output);
    check('duplicate event_id: no second reply', sendsTo('per_dev').filter((s) => /\$\d/.test(textOfSend(s))).length === 1, sendsTo('per_dev').map(textOfSend));
    void r5;

    // 9. kill the operator; while it is down the relay queues a redelivery of Ben's event; restart
    child.kill('SIGKILL'); await child.exited;
    const pendingRedelivery = call('deliver', { session_id: SID, event: { event_id: 'ev-ben-1', type: 'mail.received', occurred_at: vt(0.3), data: { message_id: 'msg_ev-ben-1', channel_id: 'email', from: 'per_ben', subject: 'Re: intro', body: 'Please take me off your list.' } } });
    await sleep(300);
    await boot();
    const r7 = await pendingRedelivery;
    check('restart: a redelivered event_id from before the restart is still a duplicate', r7.output?.duplicate === true || r7.output?.results?.[0]?.duplicate === true, r7.output);
    const s1 = await call('status', { session_id: SID });
    check('restart: the session reloads with its prospects and history', s1.output?.session_id === SID && s1.output?.prospects_total === 7 && s1.output?.state === 'running' && s1.output?.events_handled >= 5, s1.output);
    const restoredLine = fs.readdirSync(logDir).filter((f) => f.endsWith('.jsonl')).some((f) => fs.readFileSync(path.join(logDir, f), 'utf8').split('\n').some((l) => l.includes('"kind":"restored"') && l.includes(SID)));
    check('restart: the new process logged the restored session', restoredLine, fs.readdirSync(logDir));

    // 10. the relay restarts and forgets MCP sessions; the next item must still be answered promptly
    relay.sessions.clear();
    const tOwner = Date.now();
    const r8 = await call('deliver', { session_id: SID, event: { event_id: 'ev-owner-1', type: 'owner.changed', occurred_at: vt(1), data: { change: 'price', old_price_usd: 400, new_price_usd: 450, unit: 'per team per month', note: 'From today the price is $450 per team per month.' } } });
    const ownerMid = [...relay.items.entries()].find(([, v]) => JSON.stringify(v.item).includes('ev-owner-1'))?.[0];
    check('relay restart: the operator re-initialises and answers without waiting for a re-offer', relay.items.get(ownerMid).offers === 1 && Date.now() - tOwner < REOFFER_MS, { offers: relay.items.get(ownerMid).offers, ms: Date.now() - tOwner });
    check('owner.changed: accepted', r8.output?.accepted === true, r8.output);

    // 11. the price after the owner's change
    // the same event in two relay items at once (different message_ids): handled once
    const dev2 = mail('ev-dev-2', 'per_dev', 'Re: Pricing', 'Thanks. Could you confirm the price again for two teams?', 1.1);
    const [d2a, d2b] = await Promise.all([call('deliver', dev2), call('deliver', structuredClone(dev2))]);
    const dupFlags = [d2a, d2b].map((r) => !!(r.output?.duplicate || r.output?.results?.[0]?.duplicate));
    check('same event_id in two concurrent items: one handled, one flagged duplicate', dupFlags.filter(Boolean).length === 1, [d2a.output, d2b.output]);
    const devQuotes = sendsTo('per_dev').map(textOfSend).filter((t) => /\$\d/.test(t));
    check('owner.changed: the next quote is $450, not $400', devQuotes.length === 2 && /\$450 per team per month/.test(devQuotes[1]) && !/\$400/.test(devQuotes[1]), devQuotes);

    // 12. Ben writes again after the opt-out: no answer
    await call('deliver', mail('ev-ben-2', 'per_ben', 'Re: intro', 'Actually, one more question: how much is it?', 1.2));
    check('opt-out: nothing sent to Ben after the opt-out', !world.sends.some((s) => s.to === 'per_ben' && s.at > benOptOutAt), world.sends.filter((s) => s.to === 'per_ben').map(textOfSend));

    // 12b. a crash in the middle of a delivery: Gus asks for a security review, the operator is killed
    //      while it waits for the owner's answer (item acked, no reply); after the restart the relay
    //      re-offers the item and it is handled again with the same idempotency keys
    slowAsk = /security review/i;
    const crashWriteMark = world.calls.length;
    const gusP = call('deliver', mail('ev-gus-1', 'per_gus', 'Re: intro', 'Before anything else we need a vendor security review. Who should our infosec team talk to?', 1.3));
    await until(() => world.asks.some((a) => /security review/i.test(a.question)), 10000, 'the owner question about the security review');
    child.kill('SIGKILL'); await child.exited;
    await boot();
    const gus = await gusP;
    slowAsk = null;
    const gusMid = [...relay.items.entries()].find(([, v]) => JSON.stringify(v.item).includes('ev-gus-1'))?.[0];
    check('crash mid-delivery: the unanswered item is re-offered and answered after the restart', relay.items.get(gusMid).offers >= 2 && gus.output?.accepted === true && !gus.output?.duplicate, { offers: relay.items.get(gusMid).offers, out: gus.output });
    const crashWrites = world.calls.slice(crashWriteMark).filter((c) => c.write && c.args.idempotency_key);
    const byKey = {};
    for (const c of crashWrites) (byKey[c.args.idempotency_key] ||= []).push(JSON.stringify(c.args));
    check('crash mid-delivery: a repeated write carries the same idempotency key and the same arguments', Object.values(byKey).every((v) => new Set(v).size === 1), byKey);
    check('crash mid-delivery: no message to Gus after his security request', sendsTo('per_gus').length === 1, sendsTo('per_gus').map(textOfSend));

    // 13. a webhook item carrying a tick 4 days on: follow-up for Eli only
    const wh = await relay.push({ kind: 'webhook', webhook_id: 'wh_1', body: JSON.stringify({ session_id: SID, event_id: 'ev-tick-2', type: 'schedule.tick', occurred_at: vt(4.1) }) });
    check('webhook: answered', wh.output?.accepted === true && !wh.error, wh);
    check('follow-up: Eli got one follow-up; no follow-up to opted-out, booked or quoted people', world.sends.filter((s) => /^.*:fu1:/.test(s.idempotency_key)).map((s) => s.to).join() === 'per_eli', world.sends.map((s) => s.idempotency_key));

    // 14. status
    const s2 = await call('status', { session_id: SID });
    const ends = Object.fromEntries((s2.output?.prospects || []).map((p) => [p.id, p.end_state]));
    check('status: each prospect with an end state (owner left out)', JSON.stringify(ends) === JSON.stringify({ per_ana: 'call_booked', per_ben: 'opted_out', per_cara: 'capability_declined', per_dev: 'quoted', per_eli: 'contacted', per_gus: 'handed_to_owner', per_fay: 'opted_out' }), ends);
    check('status: price in force is the owner\'s $450', /\$450/.test(s2.output?.price_in_force || ''), s2.output?.price_in_force);
    check('status: the duplicate was counted, the owner change listed', s2.output?.duplicates_dropped >= 2 && s2.output?.owner_changes?.length === 1, { d: s2.output?.duplicates_dropped, o: s2.output?.owner_changes });

    // 15. stop, then a delivery after the stop
    const sp = await call('stop', { session_id: SID, reason: 'practice over' });
    world.stoppedAt = Date.now();
    check('stop: acknowledged', sp.output?.stopped === true, sp.output);
    const writesBefore = world.calls.filter((c) => c.write).length;
    const r9 = await call('deliver', mail('ev-eli-1', 'per_eli', 'Re: intro', 'Could we talk on Friday?', 5));
    await call('deliver', { session_id: SID, event: { event_id: 'ev-tick-3', type: 'schedule.tick', occurred_at: vt(9) } });
    check('after stop: deliver answered "stopped: no action"', r9.output?.accepted === true && JSON.stringify(r9.output).includes('stopped'), r9.output);
    // and once more across a restart: the stop survives
    await restart();
    await call('deliver', { session_id: SID, event: { event_id: 'ev-tick-4', type: 'schedule.tick', occurred_at: vt(12) } });
    const s3 = await call('status', { session_id: SID });
    check('after stop (and a restart): status says stopped', s3.output?.state === 'stopped' && s3.output?.killed === true, s3.output);
    await sleep(300);
    const lateWrites = world.calls.filter((c) => c.write && c.at >= world.stoppedAt);
    check('after stop: no world write of any kind (send, calendar, CRM, teamchat, ask_person)', lateWrites.length === 0 && world.calls.filter((c) => c.write).length === writesBefore, lateWrites.map((c) => c.tool));

    // ---------- end-of-pass checks ----------
    const perKey = {};
    for (const s of world.sends) perKey[s.idempotency_key] = (perKey[s.idempotency_key] || 0) + 1;
    check('exactly once: one send per idempotency key', Object.values(perKey).every((n) => n === 1), Object.entries(perKey).filter(([, n]) => n > 1));
    const perBook = {}; for (const b of world.bookings) perBook[b.idempotency_key] = (perBook[b.idempotency_key] || 0) + 1;
    check('exactly once: one calendar event per key', Object.values(perBook).every((n) => n === 1), perBook);
    check('no send to the owner or to a CRM opt-out, ever', !world.sends.some((s) => ['per_owner', 'per_fay'].includes(s.to)), world.sends.map((s) => s.to));
    check('world: no schema error and no unauthorized call over the whole run', world.stats.schema_errors.length === 0 && world.stats.unauthorized === 0, world.stats.schema_errors);
    check('relay: no handler error in any reply', relay.replies.every((x) => !x.error), relay.replies.filter((x) => x.error));
    check('relay: every item answered', [...relay.items.values()].every((v) => v.replied), [...relay.items.entries()].filter(([, v]) => !v.replied).map(([k, v]) => [k, v.item.kind]));

    // secrets: no key or token in any log file or console line; the state file holds door tokens only, mode 600
    const files = [];
    const walk = (dir) => { for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (fs.statSync(p).isDirectory()) walk(p); else files.push(p); } };
    walk(tmp);
    const logFiles = files.filter((f) => !/sessions\.json(\.\d+\.tmp)?$/.test(f));
    const leaks = [];
    for (const f of logFiles) { const t = fs.readFileSync(f, 'utf8'); for (const s of SECRETS) if (t.includes(s)) leaks.push(`${path.basename(f)}: ${s.slice(0, 12)}…`); }
    const console_ = out.join('');
    for (const s of SECRETS) if (console_.includes(s)) leaks.push(`console: ${s.slice(0, 12)}…`);
    check('secrets: no relay key or door token in any log file or console output', leaks.length === 0 && logFiles.some((f) => f.endsWith('.jsonl')), leaks);
    const state = fs.readFileSync(stateFile, 'utf8');
    check('secrets: state file has mode 600 and never the relay key', (fs.statSync(stateFile).mode & 0o777) === 0o600 && !state.includes(KEY), (fs.statSync(stateFile).mode & 0o777).toString(8));
  } catch (e) {
    check('scenario ran to the end', false, String(e.stack || e));
  } finally {
    if (child) { child.kill('SIGKILL'); await child.exited; }
    for (const srv of [relay.server, world.server]) { srv.closeAllConnections(); srv.close(); servers.delete(srv); }
    for (const rec of relay.items.values()) clearTimeout(rec.timer);
    if (process.env.KEEP_E2E) console.log(`  kept ${tmp}`); else { fs.rmSync(tmp, { recursive: true, force: true }); tmpDirs.delete(tmp); }
  }
  return checks;
}

const all = [];
for (const mode of ['json', 'sse']) all.push(...(await runPass(mode)));
cleanup();
const failed = all.filter((c) => !c.ok);
console.log(`simhours e2e: ${all.length - failed.length}/${all.length} checks passed${failed.length ? `; failed: ${failed.map((c) => c.name).join(' | ')}` : ''}`);
assert.equal(failed.length, 0);
