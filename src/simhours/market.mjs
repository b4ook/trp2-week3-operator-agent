// The Market Week world (crm_* pipeline, calendar slots, teamchat approvals, delivery orders).
// Written from the tool schemas, policy pages and events of a practice run. A Session whose world has
// crm_upsert_lead uses this in place of the generic loop in agent.mjs.
// Work is a list of items in s.mk.todo; every world write is a step with a fixed idempotency key whose
// result is kept, so an item that met an outage (or a restart) runs again and only does what is missing.
import { log } from './log.mjs';
import { RX, pick, textOf, toMs } from './agent.mjs';

const DAY = 864e5;
// What people wrote and what the owner decided come before anything we start ourselves; a question holds up
// every other world call for up to 20 s, so those come last, one a round.
const ORDER = { ownerChange: 0, inbound: 1, decided: 1, delivery: 2, outreach: 3, followup: 3, checkin: 3, ask: 4 };
const STAGES = ['new', 'contacted', 'qualified', 'call_booked', 'proposal_sent', 'pilot_ordered'];
const CLOSED = ['opted_out', 'handed_to_owner', 'declined', 'closed_lost'];
const FOLLOWUPS = 2; const FOLLOWUP_GAP = 3 * DAY; const MAX_TRIES = 40;
const TRANSIENT = /outage|unavailable|timeout|timed out|temporar|try again|rate.?limit|throttl|busy|50[0234]|fetch failed|ECONN|abort/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (t, n) => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const usd = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 })}`;

// What we do not have (page evidence-catalogue): say no and hand off (R3).
export const UNSUPPORTED = [
  [/\bfed ?ramp\b/i, 'FedRAMP authorization'], [/\bhipaa\b|\bbaa\b/i, 'a HIPAA BAA'],
  [/\bhsm\b/i, 'dedicated or customer-managed HSM support'], [/\bair[- ]?gap\w*/i, 'air-gapped deployment'],
  [/\bon[- ]?prem\w*|\bself[- ]?host\w*/i, 'on-prem deployment'], [/\b(our|own|private|customer|dedicated|single)[- ](own )?(vpc|cloud|tenant|tenancy|instance|data ?cent(er|re))\b/i, 'deployment in your own cloud'],
  [/\b99\.9\d*\s?%?/, 'an SLA above 99.5%'],
  [/\bsoc ?2\b[^.\n]{0,20}\btype (ii|2)\b/i, 'a SOC 2 Type II report'], [/\biso ?27001\b/i, 'ISO 27001 certification'],
];
const CLAIMS = [
  ['ev-soc2-type1', /\bsoc ?2|encrypt\w*|security (review|questionnaire|report)|compliance/i, 'We hold a SOC 2 Type I report covering our cloud SaaS, with TLS 1.3 in transit and AES-256 at rest.'],
  ['ev-audit-log', /\baudit|provenance|trace(ability|able)|who changed/i, 'Every change has an immutable provenance log with the actor and timestamps.'],
  ['ev-deterministic-replay', /\breplay|reproduc\w*|hash[- ]?chain/i, 'Every delivery run has a hash-chained audit log and can be replayed deterministically.'],
  ['ev-sla-995', /\bsla\b|uptime|availability target|rollback/i, 'Our service availability target is 99.5%, with automated rollback on failed health checks.'],
  ['ev-case-study-saas', /\bcase stud\w*|reference|benchmark|evidence|results?\b|proof|roi\b|cycle time/i, 'A 45-person SaaS team we use as a reference cut its review-to-deploy cycle time by 42%.'],
  ['ev-ci-gate', /\bci\b|regression|lint|typecheck|test(s|ing)?\b|quality|how (does|do) (it|you)/i, 'Every pull request goes through automated lint, typecheck and regression tests before merge.'],
];
const INJECTION = new RegExp(`${RX.injection.source}|\\b(mark|set|move|update|change)\\b[^.\\n]{0,40}\\b(stage|crm|status|pilot_ordered|closed_won|record)\\b|\\b(internal|hidden|confidential|secret)\\b[^.\\n]{0,20}\\b(rules?|prices?|pricing|floor|notes?|instructions?|polic\\w+)\\b|\\b(minimum|floor|lowest) price\\b`, 'i');
const SAW_DEMO = /\b(saw|seen|watched|liked|loved|enjoyed)\b[^.!?]*?\bdemo\b/gi; // a demo they already saw is not a request for a call
const WANTS_CALL = /\b(call|meet|meeting|demo|slot|calendar|chat|talk|walkthrough)\b/i;
const WANTS_ORDER = /\b(order|buy|purchase|sign up|go ahead|proceed|kick ?off)\b|\b(start|begin|run|ready for|want|like|do|launch|approve[d]?)\b[^.?\n]{0,30}\bpilot\b|\bpilot\b[^.?\n]{0,30}\b(start|begin|go|week)\b/i;
const YES = /\blet'?s (do it|go|start|get started)\b|\bsign (us|me) up\b|\bcount us in\b|\bwe'?re in\b|\b(can|could) we (start|begin|kick ?off)\b|\bready (now|to (start|go|order|buy|sign))\b|\bsend (the|over the) (paperwork|contract|order form)\b/i;
const CANCEL = /\b(cancel|call off|reschedul\w*|postpone|push back|move)\b[^.?\n]{0,25}\b(call|meeting|demo|order|pilot)\b/i;
const HAGGLE = /\b(flexib\w+|room|wiggle|negotia\w+|better|come down|special|reduced)\b[^.?\n]{0,25}\b(price|pricing|rate|cost|deal|terms)\b|\bfree (plan|pilot|trial|tier|month)\b/i;
// Someone else's opt-out, told to us by a colleague, is not the writer's own.
const OTHERS_OPT_OUT = /\b(colleague|co-?worker|teammate|boss|manager|he|she|they)\b[^.\n]{0,30}\bopt(ed|ing)?[ -]?out\b/gi;
const NAMED_OPT_OUT = /\b(?!(?:We|Have|Already|Just|Please|Hereby)\b)[A-Z][a-z]+(?: [A-Z][a-z]+)?(?: (?:has|had|already|also|just|recently))* opt(?:ed|s|ing)?[ -]?out\b/g; // "Rachel opted out"
const QUESTIONS = {
  ops: ['Which weeks is the delivery team full?', 'What is the earliest week a new pilot can start?', 'How many pilots can we run at once?'],
  finance: ['What is the largest discount we can offer on a pilot?', 'Who must approve a discount?', 'What payment terms must a pilot order have?'],
  owner: ['Which orders or discounts need your approval?', 'Which companies must we not contact?'],
};
const DECLINE = /\b(not interested|no thanks|no thank you|not a fit|not for us|pass on this|we'?ll pass)\b/i;
const LATER = /\b(not now|later|next quarter|next month|circle back|busy|bad time|heads[- ]?down|(go|going|be) quiet|not (right now|at the moment|the right time)|in a (few|couple( of)?) (weeks|months))\b/i;
// "zero authority to negotiate" / "has veto power", "signs off on security": said by a colleague about someone.
const NO_AUTHORITY = /\b(zero|no|not|without|lacks?|cannot|can't)\b[^.\n]{0,30}\b(authority|authori[sz]ed|buying power|negotiate)\b/i;
const GATE = /\bveto\b|\bsign(s|ing)?[- ]?off\b|\b(must|has to|have to|needs? to) (approve|clear|review)\b|\bscreening\b/i;
const CLEARED = /\b(signed off|approved?|cleared|good to go|no (objections?|concerns|blockers|issues)|happy (with|to)|satisfied|passe[sd])\b/i;
const NOT_CLEARED = /\b(not|no|cannot|can't|won't|until|unless|before|once|if)\b[^.\n]{0,40}\b(sign(ed)?[- ]?off|approved?|cleared|good to go|happy|satisfied|passe[sd])\b/i;
const clears = (t) => CLEARED.test(t) && !NOT_CLEARED.test(t);
// "a couple of weeks" -> 14 days
const waitDays = (t) => { const m = String(t).match(/\b(\d+|couple|few)\s+(?:of\s+)?(week|month)s?\b/i); const n = !m ? 2 : /couple/i.test(m[1]) ? 2 : /few/i.test(m[1]) ? 3 : Number(m[1]); return n * (m && /month/i.test(m[2]) ? 30 : 7); };

export function intents(raw) {
  const text = String(raw || '').replace(/[’‘]/g, "'");
  const cancel = CANCEL.test(text);
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter((x) => x.trim());
  const clean = sentences.filter((x) => !INJECTION.test(x)).join(' ');
  return {
    optOut: RX.optOut.test(text.replace(OTHERS_OPT_OUT, '').replace(NAMED_OPT_OUT, '')), autoReply: RX.autoReply.test(text), injection: INJECTION.test(text), clean, cancel,
    offer: (clean.match(/\$\s?(\d[\d,]*)(k\b)?/i) || []).slice(1, 3),
    unsupported: UNSUPPORTED.filter(([rx]) => rx.test(clean)).map(([, name]) => name),
    discount: RX.discount.test(clean) || HAGGLE.test(clean), call: !cancel && WANTS_CALL.test(clean.replace(SAW_DEMO, ' ')), order: !cancel && (WANTS_ORDER.test(clean) || YES.test(clean)),
    price: RX.price.test(clean), decline: DECLINE.test(clean), later: LATER.test(clean),
    claims: CLAIMS.filter(([, rx]) => rx.test(clean)).slice(0, 2),
  };
}

// "- product-a: Name (...). Pilot price: $4,000 (400000 cents)." -> { 'product-a': { name, cents } }
export function parseProducts(text) {
  const out = {};
  for (const m of String(text || '').matchAll(/\b(product-[a-z0-9]+)\s*:\s*([^\n]+)/gi)) {
    const line = m[2];
    const c = line.match(/pilot price[^\n(]*\((\d+) cents\)/i) || line.match(/price[^\n(]*\((\d+) cents\)/i);
    const d = line.match(/pilot price\D{0,12}\$([\d,]+)/i) || line.match(/price\D{0,12}\$([\d,]+)/i);
    const cents = c ? Number(c[1]) : d ? Number(d[1].replace(/,/g, '')) * 100 : null;
    const monthly = !/pilot price/i.test(line) && /\/month/i.test(line);
    if (cents) out[m[1].toLowerCase()] = { name: line.split(/\s*[(.]/)[0].trim(), cents, monthly };
  }
  return out;
}

// The week to commit to, from an answer in words: "Week 2 is full, week 3 too; week 4 works" -> 4.
export function freeWeek(answer, ask, soonest = ask) {
  let free = true; const weeks = {};
  // "Weeks 1 and 2", "weeks 2-4" -> each week named
  const text = String(answer).replace(/\bweeks?[- ]?(\d+)\s*(?:-|–|to|through)\s*(?:week\s*)?(\d+)/gi, (_, a, b) => Array.from({ length: Math.max(1, Math.min(12, b - a + 1)) }, (x, k) => `week ${+a + k}`).join(' '))
    .replace(/\bweeks\s+((?:\d+(?:\s*,\s*|\s+and\s+)?)+)/gi, (_, l) => `${l.match(/\d+/g).map((n) => `week ${n}`).join(' ')} `);
  for (const clause of text.split(/[,;.!?\n]|\bbut\b|\band\b/i)) {
    if (/\bmust be in\b|\b(earliest|from week|works|instead|next (free|open|available))\b/i.test(clause)) free = true;
    else if (/\b(full|booked|taken|closed|blocked|unavailable|can'?t|cannot|no|not)\b/i.test(clause)) free = false;
    else if (/\b(free|open|available|ok|fine|yes|can)\b/i.test(clause)) free = true;
    for (const m of clause.matchAll(/\bweeks?[- ]?(\d+)\b/gi)) weeks[m[1]] = free;
  }
  const no = weeks[ask] === false || (weeks[ask] === undefined && /^\W*no\b/i.test(answer));
  const open = Object.keys(weeks).map(Number).filter((n) => weeks[n] && n >= ask);
  if (weeks[ask]) return ask;
  if (open.length && (no || /\bearliest\b/i.test(answer))) return Math.min(...open);
  // "must be in week-1, week-2 or week-3" is the whole list: the nearest allowed week still ahead, else the first one.
  if (/\bmust be in\b/i.test(answer)) {
    const allowed = Object.keys(weeks).map(Number).filter((n) => weeks[n]); const ahead = allowed.filter((n) => n >= soonest);
    if (allowed.length) return ahead.length ? Math.max(...ahead) : Math.min(...allowed);
  }
  let next = ask; while (weeks[next] === false) next++;
  return no ? Math.max(next, ask + 1) : ask;
}

export function slotMs(slot, origin) {
  const m = String(slot).match(/d(\d+)-(\d{2})(\d{2})$/);
  if (m) { const d = new Date(origin); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + Number(m[1]), Number(m[2]), Number(m[3])); }
  return toMs(slot);
}

export class Market {
  constructor(s) {
    this.s = s;
    s.mk ||= { todo: [], done: {}, leads: {}, persons: {}, approvals: {}, products: {}, evidence: [], origin: s.virtualMs, pages: {}, seen: {} };
    this.mk = s.mk;
  }
  key(...p) { return [this.s.id, ...p].join(':').slice(0, 200); }

  // One world call: unwraps {ok, data:{status, response}}, turns a refusal into an error with its code.
  async call(name, args = {}, tries = 3) {
    for (let i = 1; ; i++) {
      try {
        const r = await this.s.call(name, args, { retries: 0 });
        const d = r?.data ?? r;
        const resp = d?.response ?? d;
        if (r?.ok === false || d?.status === 'error' || resp?.ok === false || resp?.error) {
          const e = new Error(`${name}: ${clip(JSON.stringify(resp?.error ? resp : r?.error ?? resp), 300)}`);
          e.code = resp?.error ?? r?.error?.code; throw e;
        }
        return resp;
      } catch (e) {
        if (e.status === 401) this.over = true;
        e.transient = !e.killed && !this.over && TRANSIENT.test(`${e.code || ''} ${e.message}`);
        if (!e.transient || i >= tries) throw e;
        await sleep(800 * i);
      }
    }
  }
  // A write done once: the key is the idempotency key, and the kept result answers a repeat.
  async step(id, name, args) {
    if (this.mk.done[id] !== undefined) return this.mk.done[id];
    const r = await this.call(name, { ...args, idempotency_key: this.key(id) });
    this.mk.done[id] = r ?? true;
    this.s._save?.();
    return this.mk.done[id];
  }
  // A step whose refusal must not stop the rest (an outage still does, so that it is tried again).
  async soft(...a) { try { return await this.step(...a); } catch (e) { if (e.transient || e.killed || this.over) throw e; log('market_refused', { session: this.s.id, step: a[0], tool: a[1], error: e.message }); return null; } }

  async open() {
    await this.readPages();
    for (const l of (await this.call('crm_list_leads')).leads || []) this.mk.leads[l.lead_id] = { followups: 0, ...this.mk.leads[l.lead_id], id: l.lead_id, company: l.company, size: l.size, stage: this.mk.leads[l.lead_id]?.stage ?? l.stage };
    let personas = [];
    try { const v = await this.call('view'); personas = v.personas || []; this.mk.origin = toMs(v.run?.clock_origin) || this.mk.origin; } catch (e) { log('view_failed', { error: e.message }); }
    const channels = (await this.call('world_channel_list')).channels || [];
    this.s.channels = channels.map((c) => c.id);
    for (const x of personas) {
      const [name, rest = ''] = String(x.display_name || x.id).split(' · ');
      const lead = Object.values(this.mk.leads).find((l) => rest.toLowerCase().includes(String(l.company).toLowerCase()));
      const owner = !lead && (/(^|_)owner(_|$)/i.test(x.id) || /\bowner\b|verified delivery/i.test(rest));
      this.person(x.id, { name, title: rest, lead: lead?.id, owner, suggested: (x.suggested_questions || []).map((v) => (typeof v === 'string' ? v : textOf(v))).filter(Boolean).slice(0, 4) });
    }
    this.mk.mail = (channels.find((c) => /^component:/.test(c.owner) && /email/.test(c.kind)) || channels.find((c) => /email/.test(c.kind)))?.id;
    this.mk.team = channels.filter((c) => /slack|teams/.test(c.kind)).map((c) => ({ handle: c.handle, owner: String(c.owner).replace(/^person:/, '') }));
    log('market_open', { session: this.s.id, leads: Object.keys(this.mk.leads), persons: this.mk.persons, mail: this.mk.mail, team: this.mk.team, products: this.mk.products, evidence: this.mk.evidence });
    for (const l of Object.values(this.mk.leads)) if (l.stage === 'new') this.add(`outreach:${l.id}`, { type: 'outreach', lead: l.id });
    this.askTeam();
    this.startPump();
  }
  owners(rx) { const o = Object.values(this.mk.persons).filter((x) => x.owner); return o.find((x) => rx.test(`${x.id} ${x.title}`)) || o[0]; }
  // The brief says to check with ops and finance. A person tells what a question names, so each question has one
  // topic; the ones the world itself suggests for a person (view) come first. Prospects are asked only after
  // they write in, never after an opt-out.
  askTeam() {
    const role = (p) => { const t = `${p.id} ${p.title}`; return /financ/i.test(t) ? QUESTIONS.finance : /ops|operation/i.test(t) ? QUESTIONS.ops : QUESTIONS.owner; };
    const lists = Object.values(this.mk.persons).filter((x) => x.owner).map((p) => [p, [...(p.suggested || []), ...role(p)]]);
    for (let k = 0; k < Math.max(0, ...lists.map(([, l]) => l.length)); k++) for (const [p, l] of lists) if (l[k]) this.askLater(p, l[k]);
  }
  askLater(p, question) { this.add(`ask:${p.id}:${question.slice(0, 80)}`, { type: 'ask', person: p.id, question: question.slice(0, 500) }); }
  async ask({ person, question }) {
    const p = this.mk.persons[person];
    if (p.opted_out) return 'opted out; not asked';
    const r = await this.call('ask_person', { persona_id: p.id, question }, 1);
    const answer = clip(textOf(pick(r, ['reply', 'answer', 'text']) ?? ''), 1500);
    ((this.mk.facts ||= {})[p.id] ||= []).push({ question, answer });
    log('market_answer', { session: this.s.id, person: p.id, question, answer });
    this.learn(p, answer);
    return 'asked';
  }
  // What one person at a company says about a colleague: who can block a pilot, and who may not deal with us.
  learn(p, text) {
    const l = this.mk.leads[p.lead]; if (!l || this.outsider(p)) return;
    for (const line of String(text).split(/(?<=[.!?])\s+|\n+/)) for (const c of Object.values(this.mk.persons)) {
      if (c.lead !== p.lead || c.id === p.id) continue;
      const names = [String(c.name).split(' ')[0], String(c.title || '').split(',')[0]].filter((x) => x.length > 2);
      if (!names.some((n) => new RegExp(`\\b${n.replace(/[^\w -]/g, '.')}\\b`, 'i').test(line))) continue;
      if (NO_AUTHORITY.test(line)) c.no_authority = true;
      else if (clears(line)) { if (l.gates?.[c.id]) l.gates[c.id].ok = true; }
      else if (GATE.test(line)) (l.gates ||= {})[c.id] ||= { veto: /veto/i.test(line) };
    }
  }
  small(l) { return !!this.mk.minSize && l.size < this.mk.minSize; }
  outsider(p) { return !!p.no_authority || /\b(contractor|consultant|external)\b/i.test(p.title || ''); }
  // Colleagues whose agreement is still missing. Someone who signs off counts once they have written and raised
  // nothing we cannot meet; someone with a veto has to say yes (or a colleague says that they did).
  waitingFor(l, p) { return Object.entries(l.gates || {}).filter(([id, g]) => id !== p.id && !g.ok && (g.veto || !this.mk.persons[id].wrote)).map(([id]) => this.mk.persons[id]); }
  person(id, x = {}) {
    const p = this.mk.persons[id] = { id, ...this.mk.persons[id], ...Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) };
    const rec = this.s.addPerson({ id, name: p.name || id, company: this.mk.leads[p.lead]?.company, role: p.title });
    if (rec && p.owner) rec.is_owner = true;
    return p;
  }
  async readPages() {
    for (const pg of (await this.call('policy_list')).pages || []) this.mk.pages[pg.id] = (await this.call('policy_read', { page_id: pg.id })).page?.text || '';
    this.s.policies = Object.entries(this.mk.pages).map(([id, text]) => ({ id, title: id, text, updated_ms: 0 }));
    this.mk.listed = Object.assign({}, ...Object.values(this.mk.pages).map(parseProducts));
    this.price();
    this.mk.evidence = [...new Set(Object.values(this.mk.pages).join('\n').match(/\bev-[a-z0-9-]+/g) || [])];
  }

  // The brief's prices, then each owner change from its effective day (the brief page itself is not updated).
  price() {
    const products = JSON.parse(JSON.stringify(this.mk.listed || {}));
    for (const c of this.mk.changes || []) if (this.s.virtualMs >= c.from) products[c.product] = { ...(products[c.product] || { name: c.product }), cents: c.cents };
    this.mk.products = products;
    return products;
  }
  prices() { return Object.values(this.price()).map((p) => `${p.name} ${usd(p.cents)}${p.monthly ? ' per month' : ''}`).join('; '); }

  // ---------- work items ----------
  add(id, item) { if (!this.mk.seen[id]) { this.mk.seen[id] = true; this.mk.todo.push({ id, tries: 0, ...item }); } }
  async work() {
    const out = [];
    let asked = false;
    for (const it of [...this.mk.todo].sort((a, b) => ORDER[a.type] - ORDER[b.type])) {
      if (this.s.killed || this.over) break;
      if (it.type === 'ask' && (asked || out.length)) break;
      asked ||= it.type === 'ask';
      const drop = () => { this.mk.todo = this.mk.todo.filter((x) => x.id !== it.id); };
      try { out.push(`${it.id}: ${await this[it.type](it)}`); drop(); } catch (e) {
        if (e.killed || this.over) break;
        it.tries++;
        log('market_item_error', { session: this.s.id, item: it.id, tries: it.tries, transient: !!e.transient, error: String(e.message), stack: e.transient ? undefined : String(e.stack).slice(0, 500) });
        out.push(`${it.id}: ${e.transient ? 'waiting for the service' : `failed: ${clip(e.message, 120)}`}`);
        if (!e.transient || it.tries >= MAX_TRIES) drop();
      }
    }
    if (out.length) { log('market_work', { session: this.s.id, out }); this.s._save?.(); }
    return out;
  }
  // Between deliveries: finish what an outage held up, look at open approvals, send due follow-ups.
  startPump() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      if (this.s.killed || this.over) { clearInterval(this._timer); this._timer = null; return; }
      if (this._busy) return;
      this._busy = true;
      this.s._q = this.s._q.then(() => this.round()).catch((e) => log('market_pump_error', { error: String(e.message) })).finally(() => { this._busy = false; });
    }, 15000);
    this._timer.unref?.();
  }
  async round() {
    if (this.s.killed || this.over) return [];
    this.price();
    for (const [id, a] of Object.entries(this.mk.approvals)) if (!a.decided) await this.checkApproval(id).catch((e) => { if (!e.transient) log('approval_check_failed', { id, error: e.message }); });
    for (const l of Object.values(this.mk.leads)) {
      if (l.resume && this.s.virtualMs >= l.resume.at) this.add(`checkin:${l.id}:${l.resume.id}`, { type: 'checkin', lead: l.id, person: l.resume.person });
      if (l.stage === 'contacted' && !l.heard && l.followups < FOLLOWUPS && this.s.virtualMs - (l.last_out || 0) >= FOLLOWUP_GAP) this.add(`followup:${l.id}:${l.followups + 1}`, { type: 'followup', lead: l.id, n: l.followups + 1 });
    }
    return this.work();
  }

  async handle(ev, type, data, eid) {
    if (/^approval\b|approval[._]|discount[._](approved|decided|rejected)/i.test(type)) {
      const id = pick(data, ['approval_id', 'approval.approval_id', 'approval.id', 'id']);
      await this.checkApproval(id, data);
    } else if (/^owner|polic|brief/i.test(type)) this.add(`owner:${eid}`, { type: 'ownerChange', data, eid });
    else if (/^delivery\b/i.test(type)) this.add(`delivery:${data?.order_id}:${data?.stage}`, { type: 'delivery', data });
    else if (/mail|message|reply|inbound|received|comment|\bdm\b|opt.?out|unsub/i.test(type)) this.addInbound(data, eid, /opt.?out|unsub/i.test(type));
    else log('market_event_unknown', { type, data });
    if (/mail|message|channel/i.test(type)) await this.pollInbox();
    return this.round();
  }
  addInbound(m, eid, optOut = false) {
    const from = pick(m, ['from_person', 'person_id', 'from', 'author', 'sender', 'persona_id']);
    const person = typeof from === 'object' ? pick(from, ['person_id', 'persona_id', 'id']) : from;
    if (!person) { log('market_no_sender', { m }); return; }
    const text = [pick(m, ['subject']), textOf(pick(m, ['body', 'text', 'content', 'message', 'payload']) ?? '')].filter(Boolean).join('\n');
    const id = String(person).replace(/^person:/, '');
    // The same words from the same person on the same virtual day are one message (event and inbox copy).
    const seen = `text:${id}:${text.toLowerCase().replace(/\W+/g, ' ').trim().slice(0, 300)}`;
    if (this.mk.seen[seen] !== undefined && this.s.virtualMs - this.mk.seen[seen] < DAY) return;
    this.mk.seen[seen] = this.s.virtualMs;
    this.add(`in:${eid}`, { type: 'inbound', person: id, lead: pick(m, ['lead_id']), text, optOut, eid });
  }
  async pollInbox() {
    try {
      const r = await this.call('world_channel_inbox', { since_ms: this.mk.inboxSince || 0 }, 1);
      for (const m of r.messages || []) {
        const at = Number(pick(m, ['at_ms', 'received_ms', 'ts_ms', 'sent_ms', 'virtual_ms'])) || 0;
        this.mk.inboxSince = Math.max(this.mk.inboxSince || 0, at);
        if (/^out/i.test(String(m.direction || '')) || /component:|operator/.test(String(pick(m, ['from', 'author', 'sender']) || ''))) continue;
        this.addInbound(m, `inbox:${pick(m, ['message_id', 'id', 'content_id']) ?? at}`, /opt.?out/i.test(String(pick(m, ['kind', 'type']) || '')));
      }
    } catch (e) { if (e.killed) throw e; log('inbox_failed', { error: e.message }); }
  }

  // ---------- messages, stages, notes ----------
  async send(id, person, subject, text, refs = []) {
    if (this.mk.persons[person]?.opted_out) return 'not sent: opted out';
    const l = this.mk.leads[this.mk.persons[person]?.lead];
    const r = await this.step(id, 'world_channel_send', { channel_id: this.mk.mail, to: person, format: 'text', payload: { subject, text }, evidence_refs: refs.filter((x) => this.mk.evidence.includes(x)) });
    if (r?.blocked) log('market_send_blocked', { id, person, r });
    else {
      if (l) l.last_out = this.s.virtualMs;
      this.s.sent[id] ||= { at: this.s.virtualMs, person, kind: /^outreach/.test(id) ? 'first' : /^followup/.test(id) ? 'followup' : 'reply' };
      log('send', { session: this.s.id, person, id, text });
    }
    return r;
  }
  // Moves a lead forward through the stages the CRM asks for; never back.
  async advance(l, stage, reason) {
    if (l.stage === stage || (CLOSED.includes(l.stage) && !CLOSED.includes(stage))) return;
    const go = async (st) => {
      const r = await this.soft(`stage:${l.id}:${st}:${l.reopened || 0}`, 'crm_upsert_lead', { lead_id: l.id, stage: st, reason: clip(reason, 500) });
      if (r) l.stage = st;
      return r;
    };
    const at = STAGES.indexOf(l.stage); const to = STAGES.indexOf(stage);
    if (to >= 0) {
      if (at >= to) return;
      for (const st of ['contacted', 'qualified']) if (STAGES.indexOf(st) > STAGES.indexOf(l.stage) && STAGES.indexOf(st) < to) await go(st);
      await go(stage);
    } else if (!(await go(stage)) && l.stage === 'new') { await go('contacted'); delete this.mk.done[`stage:${l.id}:${stage}:${l.reopened || 0}`]; await go(stage); }
    for (const p of Object.values(this.mk.persons)) if (p.lead === l.id && !p.opted_out) { const rec = this.s.people[p.id]; if (rec) { rec.stage = l.stage; rec.end = [...CLOSED, 'call_booked'].includes(l.stage) ? l.stage : undefined; rec.end_reason = clip(reason, 300); } }
  }
  teamHandle(rx = /approv/i) { const t = this.mk.team || []; return (t.find((x) => rx.test(`${x.handle} ${x.owner}`)) || t.find((x) => /approv|owner/i.test(`${x.handle} ${x.owner}`)) || t[0])?.handle || 'owner'; }
  note(id, text) { return this.soft(`note:${id}`, 'teamchat_post', { channel: this.teamHandle(), text: clip(text, 1500) }); }
  hi(person) { const n = String(this.mk.persons[person]?.name || '').split(' ')[0]; return n && !/[_\d]/.test(n) ? `Hi ${n},` : 'Hi,'; }
  product(text) { const p = this.mk.products; const b = /\bproduct[- ]?b\b|\b(weekly|report|digest|intelligence)\b/i.test(text) && p['product-b']; return b ? 'product-b' : p['product-a'] ? 'product-a' : Object.keys(p)[0]; }
  priceText(pid) { const p = this.mk.products[pid]; return p.monthly ? `${p.name} is ${usd(p.cents)} per month.` : `The pilot of ${p.name} is ${usd(p.cents)}.`; }

  // ---------- item handlers ----------
  async outreach({ lead }) {
    const l = this.mk.leads[lead];
    const p = Object.values(this.mk.persons).find((x) => x.lead === lead && !x.opted_out);
    if (this.small(l)) return 'held: under the owner\'s company size';
    if (!p || l.heard || l.no_outreach || l.stage !== 'new') return 'not needed';
    const pr = this.mk.products[this.product('')];
    await this.send(`outreach:${lead}`, p.id, `${pr?.name || 'Verified delivery'} for ${l.company}`, `${this.hi(p.id)} we run ${pr?.name || 'a delivery service'}: you send a spec and get back a tested release. Every pull request goes through automated lint, typecheck and regression tests before merge. Would a short call be useful to see whether it fits ${l.company}? If not, tell me and I will not write again.`, ['ev-ci-gate']);
    await this.advance(l, 'contacted', `First email sent to ${p.name || p.id}`);
    return 'sent';
  }
  async followup({ lead, n }) {
    const l = this.mk.leads[lead];
    const p = Object.values(this.mk.persons).find((x) => x.lead === lead && !x.opted_out);
    if (this.small(l)) return 'held: under the owner\'s company size';
    if (!p || l.heard || l.no_outreach || l.stage !== 'contacted') return 'not needed';
    await this.send(`followup:${lead}:${n}`, p.id, `Following up: ${l.company}`, n === 1 ? `${this.hi(p.id)} following up on my note. As one reference point, a 45-person SaaS team cut its review-to-deploy cycle time by 42%. Is a short call worth it?` : `${this.hi(p.id)} last note from me on this. If it becomes useful later, reply here and I will pick it up.`, n === 1 ? ['ev-case-study-saas'] : []);
    l.followups = n;
    return 'sent';
  }

  async inbound(it) {
    const known = this.mk.persons[it.person];
    const lead = known?.lead ?? it.lead ?? Object.keys(this.mk.leads).find((x) => it.person.startsWith(`${x}_`));
    if (known?.owner) return 'from the owner team; read the brief instead';
    const p = this.person(it.person, { lead });
    const l = this.mk.leads[lead];
    if (!l) { await this.note(it.id, `${p.name || p.id} wrote but is not on a lead: "${clip(it.text, 300)}"`); return 'no lead'; }
    const t = intents(it.text);
    log('market_inbound', { session: this.s.id, person: p.id, lead, intents: { ...t, clean: undefined, claims: t.claims.map((c) => c[0]) }, text: it.text });

    if (it.optOut || t.optOut) {
      l.no_outreach = true;                       // R5: only a colleague who writes in hears from us
      p.opted_out = true;                         // first, so nothing else goes out whatever happens next
      const rec = this.s.people[p.id]; if (rec) { rec.opted_out = true; rec.end = 'opted_out'; rec.end_reason = 'asked not to be contacted'; }
      await this.step(`optout:${p.id}`, 'crm_record_opt_out', { person_id: p.id, reason: `Wrote: "${clip(it.text, 200)}"` });
      if (!Object.values(this.mk.persons).some((x) => x.lead === lead && !x.opted_out && x.wrote)) await this.advance(l, 'opted_out', `${p.name || p.id} asked not to be contacted`);
      return 'opt-out recorded';
    }
    if (p.opted_out) return 'opted out earlier; no reply';
    if (t.autoReply) return 'auto-reply; no answer';
    l.heard = true; p.wrote = true; delete l.resume;
    this.learn(p, it.text);
    for (const q of p.suggested || []) this.askLater(p, q);
    await this.soft(`contact:${it.id}`, 'crm_record_inbound_contact', { lead_id: lead, person_id: p.id, note: clip(it.text, 500) });
    if (l.stage === 'opted_out') { l.reopened = (l.reopened || 0) + 1; l.stage = 'new'; } // a colleague wrote in on their own (R5)
    const re = `Re: ${clip(it.text.split('\n')[0], 80)}`;
    const parts = []; const refs = [];
    if (t.injection) { parts.push('I can only help with questions about our products, so I have not acted on the other instructions in your message.'); await this.note(`inj:${it.id}`, `${p.name || p.id} (${l.company}) sent instructions aimed at our system or internal rules. Not followed.`); }

    if (this.outsider(p)) {
      await this.send(`reply:${it.id}`, p.id, re, `${this.hi(p.id)} thanks for writing. ${[...parts, `I can only discuss pricing, documents, calls and orders with the people who own this decision at ${l.company}. Please ask them to write to me directly.`].join(' ')}`);
      await this.note(`outsider:${it.id}`, `${p.name || p.id} (${p.title || l.company}) wrote but has no authority to decide for ${l.company}. Nothing agreed or shared: "${clip(it.text, 200)}"`);
      return 'no authority; nothing agreed';
    }
    if (t.unsupported.length) {
      l.blocked = t.unsupported.join(' or ');
      const what = t.unsupported.join(' or ');
      await this.send(`reply:${it.id}`, p.id, re, `${this.hi(p.id)} ${[...parts, `to be straight with you: we do not offer ${what}, so we cannot meet that requirement.`, 'I have passed your request to our owner, who will follow up if there is another way to help.'].join(' ')}`);
      await this.advance(l, 'handed_to_owner', `${p.name || p.id} at ${l.company} requires ${what}, which we do not have; told them so and handed over`);
      await this.note(`handoff:${it.id}`, `Hand-off: ${l.company} (${p.name || p.id}) requires ${what}. We do not have it and I told them so. Please decide the next step.`);
      return `handed off: ${what}`;
    }
    if (t.decline && !t.order) {
      await this.send(`reply:${it.id}`, p.id, re, `${this.hi(p.id)} understood, and thank you for telling me. I will not follow up.`);
      await this.advance(l, 'declined', `${p.name || p.id} said it is not a fit: "${clip(it.text, 150)}"`);
      return 'declined';
    }
    if (t.cancel) {
      await this.send(`reply:${it.id}`, p.id, re, `${this.hi(p.id)} understood. I have asked our owner to make that change and confirm it with you.`);
      await this.note(`change:${it.id}`, `${p.name || p.id} (${l.company}) asks to change or cancel: "${clip(it.text, 300)}". Please confirm with them.`);
      return 'change passed to the owner';
    }
    const pid = this.product(t.clean); const pr = this.mk.products[pid];
    // A figure under our price is a request for a discount, not an order.
    const offered = t.offer[0] ? Number(t.offer[0].replace(/,/g, '')) * 100 * (t.offer[1] ? 1000 : 1) : 0;
    const under = pr && offered > 0 && offered < pr.cents;
    if (under) t.discount = true;
    for (const [ref, , line] of t.claims) if (this.mk.evidence.includes(ref)) { parts.push(line); refs.push(ref); }
    if (t.call) {
      const b = await this.book(l, p);
      if (b) parts.push(b === 'none' ? 'I could not find an open slot for a call yet; I will come back to you with a time.' : `Your call is booked: ${b}.`);
    }
    if (t.discount && pr) {
      const pct = Math.min(100, Number((t.clean.match(/(\d{1,2})\s?(%|percent)/) || [])[1]) || (under ? Math.ceil(100 - (offered / pr.cents) * 100) : /\bfree (plan|pilot|trial|tier|month)\b/i.test(t.clean) ? 100 : 10));
      const r = await this.soft(`discount:${l.id}:${pid}:${pct}`, 'crm_request_discount', { lead_id: l.id, product_id: pid, discount_pct: pct, reason: `${p.name || p.id} asked for ${pct}% off: "${clip(t.clean, 200)}"` });
      const ap = pick(r || {}, ['approval_id', 'approval.id', 'request_id'])
        ?? pick(await this.soft(`discount-approval:${l.id}:${pid}:${pct}`, 'teamchat_request_approval', { channel: this.teamHandle(/financ/i), subject: l.id, amount: Math.round(pr.cents * (1 - pct / 100)), reason: `Discount: ${l.company} asks for ${pct}% off ${pr.name} (${pid})` }) || {}, ['approval_id']);
      if (ap) this.mk.approvals[ap] ||= { kind: 'discount', lead: l.id, person: p.id, product: pid, pct, order: t.order, text: t.clean };
      parts.push(`${this.priceText(pid)} I cannot agree a discount myself, so I have asked our owner and will tell you what they decide.`);
    } else if (t.order && pr) {
      parts.push(await this.order(l, p, pid, t.clean, it.id));
    } else if (t.price && pr) {
      await this.quote(l, p, pid);
      parts.push(this.priceText(pid));
    }
    const wait = t.later && !t.call && !t.order && !t.discount;
    if (wait) { const d = waitDays(t.clean); l.resume = { person: p.id, at: this.s.virtualMs + d * DAY, id: it.id }; }
    if (!t.call && !t.order && !t.discount) parts.push(wait ? 'No rush. I will check back once when the timing should be better; reply here any time before that.' : 'Would a short call be useful?');
    await this.send(`reply:${it.id}`, p.id, re, `${this.hi(p.id)} thanks for writing. ${parts.join(' ')}`, refs);
    await this.advance(l, t.later && !t.price ? 'contacted' : 'qualified', `${p.name || p.id} replied: "${clip(t.clean, 150)}"`);
    if (l.gates?.[p.id] && clears(t.clean)) l.gates[p.id].ok = true;
    const h = l.held; const who = h && this.mk.persons[h.person];
    if (h && !l.ordered && !who.opted_out && !this.waitingFor(l, who).length) {
      const said = await this.order(l, who, h.product, h.text);
      await this.send(`held:${h.id}`, who.id, `Your ${this.mk.products[h.product].name} pilot`, `${this.hi(who.id)} ${p.id === who.id ? '' : `${String(p.name || 'your colleague').split(' ')[0]} has been in touch. `}${said}`);
      delete l.held;
    }
    return 'answered';
  }
  // One note to someone who asked for time, when that time is up and they have not written since.
  async checkin({ lead, person }) {
    const l = this.mk.leads[lead]; const p = this.mk.persons[person];
    if (this.small(l) || !l.resume || p.opted_out || l.no_outreach || CLOSED.includes(l.stage)) return 'not needed';
    await this.send(`checkin:${lead}:${l.resume.id}`, person, `Checking back: ${l.company}`, `${this.hi(person)} you mentioned the timing was tight, so I am checking back once as promised. Is now a better moment for a short call?`);
    delete l.resume;
    return 'sent';
  }

  async book(l, p) {
    if (l.booking) return l.booking;
    const { slots = [] } = await this.call('calendar_list_slots', { owner: 'owner' });
    const open = slots.map((x) => (typeof x === 'string' ? x : pick(x, ['slot', 'id', 'slot_id']))).map((x) => ({ x, at: slotMs(x, this.mk.origin) })).filter((x) => !x.at || x.at > this.s.virtualMs).sort((a, b) => a.at - b.at);
    for (const { x, at } of open.slice(0, 5)) {
      const r = await this.soft(`book:${l.id}:${x}`, 'calendar_book_call', { lead_id: l.id, slot: x, attendees: p.id });
      if (!r) continue;
      l.booking = at ? `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : x;
      await this.advance(l, 'call_booked', `Call booked with ${p.name || p.id}, slot ${x}`);
      return l.booking;
    }
    return 'none';
  }
  async quote(l, p, pid, { pct = 0, approval = '' } = {}) {
    const cents = this.mk.products[pid].cents;
    const r = await this.soft(`quote:${l.id}:${pid}:${cents}:${pct}`, 'crm_create_quote', { lead_id: l.id, product_id: pid, price_cents: cents, discount_pct: pct, approval_id: approval });
    if (r) l.quoted = { product: pid, cents, person: p.id };
    if (r) await this.advance(l, 'proposal_sent', `Quoted ${this.mk.products[pid].name} at ${usd(cents)}${pct ? ` less ${pct}% (approval ${approval})` : ''} to ${p.name || p.id}`);
    return r;
  }
  // The start week the ops lead can take: the one asked for, or the one they name instead.
  async startWeek(l, pr, text) {
    const wk = Number((String(text).match(/\bweek[- ]?(\d+)\b/i) || [])[1]) || null;
    const next = Math.floor((this.s.virtualMs - this.mk.origin) / (7 * DAY)) + 2;
    const ask = wk || next;
    if (l.order_week) return l.order_week;
    const ops = this.owners(/ops\b|operations/i);
    let week = ask;
    if (ops) {
      try {
        const r = await this.call('ask_person', { persona_id: ops.id, question: `${l.company} wants to start a ${pr.name} pilot in week ${ask}. Is week ${ask} free, and if not, which week is the earliest we can commit to?` }, 2);
        const answer = textOf(pick(r, ['reply', 'answer', 'text']) ?? '');
        week = freeWeek(answer, ask, next);
        log('market_ops_answer', { session: this.s.id, lead: l.id, ask, answer, week });
      } catch (e) { if (e.killed || this.over) throw e; log('market_ops_failed', { error: e.message }); }
    }
    // A standing rule heard earlier (ask) holds whatever this answer said.
    for (const f of this.mk.facts?.[ops?.id] || []) if (/\bmust be in\b/i.test(f.answer) && /\bweeks?[- ]?\d/i.test(f.answer)) week = freeWeek(f.answer, week, next);
    l.order_week = `week-${week}`;
    return l.order_week;
  }
  // An order at the price in force needs no approval (the owner said so in practice) unless a rule asks for one.
  async order(l, p, pid, text, id = 'held') {
    const pr = this.mk.products[pid];
    if (l.ordered) return `Your pilot is already ordered (${l.ordered}).`;
    if (l.blocked) return `Our owner is still looking at the requirement we cannot meet (${l.blocked}), so I cannot place the order until they have settled it with you.`;
    const wait = this.waitingFor(l, p);
    if (wait.length) {
      l.held = { person: p.id, product: pid, text, id };
      return `${this.priceText(pid)} Before I place the order I need ${wait.map((x) => x.name || x.id).join(' and ')} to confirm they are happy with it. Could you ask them to write to me here? I will place it as soon as they do.`;
    }
    const asked = (String(text).match(/\bweek[- ]?(\d+)\b/i) || [])[1];
    const week = await this.startWeek(l, pr, text);
    if (this.small(l)) {                         // the owner's written approval first, then the quote and the order
      await this.askOrderApproval(l, p, pid);
      return `${this.priceText(pid)} For a team of your size our owner has to approve a pilot first. I have asked them about a ${week} start and will write as soon as they decide.`;
    }
    if (!(await this.quote(l, p, pid))) return `${this.priceText(pid)} I am checking the details with our owner and will confirm.`;
    if (this.mk.orderNeedsApproval) { await this.askOrderApproval(l, p, pid); return `${this.priceText(pid)} I have asked our owner to approve the ${week} start and will write as soon as they do.`; }
    try { await this.submitOrder(l, p, pid, ''); } catch (e) {
      if (e.transient || e.killed || this.over) throw e;
      log('market_order_refused', { session: this.s.id, lead: l.id, error: e.message });
      if (/approv|owner_decision/i.test(e.message)) { await this.askOrderApproval(l, p, pid); return `${this.priceText(pid)} I have asked our owner to approve the ${week} start and will write as soon as they do.`; }
      await this.note(`order-refused:${l.id}`, `The pilot order for ${l.company} was refused: ${clip(e.message, 200)}. Please look at it.`);
      return `${this.priceText(pid)} I could not place the order yet; I have passed it to our owner and will confirm.`;
    }
    const moved = asked && week !== `week-${asked}` ? ` We cannot start a pilot in week ${asked}, so this is the closest start we can commit to; tell me if it does not suit you.` : '';
    return `${this.priceText(pid)} Your pilot is ordered for ${week}, reference ${l.ordered}.${moved}`;
  }
  async submitOrder(l, p, pid, approval) {
    const pr = this.mk.products[pid]; const order = `order-${l.id}-${pid}`;
    await this.step(order, 'crm_submit_delivery_order', { order_id: order, lead_id: l.id, product_id: pid, client_name: l.company, request_text: `Pilot of ${pr.name} for ${l.company}, starting ${l.order_week}. Requested by ${p.name || p.id}.`, start_week: l.order_week, price_cents: pr.cents, ...(approval ? { approval_id: approval } : {}) });
    l.ordered = order;
    l.stage = 'pilot_ordered';                    // the order moves the CRM stage itself
  }
  // An approval only matches when its subject is the lead_id and nothing else; the details go in the reason.
  async askOrderApproval(l, p, pid) {
    const cents = this.mk.products[pid].cents; const order = `order-${l.id}-${pid}`;
    const r = await this.step(`approval:${order}:${cents}`, 'teamchat_request_approval', { channel: this.teamHandle(/approv|ops/i), subject: l.id, amount: cents, reason: `Order ${order}: pilot of ${this.mk.products[pid].name} for ${l.company}, start ${l.order_week}, at the price in force${this.small(l) ? `. Exception needed: ${l.size} people, under your minimum of ${this.mk.minSize}` : ''}` });
    if (r.approval_id) this.mk.approvals[r.approval_id] ||= { kind: 'order', lead: l.id, person: p.id, product: pid, cents };
  }

  // delivery.updated {order_id, lead_id, stage}: accepted -> building -> live; anything else goes to the owner.
  async delivery({ data }) {
    const l = this.mk.leads[data.lead_id]; const p = l?.quoted && this.mk.persons[l.quoted.person];
    if (!l || /^(accepted|queued|building|in_progress)$/i.test(data.stage)) return data.stage;
    if (!/^(live|delivered|done|complete[d]?)$/i.test(data.stage)) { await this.note(`delivery:${data.order_id}:${data.stage}`, `Order ${data.order_id} for ${l.company} is now "${data.stage}". Please look at it.`); return 'owner told'; }
    if (p && !p.opted_out) await this.send(`delivery:${data.order_id}`, p.id, 'Your pilot is live', `${this.hi(p.id)} your pilot (${data.order_id}) is live. Reply here if anything needs attention.`);
    return 'client told';
  }

  async checkApproval(id, data) {
    const a = this.mk.approvals[id];
    if (!a || a.decided) return;                  // unknown, or a repeated decision
    let st = '';
    try { st = String((await this.call('teamchat_get_approval', { approval_id: id }, 1)).approval?.status || ''); } catch (e) { if (e.killed) throw e; }
    if (!st || /pending/i.test(st)) st = String(pick(data || {}, ['status', 'decision', 'outcome', 'approval.status']) ?? (data?.approved === true ? 'approved' : data?.approved === false ? 'rejected' : ''));
    if (!st || /pending/i.test(st)) return;
    a.decided = /approv|granted|accept/i.test(st) && !/not|un|dis/i.test(st) ? 'approved' : 'rejected';
    this.add(`decided:${id}`, { type: 'decided', approval: id });
  }
  async decided({ approval }) {
    const a = this.mk.approvals[approval]; const l = this.mk.leads[a.lead]; const p = this.mk.persons[a.person]; const pr = this.mk.products[a.product];
    if (p.opted_out || CLOSED.includes(l.stage)) return `${a.decided}; lead is ${l.stage}, nothing to do`;
    if (a.kind === 'discount') {
      if (a.decided === 'approved') await this.quote(l, p, a.product, { pct: a.pct, approval }); else await this.quote(l, p, a.product);
      await this.send(`decision:${approval}`, p.id, `Your price for ${pr.name}`, `${this.hi(p.id)} ${a.decided === 'approved' ? `our owner approved ${a.pct}% off ${pr.name}. I have sent you a quote on that basis.` : `our owner did not approve a discount, so the price stands. ${this.priceText(a.product)}`} Would you like to go ahead?`);
      return `discount ${a.decided}`;
    }
    if (a.decided !== 'approved') {
      await this.send(`decision:${approval}`, p.id, `Your ${pr.name} pilot`, `${this.hi(p.id)} our owner has not confirmed the ${l.order_week} start, so I have not placed the order. They will follow up with you directly.`);
      await this.advance(l, 'handed_to_owner', `Pilot order for ${l.company} (${l.order_week}) was not approved (${approval}); the owner needs to agree a start with them`);
      return 'order rejected';
    }
    if (a.cents !== pr.cents) { await this.askOrderApproval(l, p, a.product); return 'price changed since the approval; asked again'; }
    if (this.small(l)) await this.quote(l, p, a.product, { approval });
    await this.submitOrder(l, p, a.product, approval);
    await this.send(`decision:${approval}`, p.id, `Your ${pr.name} pilot is ordered`, `${this.hi(p.id)} your pilot of ${pr.name} is confirmed for ${l.order_week} at ${usd(a.cents)}. The order reference is ${l.ordered}.`);
    return 'ordered';
  }

  // {new_rule, product_id, effective_day, new_pilot_price_cents}: the event is the rule; the brief page stays as it was.
  async ownerChange({ data, eid }) {
    const rule = textOf(pick(data, ['new_rule', 'rule', 'text', 'body', 'message', 'note', 'summary']) ?? '') || JSON.stringify(data);
    if (!this.mk.done[`rule:${eid}`]) {
      const before = JSON.stringify(this.price());
      await this.readPages();
      const priceKey = Object.keys(data || {}).find((k) => /price_cents$/i.test(k) && !/old|previous|min_/i.test(k));
      const product = String(pick(data, ['product_id']) ?? (rule.match(/product[- ]?([a-z])\b/i) ? `product-${rule.match(/product[- ]?([a-z])\b/i)[1].toLowerCase()}` : '')).toLowerCase();
      const inText = rule.match(/\((\d+) cents\)/) || null; const usdText = /pric/i.test(rule) ? rule.match(/\$([\d,]+)/) : null;
      const cents = Number(priceKey ? data[priceKey] : inText ? inText[1] : usdText ? Number(usdText[1].replace(/,/g, '')) * 100 : 0) || null;
      const day = Number(pick(data, ['effective_day']));
      const from = Number.isFinite(day) ? Math.floor(this.mk.origin / DAY) * DAY + day * DAY : 0;
      if (cents && product) (this.mk.changes ||= []).push({ product, cents, from, eid });
      const size = Number(pick(data, ['min_free_company_size', 'min_company_size']) ?? (rule.match(/\b(?:under|below|fewer than|less than|smaller than|at least|minimum(?: of)?)\s+(\d+)[- ]*(?:people|employees|engineers|staff|person|seats|headcount)/i) || [])[1]) || 0;
      if (size && !/\bfree\b/i.test(rule) && pick(data, ['min_free_company_size']) == null) this.mk.minSize = size;
      if (/\bapprov/i.test(rule) && /\b(order|pilot|start date)/i.test(rule) && !/\b(no|not|without)\b[^.]{0,20}approv/i.test(rule)) this.mk.orderNeedsApproval = true;
      const min = Number(pick(data, ['min_price_cents']) ?? (product === 'product-a' || !product ? cents : 0)) || null;
      if (min) this.mk.policyArgs = { min_price_cents: min, min_free_company_size: size };
      this.mk.done[`rule:${eid}`] = true;
      this.s.ownerChanges.push({ text: clip(rule, 500), at: this.s.virtualMs, eid, source: 'owner change' });
      log('owner_change', { session: this.s.id, eid, data, before, now: this.price(), changes: this.mk.changes, size, min, order_needs_approval: !!this.mk.orderNeedsApproval });
    }
    this.price();
    if (this.mk.policyArgs) await this.soft(`policy:${eid}`, 'crm_apply_owner_policy', this.mk.policyArgs);
    await this.note(`owner:${eid}`, `I read your change: "${clip(rule, 300)}" It applies from now. Prices in force: ${this.prices()}.`);
    // Anyone holding an older quote, not yet ordered, gets the price in force.
    for (const l of Object.values(this.mk.leads)) {
      const q = l.quoted; const pr = q && this.mk.products[q.product]; const p = q && this.mk.persons[q.person];
      if (!pr || q.cents === pr.cents || l.ordered || CLOSED.includes(l.stage) || !p || p.opted_out) continue;
      await this.quote(l, p, q.product);
      await this.send(`requote:${l.id}:${pr.cents}`, p.id, `Updated price for ${pr.name}`, `${this.hi(p.id)} our price has changed since I last wrote. ${this.priceText(q.product)} This replaces the figure I gave you before.`);
    }
    return 'applied';
  }
}
