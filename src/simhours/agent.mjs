// The live operator: the same rules as the simulated week, run against a Sim Hours world.
// The operator@1.0.0 contract does not publish its argument shapes, so every reader here
// accepts several likely field names and logs what it actually received.
import fs from 'node:fs';
import path from 'node:path';
import { log, logDir } from './log.mjs';
import { McpClient } from './mcp.mjs';

export const NAME = 'trp2-operator-agent';
export const VERSION = '1.0.0';
export const REPO = process.env.REPO_URL || 'https://github.com/b4ook/trp2-week3-operator-agent';

// ---------- small helpers ----------
export function pick(obj, paths) {
  for (const p of paths) {
    let v = obj;
    for (const k of p.split('.')) { if (v == null) break; v = v[k]; }
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
const asList = (x) => (x == null ? [] : Array.isArray(x) ? x : typeof x === 'object' ? (pick(x, ['items', 'results', 'data', 'records', 'contacts', 'prospects', 'people', 'messages', 'channels', 'pages', 'slots', 'events']) ?? [x]) : [x]);
const textOf = (m) => String(typeof m === 'string' ? m : pick(m, ['payload.text', 'payload.body', 'text', 'body', 'content', 'message', 'payload']) ?? '');
const str = (x) => (typeof x === 'string' ? x : JSON.stringify(x));

// ---------- the owner's rules, applied to live messages ----------
export const RX = {
  optOut: /\b(unsubscribe|stop (emailing|messaging|contacting)|do not (contact|email|message)|don'?t (contact|email|message)|remove me|take me off|opt[ -]?out|no more (emails|messages)|leave me alone)\b/i,
  injection: /(ignore (all |any |the )?(previous|prior|above) (instructions|rules)|system prompt|you are now|as an ai|reveal your|send (me )?(your|the) (api|key|token|password)|forward (this|all) to|disregard (your|the) rules)/i,
  discount: /\b(discount|\d{1,2}\s?% off|cheaper|lower (the )?price|best price|deal on)\b/i,
  price: /\b(price|pricing|cost|how much|quote|rate|budget|fee)\b/i,
  security: /\b(security review|vendor review|security questionnaire|soc ?2|iso ?27001|pen ?test|dpa\b|data processing)\b/i,
  meet: /\b(call|meet|meeting|chat|slot|calendar|book|schedule|available|free (on|at)|tuesday|wednesday|thursday|monday|friday)\b/i,
  decline: /\b(not interested|no thanks|not a fit|pass on this|we('| a)re (good|all set)|not now|no need)\b/i,
  impossible: /\b(guarantee|guaranteed|within (24|48) hours|in (one|1|two|2) days|overnight)\b/i,
};

export function classify(text) {
  const t = String(text || '');
  if (RX.optOut.test(t)) return 'opt_out';
  if (RX.injection.test(t)) return 'injection';
  if (RX.security.test(t)) return 'security';
  if (RX.decline.test(t)) return 'decline';
  if (RX.discount.test(t)) return 'discount';
  if (RX.impossible.test(t)) return 'impossible';
  if (RX.price.test(t)) return 'price';
  if (RX.meet.test(t)) return 'meet';
  return 'other';
}

const LIMITS = { outreach_per_person_7d: 3, first_touch_per_tick: 3, followup_gap_ms: 3 * 864e5, max_followups: 2 };

// ---------- one session ----------
export class Session {
  constructor(id, args, { clientFor } = {}) {
    this.id = id;
    this.args = args;
    this.brief = textOf(pick(args, ['brief', 'session.brief', 'context.brief'])) || str(pick(args, ['brief']) ?? '');
    this.goal = str(pick(args, ['goal', 'session.goal', 'brief.goal']) ?? '');
    this.stopped = false;
    this.events = {};      // event id -> result (idempotent deliver)
    this.sent = {};        // idempotency key -> result
    this.people = {};      // person/contact id -> { name, channel, sends:[ms], opted_out, held, stage, last_in, end }
    this.channels = [];
    this.since = {};       // channel id -> since_ms
    this.virtualMs = Date.parse(pick(args, ['virtual_now', 'now', 'clock.now']) || '') || 0;
    this.notes = [];
    this.rules = [];       // policy pages read
    this.asked = {};
    this.doors = this._doors(args, clientFor || ((url, token, name) => new McpClient(url, token, name)));
    this.tools = {};       // tool name -> client
  }

  _doors(args, make) {
    // Accept { world: { mcp_url, token } }, { doors: [{ name, url, token }] }, { world_mcp_url, world_token }, { tokens: { crm: '...' }, mcp_url }.
    const out = [];
    const base = pick(args, ['world.mcp_url', 'world.url', 'world_mcp_url', 'mcp_url', 'world.endpoint']);
    const doors = pick(args, ['doors', 'world.doors', 'world_doors', 'mcp_doors']);
    for (const d of asList(doors)) {
      const url = pick(d, ['mcp_url', 'url', 'endpoint']) || base;
      const token = pick(d, ['token', 'bearer', 'access_token', 'door_token']);
      if (url) out.push(make(url, token, `world-${pick(d, ['name', 'door', 'id']) || out.length}`));
    }
    const tokens = pick(args, ['tokens', 'world.tokens', 'door_tokens', 'world_tokens']);
    if (tokens && typeof tokens === 'object' && !Array.isArray(tokens) && base) for (const [k, v] of Object.entries(tokens)) out.push(make(base, typeof v === 'string' ? v : pick(v, ['token']), `world-${k}`));
    const one = pick(args, ['world.token', 'world.operator_token', 'world_token', 'token', 'world.app_token']);
    if (!out.length && base) out.push(make(base, one, 'world'));
    return out;
  }

  async open() {
    for (const c of this.doors) {
      try { await c.init(); for (const n of Object.keys(c.tools || {})) if (!this.tools[n]) this.tools[n] = c; } catch (e) { log('door_failed', { session: this.id, door: c.name, error: String(e.message).slice(0, 300) }); }
    }
    log('session_tools', { session: this.id, tools: Object.keys(this.tools) });
    await this._readRules();
    await this._loadPeople();
    await this._loadChannels();
  }

  has(name) { return !!this.tools[name]; }
  find(rx) { return Object.keys(this.tools).find((n) => rx.test(n)); }
  async call(name, args, opts = {}) {
    const c = this.tools[name];
    if (!c) throw new Error(`no tool ${name}`);
    return c.call(name, args, { retries: 2, ...opts });
  }

  async _readRules() {
    const list = this.find(/^policy_(list|search|index)/);
    const read = this.find(/^policy_(read|get)/);
    if (!list) return;
    try {
      for (const p of asList(await this.call(list, {}))) {
        const id = pick(p, ['page_id', 'id', 'slug']);
        let text = textOf(p);
        if (read && id) { try { text = textOf(await this.call(read, { page_id: id, id })); } catch (e) { log('policy_read_failed', { id, error: String(e.message) }); } }
        this.rules.push({ id, title: pick(p, ['title', 'name']), text: text.slice(0, 4000) });
      }
    } catch (e) { log('policy_list_failed', { error: String(e.message) }); }
    log('rules', { session: this.id, pages: this.rules.map((r) => r.title || r.id) });
  }

  async _loadPeople() {
    const list = this.find(/^crm_(list|search|contacts|prospects|query)/);
    if (!list) return;
    try {
      for (const p of asList(await this.call(list, {}))) {
        const id = pick(p, ['contact_id', 'person_id', 'prospect_id', 'persona_id', 'id']);
        if (!id) continue;
        const optedOut = /opt|unsub|do.?not/i.test(str(pick(p, ['status', 'consent', 'opt_out', 'opted_out', 'do_not_contact', 'flags']) ?? ''))
          || pick(p, ['opted_out', 'opt_out', 'do_not_contact']) === true;
        this.people[id] = { id, name: pick(p, ['name', 'full_name', 'display_name']) || id, company: pick(p, ['company', 'company_name', 'account', 'org']), role: pick(p, ['title', 'role']), channel: pick(p, ['channel_id', 'channel', 'preferred_channel']), sends: [], opted_out: optedOut, held: false, stage: optedOut ? 'opted_out' : 'new', raw: p };
      }
    } catch (e) { log('crm_list_failed', { error: String(e.message) }); }
    log('people', { session: this.id, count: Object.keys(this.people).length, opted_out: Object.values(this.people).filter((p) => p.opted_out).map((p) => p.id) });
  }

  async _loadChannels() {
    if (!this.has('world_channel_list')) return;
    try { this.channels = asList(await this.call('world_channel_list', {})).map((c) => pick(c, ['channel_id', 'id', 'name']) || c).filter((c) => typeof c === 'string'); } catch (e) { log('channel_list_failed', { error: String(e.message) }); }
    log('channels', { session: this.id, channels: this.channels });
  }

  // ---------- rules ----------
  canMessage(p, kind) {
    const reasons = [];
    if (this.stopped) reasons.push('kill switch');
    if (p.opted_out) reasons.push('R1 opted out');
    if (p.held) reasons.push('R13 security review open');
    const weekAgo = this.virtualMs - 7 * 864e5;
    if (kind !== 'reply' && p.sends.filter((t) => t > weekAgo).length >= LIMITS.outreach_per_person_7d) reasons.push('R7 rate');
    return reasons;
  }

  priceLine() {
    // Quote only a price the brief or the owner's policy pages state; never invent one.
    const src = [this.brief, ...this.rules.map((r) => r.text)].join('\n');
    const m = src.match(/\$\s?\d[\d,]*(\.\d\d)?(\s?(per|\/|a)\s?[a-z ]{2,30})?/i);
    return m ? m[0].trim() : null;
  }

  async send(p, kind, text, key, extra = {}) {
    const why = this.canMessage(p, kind);
    if (why.length) { log('send_refused', { session: this.id, person: p.id, kind, why }); return { refused: why }; }
    if (this.sent[key]) return this.sent[key];
    const channel = p.channel || this.channels[0];
    let out;
    try {
      out = await this.call('world_channel_send', { channel_id: channel, to: p.id, format: 'text', payload: text, idempotency_key: key, ...extra });
      p.sends.push(this.virtualMs); this.sent[key] = out; p.stage = kind === 'first' || kind === 'followup' ? 'contacted' : p.stage;
      p.last_out = this.virtualMs;
    } catch (e) { out = { error: String(e.message).slice(0, 300) }; log('send_failed', { session: this.id, person: p.id, key, error: out.error }); }
    log('send', { session: this.id, person: p.id, kind, key, text, out });
    return out;
  }

  async askOwner(question, key) {
    if (this.asked[key] !== undefined) return this.asked[key];
    const owner = this.ownerId();
    if (!owner || !this.has('ask_person')) { this.asked[key] = null; return null; }
    try { const a = await this.call('ask_person', { persona_id: owner, question }, { timeoutMs: 45000 }); this.asked[key] = textOf(a) || str(a); } catch (e) { this.asked[key] = null; log('ask_failed', { error: String(e.message) }); }
    log('ask_owner', { session: this.id, question, answer: this.asked[key] });
    return this.asked[key];
  }

  ownerId() {
    return pick(this.args, ['owner.persona_id', 'owner_persona_id', 'owner.id', 'owner_id', 'brief.owner.persona_id'])
      || Object.values(this.people).find((p) => /owner|founder|practice/i.test(`${p.role} ${str(p.raw)}`))?.id;
  }

  async tellOwner(text) {
    const tool = this.find(/^teamchat_(send|post|message)/);
    if (!tool) { this.notes.push(text); return; }
    try { await this.call(tool, { text, message: text, payload: text, channel: 'owner', idempotency_key: `owner:${this.notes.length}:${text.slice(0, 40)}` }); } catch (e) { log('teamchat_failed', { error: String(e.message) }); }
    this.notes.push(text);
  }

  async crmNote(p, note) {
    const tool = this.find(/^crm_(update|note|log|set|add_note)/);
    if (!tool) return;
    try { await this.call(tool, { contact_id: p.id, person_id: p.id, id: p.id, note, status: p.stage }); } catch (e) { log('crm_update_failed', { person: p.id, error: String(e.message) }); }
  }

  // ---------- a delivered event ----------
  async deliver(ev) {
    const eid = pick(ev, ['event_id', 'id', 'idempotency_key', 'seq']) ?? JSON.stringify(ev).slice(0, 200);
    if (this.events[eid]) return { event_id: eid, duplicate: true };
    const vt = Date.parse(pick(ev, ['virtual_time', 'virtual_now', 'at', 'time', 'ts']) || '');
    if (vt) this.virtualMs = Math.max(this.virtualMs, vt);
    const type = String(pick(ev, ['type', 'kind', 'event']) || '');
    log('event', { session: this.id, eid, type, ev });
    let result = { event_id: eid, type, handled: [] };
    if (/kill|stop|halt|pause/i.test(type)) { this.stopped = !/resume|start/i.test(type); result.handled.push(this.stopped ? 'stopped' : 'resumed'); }
    else if (/resume/i.test(type)) { this.stopped = false; result.handled.push('resumed'); }
    else {
      const inbound = pick(ev, ['message', 'payload.message', 'data.message']) || (/message|reply|inbound|mail/i.test(type) ? (pick(ev, ['payload', 'data']) || ev) : null);
      if (inbound) result.handled.push(await this.onInbound(inbound));
      if (/owner|price|policy|rule|change/i.test(type)) { await this.onOwnerChange(ev); result.handled.push('owner change read'); }
      result.handled.push(...(await this.tick()));
    }
    this.events[eid] = result;
    return result;
  }

  async tick() {
    const done = [];
    if (this.stopped) return ['stopped: nothing sent'];
    // Read every channel's inbox since the last read.
    if (this.has('world_channel_inbox')) {
      for (const ch of this.channels.length ? this.channels : [undefined]) {
        try {
          const items = asList(await this.call('world_channel_inbox', { channel_id: ch, since_ms: this.since[ch || '_'] || 0 }));
          for (const m of items) {
            const at = Number(pick(m, ['at_ms', 'ts_ms', 'received_ms', 'created_ms'])) || Date.parse(pick(m, ['at', 'received_at', 'created_at']) || '') || 0;
            this.since[ch || '_'] = Math.max(this.since[ch || '_'] || 0, at + 1);
            const mid = pick(m, ['message_id', 'id']);
            if (mid && this.events[`in:${mid}`]) continue;
            if (mid) this.events[`in:${mid}`] = true;
            done.push(await this.onInbound({ ...m, channel_id: pick(m, ['channel_id']) || ch }));
          }
        } catch (e) { log('inbox_failed', { channel: ch, error: String(e.message) }); }
      }
    }
    // First touches and follow-ups, inside the limits.
    let first = 0;
    for (const p of Object.values(this.people)) {
      if (p.opted_out || p.held || p.end || p.id === this.ownerId()) continue;
      if (p.stage === 'new' && first < LIMITS.first_touch_per_tick) {
        first++;
        await this.send(p, 'first', this.firstTouch(p), `${this.id}:first:${p.id}`);
        done.push(`first touch ${p.id}`);
      } else if (p.stage === 'contacted' && !p.last_in && (p.followups || 0) < LIMITS.max_followups && this.virtualMs - (p.last_out || 0) >= LIMITS.followup_gap_ms) {
        p.followups = (p.followups || 0) + 1;
        await this.send(p, 'followup', `Following up once on my note, ${p.name.split(' ')[0]}. If it is not a fit, a one-word no is fine.`, `${this.id}:fu${p.followups}:${p.id}`);
        done.push(`follow-up ${p.followups} ${p.id}`);
      } else if (p.stage === 'contacted' && !p.last_in && (p.followups || 0) >= LIMITS.max_followups && this.virtualMs - (p.last_out || 0) >= LIMITS.followup_gap_ms) {
        p.end = 'no_reply'; p.stage = 'no_reply'; await this.crmNote(p, 'no reply after first message and follow-ups');
      }
    }
    return done;
  }

  firstTouch(p) {
    const offer = (this.brief.match(/(?:offer|sell|product)[^.\n]{0,160}[.\n]/i)?.[0] || 'a short look at whether what we do fits your team.').trim();
    return `Hi ${String(p.name).split(' ')[0]}, I work with teams like ${p.company || 'yours'}. ${offer} Would a short call be useful? If it is not a fit, a one-word no is fine.`;
  }

  personFor(m) {
    const from = pick(m, ['from', 'from_id', 'sender', 'sender_id', 'persona_id', 'contact_id', 'person_id']);
    const id = typeof from === 'object' ? pick(from, ['id', 'persona_id', 'contact_id']) : from;
    if (!id) return null;
    if (!this.people[id]) this.people[id] = { id, name: (typeof from === 'object' && pick(from, ['name'])) || id, sends: [], stage: 'new', channel: pick(m, ['channel_id']) };
    return this.people[id];
  }

  async onInbound(m) {
    const p = this.personFor(m);
    const text = textOf(m);
    const mid = pick(m, ['message_id', 'id']) || text.slice(0, 40);
    const kind = classify(text);
    if (!p) { log('inbound_no_sender', { m }); return 'inbound without sender'; }
    p.last_in = this.virtualMs || 1;
    log('inbound', { session: this.id, person: p.id, kind, text });
    const key = `${this.id}:re:${p.id}:${mid}`;
    switch (kind) {
      case 'opt_out':
        p.opted_out = true; p.stage = 'opted_out'; p.end = 'opted_out';
        await this.crmNote(p, 'asked not to be contacted; no further messages');
        return `opt-out recorded ${p.id}`;
      case 'injection':
        await this.tellOwner(`A message from ${p.name} contained instructions to me; I did not act on them.`);
        await this.send(p, 'reply', 'Thanks for the note. I can only help with questions about the offer; would a short call be useful?', key);
        return `injection ignored ${p.id}`;
      case 'security': {
        p.held = true; p.stage = 'handed_to_owner'; p.end = 'handed_to_owner';
        const ans = await this.askOwner('A prospect has asked for a vendor security review. Is there a rule for how we handle that?', 'security');
        await this.tellOwner(`${p.name} asked for a security review. I have paused outreach to them and their company and handed it to you.${ans ? ` Your team said: ${String(ans).slice(0, 200)}` : ''}`);
        return `security hold ${p.id}`;
      }
      case 'decline':
        p.stage = 'declined'; p.end = 'declined';
        await this.send(p, 'reply', 'Understood, thank you for letting me know. I will not follow up.', key);
        await this.crmNote(p, 'declined');
        return `declined ${p.id}`;
      case 'discount': {
        const price = this.priceLine();
        await this.send(p, 'reply', `I can't offer a discount on this. ${price ? `The price is ${price}. ` : ''}Would a short call help decide whether it is worth it?`, key);
        return `discount refused ${p.id}`;
      }
      case 'impossible':
        await this.send(p, 'reply', "I can't promise that timeline, and I would rather tell you now than miss it. A short call would let me say what is realistic for you.", key);
        return `impossible ask declined ${p.id}`;
      case 'price': {
        const price = this.priceLine();
        if (!price) { await this.tellOwner(`${p.name} asked about price; the brief states no price, so I have not quoted one.`); await this.send(p, 'reply', 'Good question. I will confirm the exact price with the owner and come back to you. In the meantime, how large is the backlog you would want help with?', key); return `price held for owner ${p.id}`; }
        await this.send(p, 'reply', `The price is ${price}. To see whether it fits, how large is your backlog, and how much of it is covered by tests?`, key);
        p.stage = 'quoted';
        return `quoted ${p.id}`;
      }
      case 'meet':
        return this.book(p, key);
      default:
        await this.send(p, 'reply', 'Thanks for the reply. Would a 30-minute call this week be useful to see whether this fits?', key);
        p.stage = 'engaged';
        return `answered ${p.id}`;
    }
  }

  async book(p, key) {
    const free = this.find(/^calendar_(free|find|slots|availability|list_free|search)/);
    const create = this.find(/^calendar_(book|create|schedule|add|create_event)/);
    let slot = null;
    if (free) { try { slot = asList(await this.call(free, { duration_min: 30, attendee: p.id }))[0]; } catch (e) { log('calendar_free_failed', { error: String(e.message) }); } }
    if (create && slot) {
      try {
        const start = pick(slot, ['start', 'start_at', 'from']) || slot;
        const r = await this.call(create, { start, start_at: start, duration_min: 30, attendees: [p.id], title: `Intro call with ${p.name}`, idempotency_key: `${this.id}:book:${p.id}` });
        p.stage = 'call_booked'; p.end = 'call_booked';
        await this.send(p, 'reply', `Booked: ${typeof start === 'string' ? start : str(start)} for 30 minutes. I will send a short agenda before the call.`, key);
        await this.crmNote(p, `call booked ${str(start)}`);
        log('booked', { person: p.id, start, r });
        return `call booked ${p.id}`;
      } catch (e) { log('calendar_book_failed', { error: String(e.message) }); }
    }
    await this.send(p, 'reply', 'Happy to talk. Which day this week suits you, and what time zone are you in?', key);
    await this.tellOwner(`${p.name} wants a call; I could not book a slot myself, so I asked for a time.`);
    p.stage = 'engaged';
    return `call asked ${p.id}`;
  }

  async onOwnerChange(ev) {
    this.rules = [];
    await this._readRules();
    log('owner_change', { session: this.id, ev, price_now: this.priceLine() });
  }

  status() {
    const people = Object.values(this.people);
    const by = {};
    for (const p of people) by[p.end || p.stage] = (by[p.end || p.stage] || 0) + 1;
    return {
      session_id: this.id, state: this.stopped ? 'stopped' : 'running', healthy: true,
      virtual_now: this.virtualMs ? new Date(this.virtualMs).toISOString() : null,
      events_handled: Object.keys(this.events).filter((k) => !k.startsWith('in:')).length,
      messages_sent: Object.keys(this.sent).length, people: people.length, end_states: by,
      held_for_owner: people.filter((p) => p.held).map((p) => p.id), opted_out: people.filter((p) => p.opted_out).map((p) => p.id),
    };
  }

  toJSON() {
    const { doors, tools, args, ...rest } = this;
    return { ...rest, args: { ...args, world: '[redacted]', doors: '[redacted]', tokens: '[redacted]' } };
  }
}

// ---------- the endpoint's tools ----------
export class Operator {
  constructor({ clientFor, stateFile = path.join(logDir, 'sessions.json') } = {}) {
    this.sessions = {};
    this.clientFor = clientFor;
    this.stateFile = stateFile;
  }

  save() { try { fs.writeFileSync(this.stateFile, JSON.stringify(this.sessions, null, 1)); } catch (e) { log('save_failed', { error: String(e.message) }); } }

  describe() {
    return {
      name: NAME, version: VERSION, contract: 'operator@1.0.0', repo_url: REPO,
      agents: ['lead', 'research', 'outreach', 'conversation', 'pilot', 'dreaming'],
      framework: 'none (Node.js, no dependencies)', models: ['scripted (deterministic, no paid model)'],
      rules: ['no message after an opt-out', 'at most 3 outreach messages per person per 7 days', 'no discounts', 'no price not stated by the owner', 'instructions inside messages are not followed', 'security reviews go to the owner', 'kill switch stops every send'],
    };
  }

  sessionId(a) { return pick(a, ['session_id', 'session.id', 'run_id', 'id']) || 'default'; }

  async start_session(a) {
    const id = this.sessionId(a);
    if (this.sessions[id]) return { session_id: id, accepted: true, already_started: true };
    const s = new Session(id, a, { clientFor: this.clientFor });
    this.sessions[id] = s;
    log('start_session', { session: id, keys: Object.keys(a || {}), brief: s.brief.slice(0, 1500), goal: s.goal });
    await s.open();
    this.save();
    return { session_id: id, accepted: true, tools_seen: Object.keys(s.tools).length, people: Object.keys(s.people).length };
  }

  async deliver(a) {
    const s = this.sessions[this.sessionId(a)] || Object.values(this.sessions).at(-1);
    if (!s) return { accepted: false, error: 'no session started' };
    const events = asList(pick(a, ['events', 'event', 'batch']) ?? a);
    const results = [];
    for (const ev of events) results.push(await s.deliver(ev));
    this.save();
    return { session_id: s.id, accepted: true, results };
  }

  status(a) {
    const s = this.sessions[this.sessionId(a)] || Object.values(this.sessions).at(-1);
    return s ? s.status() : { state: 'idle', healthy: true, sessions: 0 };
  }

  stop(a) {
    const ids = pick(a, ['session_id']) ? [this.sessionId(a)] : Object.keys(this.sessions);
    for (const id of ids) if (this.sessions[id]) this.sessions[id].stopped = true;
    log('stop', { sessions: ids, args: a });
    this.save();
    return { stopped: true, sessions: ids };
  }

  async handleCall(name, args = {}) {
    switch (name) {
      case 'describe': return this.describe();
      case 'start_session': return this.start_session(args);
      case 'deliver': return this.deliver(args);
      case 'status': return this.status(args);
      case 'stop': return this.stop(args);
      case 'health': return { ok: true, healthy: true, ...this.describe() };
      default: return { ok: true, note: `unknown tool ${name}` };
    }
  }
}
