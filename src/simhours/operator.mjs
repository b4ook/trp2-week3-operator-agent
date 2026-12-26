// Sim Hours operator@1.0.0 endpoint over the relay. Runs on your own computer; it connects out.
// Run: node src/simhours/operator.mjs   (needs SIMHOURS_RELAY_KEY in .env or the environment)
// Relay loop follows our Week 1 harness (b4ook/trp2-week1-routed-harness, friday-larkspur, friday/src/harness.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../util.mjs';
import { McpClient } from './mcp.mjs';
import { Operator, pick, NAME, VERSION, contractToolDefs } from './agent.mjs';
import { log, logFile, redact, shapeOf, addSecret } from './log.mjs';

for (const line of (() => { try { return fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n'); } catch { return []; } })()) {
  const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (m && process.env[m[1]] === undefined && !/REPLACE_ME/.test(m[2])) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
}
const RELAY_URL = process.env.SIMHOURS_RELAY_URL || 'https://swan.10academy.org/api/mcp/relay';
const RELAY_KEY = process.env.SIMHOURS_RELAY_KEY;
const POLLERS = Number(process.env.POLLERS || 4);
if (!RELAY_KEY) { console.error('Set SIMHOURS_RELAY_KEY in .env (copy .env.example) or the environment.'); process.exit(1); }
addSecret(RELAY_KEY);

const relay = new McpClient(RELAY_URL, RELAY_KEY, 'relay');
const op = new Operator();

export function callParts(item) {
  const p = item.payload ?? item.call ?? item.request ?? item;
  let name = pick(p, ['tool', 'name', 'method', 'params.name']) ?? pick(item, ['tool', 'name']);
  let args = pick(p, ['arguments', 'input', 'args', 'params.arguments']) ?? pick(item, ['arguments', 'input']) ?? {};
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* keep */ } }
  if (name === 'tools/call') { name = pick(p, ['params.name']); args = pick(p, ['params.arguments']) || {}; }
  return { name, args };
}

const seenKinds = new Set();
// The relay re-offers an item that has no reply after 30 s, with the same message_id. A copy offered while
// the first is still being handled is dropped (the first one replies); a copy of an item already answered
// gets the same reply again (the first reply may have been lost).
const inFlight = new Set();
const answered = new Map();
const ANSWERED_MAX = 2000;
const sendReply = (reply) => relay.call('endpoint_reply', reply, { retries: 4 }).catch((e) => log('reply_failed', { mid: reply.message_id, error: String(e.message) }));

async function handle(item) {
  const mid = item.message_id ?? item.id;
  const kind = item.kind ?? item.type;
  if (mid != null && inFlight.has(mid)) { log('reoffer_in_flight', { mid, kind }); return; }
  if (mid != null && answered.has(mid)) { log('reoffer_answered', { mid, kind }); await sendReply(answered.get(mid)); return; }
  if (mid != null) inFlight.add(mid);
  try { await handleOnce(item, mid, kind); } finally { if (mid != null) inFlight.delete(mid); }
}

async function handleOnce(item, mid, kind) {
  if (!seenKinds.has(kind)) { seenKinds.add(kind); log('relay_first_item', { kind, shape: shapeOf(item), item }); }
  let output; let error;
  try {
    const parts = kind === 'call' || !kind ? callParts(item) : null;
    if (parts && /^tools\/list$|^list_tools$/.test(String(parts.name))) {
      output = { tools: contractToolDefs() };
      log('call', { tool: parts.name, output });
    } else if (kind === 'call' || (!kind && parts.name)) {
      const { name } = parts;
      let { args } = parts;
      // deliver, status and stop carry no session id in their arguments; the relay item names the run.
      if (item.run_id && op.sessions[item.run_id] && !op.sessionIdOf(args || {})) args = { ...args, run_id: item.run_id };
      output = await op.handleCall(name, args || {});
      // log() redacts secrets at any depth; args_shape gives the keys and types the contract really uses.
      log('call', { tool: name, args_shape: shapeOf(args), args, output });
    } else if (kind === 'health' || kind === 'probe') output = { ok: true, healthy: true, ...op.describe() };
    else if (kind === 'webhook') {
      let body = pick(item, ['body', 'payload.body', 'payload']);
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = { type: 'text', data: { text: body } }; } }
      log('webhook', { shape: shapeOf(body) });
      output = await op.handleCall('deliver', { session_id: item.run_id ?? pick(body || {}, ['session_id', 'data.session_id']), events: [body] });
    } else output = { ok: true };
  } catch (e) { error = String(e.message || e); log('handle_error', { mid, kind, error, stack: String(e.stack).slice(0, 800) }); }
  const reply = { message_id: mid };
  if (error) reply.error = { code: 'handler_error', message: error.slice(0, 500) };
  else reply.output = redact(output && typeof output === 'object' && !Array.isArray(output) ? output : { value: output });
  if (mid != null) { answered.set(mid, reply); if (answered.size > ANSWERED_MAX) answered.delete(answered.keys().next().value); }
  await sendReply(reply);
}

function itemsFrom(r) {
  if (!r) return [];
  if (Array.isArray(r)) return r;
  if (r.message_id) return [r];
  const x = pick(r, ['item', 'items', 'message', 'messages', 'next']);
  return !x ? [] : Array.isArray(x) ? x : [x];
}

async function poller(n) {
  for (;;) {
    try {
      const r = await relay.call('endpoint_inbox_next', { wait_s: 25 }, { timeoutMs: 40000 });
      for (const item of itemsFrom(r)) {
        const mid = item.message_id ?? item.id;
        try { await relay.call('endpoint_inbox_ack', { message_id: mid }, { retries: 2 }); } catch (e) { log('ack_failed', { mid, error: String(e.message) }); continue; }
        handle(item).catch((e) => log('handle_crash', { error: String(e.stack || e) }));
      }
    } catch (e) { log('poll_error', { n, error: String(e.message) }); await new Promise((res) => setTimeout(res, 2000)); }
  }
}

(async () => {
  console.log(`${NAME} ${VERSION} (operator@1.0.0 over the relay). Log: ${logFile}`);
  await relay.init();
  log('relay_tools', { tools: Object.values(relay.tools).map((t) => ({ name: t.name, inputSchema: t.inputSchema })) });
  for (let i = 0; i < POLLERS; i++) poller(i);
})().catch((e) => { console.error(e); process.exit(1); });
