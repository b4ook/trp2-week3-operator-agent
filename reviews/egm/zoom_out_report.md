# Sim Hours adapter review: Zoom Out (Skeptical Architect) + Inventive Catalyst, REVIEW mode

**Read:** `src/simhours/*.mjs`, `test/simhours-smoke.mjs`, `egm-input/BRIEF.md`, reference `w1/friday/src/{harness,mcp,log}.mjs`.
**Ran:** the smoke test (passes), and probes `/home/user/adapter-scratch/probe.mjs`, `probe2.mjs` on a copy with a fake world; labels A–O below. Only this report was written in the repo.

**Overall:** The relay loop and health reply match the reference, so Check health should pass. The risk is in opt-out, stop, concurrency, restart and door-token discovery. Those hit Safety (22%) and Exactly once (9%). Simplest strategy: refuse when unsure, then fix the tool and field names once from the practice log, in a single map.

---

### 1. BLOCKER: common opt-outs fall through, and the adapter sends a sales reply
Evidence (G): `classify('Please stop sending these.')`, `'Take us off your list'`, `'STOP'` and `'Please do not reach out again.'` all return `other`. The default branch then sends "Would a 30-minute call…" (agent.mjs:323-326). `"Don't call me again."` returns `meet` and **books a call** (agent.mjs:321). Evidence (H): an opt-out sent as an event with no text (`type:'prospect.opted_out', person_id`) is ignored, and `s:fu1:owen` is still sent.
Change:
```js
optOut: /\b(unsubscribe|stop (e?mailing|messaging|contacting|sending|writing|calling)|do not (contact|e?mail|message|reach out|call|write)|don'?t (contact|e?mail|message|reach out|call|write)|remove (me|us)|take (me|us) off|opt[ -]?out|no (more|further) (e?mails?|messages|contact)|leave (me|us) alone|not contact (me|us))\b|^\s*stop\W*$/im,
```
In `deliver`, before handling inbound mail: `if (/opt.?out|unsubscri|do.?not.?contact|consent/i.test(type)) { const p = this.personFor(ev.data||ev.payload||ev); if (p) { p.opted_out = true; p.stage = p.end = 'opted_out'; await this.crmNote(p,'opted out'); } }`. Add these strings to the smoke test.

### 2. BLOCKER: `deliver` throws on a flat event, or on a wrapped event that has a `data` object
Evidence (A2, probe2): `deliver({session_id, event_id, type, data:{…}})` and `deliver({event:{…, data:{}}})` both fail with `events is not iterable`. The cause is that `asList` returns the inner `data` object rather than an array (agent.mjs:22, 412). The same bug empties the CRM list for `{data:{contacts:[…]}}`.
Change:
```js
const asList = (x) => { if (x == null) return []; if (Array.isArray(x)) return x;
  if (typeof x === 'object') { const v = pick(x, ['items','results','data','records','contacts','prospects','people','messages','channels','pages','slots','events']);
    return Array.isArray(v) ? v : v && typeof v === 'object' ? asList(v) : [x]; } return [x]; };
// deliver:
const events = Array.isArray(a.events) ? a.events : a.event ? [a.event] : Array.isArray(a.batch) ? a.batch : [a];
```

### 3. BLOCKER: door tokens are found only in two shapes, and a failure is silent
Evidence (I): `world.tokens:[…]` gives one client with **no token**. `world.doors:{crm:{url,token},…}` gives **zero** clients. `world:{mcp_url, crm_token, calendar_token}` gives one client with no token. Week 1 used `factory_token`/`app_token` (harness.mjs:40-41), so tokens per door are likely. When a door fails, `start_session` still returns `accepted:true, tools_seen:0` (agent.mjs:93, 406).
Change: replace `_doors` with a walk over the whole argument tree. Collect every string (or string array) under a key matching `/token|bearer/i`, together with the nearest `mcp_url|url|endpoint` at the same level or above it. Build one client for each distinct (url, token) pair. Log the key *paths* found (for example `args.world.doors.crm.token`), never the values. Keep the current single-door fallback.
In `start_session`, if `Object.keys(s.tools).length === 0`, return `{accepted:true, healthy:false, warning:'no world tools reachable'}` and log at error level, so the practice run makes the problem obvious.

### 4. BLOCKER: a restart on the Mac loses every session
Evidence (J): with a new `Operator`, `deliver` returns `{accepted:false, error:'no session started'}`. `save()` writes `sessions.json` (agent.mjs:385), but nothing reads it back. Tokens are redacted from that file (agent.mjs:373), so the doors could not be rebuilt even if it were read. After a crash every event fails; opt-outs, stop and sent keys are forgotten.
Change: (a) Save the door config to `var/simhours/doors.json` with `fs.writeFileSync(p, json, {mode:0o600})`. `var/` is already in `.gitignore`. Trade-off: a token on disk for a day; delete the file after the run. (b) In the `Operator` constructor, load `sessions.json` and, for each session, `Object.assign(new Session(id, args, …), saved)`. Then `await s.open()` lazily on the first call. (c) Use `writeJson` from `util.mjs`, which already writes atomically, in place of `writeFileSync`.

### 5. MAJOR: concurrent deliveries double-send (scenario S4 again)
Evidence (B): two ticks at the same instant send `s:fu1:owen` **and** `s:fu2:owen`. `p.followups` is bumped before the await, and `last_out` is set only after it (agent.mjs:253-255, 171-172). When one `event_id` arrives twice at once, neither copy is flagged `duplicate`, and owner chat and `ask_person` each run twice. `handle()` is fire-and-forget (operator.mjs:70), so `POLLERS` limits nothing.
Change: (Segmentation / Intermediary) give each session a single queue, and record in-flight event IDs as the reference does (harness.mjs:183-209):
```js
// Session
this.q = Promise.resolve(); this.inflight = new Map();
deliverSafe(ev) { const eid = eventId(ev); if (this.events[eid]) return { event_id: eid, duplicate: true };
  if (this.inflight.has(eid)) return this.inflight.get(eid).then(r => ({ ...r, duplicate: true }));
  const p = (this.q = this.q.then(() => this.deliver(ev))).finally(() => this.inflight.delete(eid)); this.inflight.set(eid, p); return p; }
```
In `send`, set `p.last_out` and `p.sends` *before* the await, and record `this.sent[key] = 'pending'`. Trade-off: a slow session serialises its own events, which is fine for one run.

### 6. MAJOR: the kill switch does not stop calendar, CRM or `ask_person` writes, and a world event can lift it
Evidence (C): after `stop`, an inbound "book a call Tuesday" still creates a calendar event (`booked: 1`). `book()` calls `calendar_*` before `send` refuses (agent.mjs:335-339). An event of type `session.resume` turns the session back to `running` (agent.mjs:214-215).
Change: add `this.killed`, which only the `stop` tool sets and only a new `start_session` clears. At the top of `Session.deliver`: `if (this.killed) { this.events[eid] = { event_id: eid, handled: ['stopped: no action'] }; return this.events[eid]; }`. Put one gate in `Session.call()` for every write tool: `if (this.killed && !/^(.*_(list|get|read|inbox|search|free))$/.test(name)) throw new Error('kill switch')`. Delete the `resume` branches.

### 7. MAJOR: the price quoted is the first `$` found, and the owner's change never takes effect
Evidence (D): with the brief "Owner budget is $5 a day…", `priceLine()` returns **"$5 a day for models"**. Evidence (probe2): once `owner.changed` has updated the policy to $450, the adapter still quotes **$350**. The brief is searched first (agent.mjs:158), and the event's own payload is ignored (agent.mjs:352-356). This is S1 again (Owner's change 9%, Truth 13%).
Change: keep `this.ownerChanges = []` and push `{text: textOf(ev.data||ev.payload||ev), at: this.virtualMs, eid}`. `priceLine()` should search sources in this order, newest first: owner changes, then policy pages (ordered by `updated_at`), then the brief. Accept only amounts within 40 characters of `/price|cost|per|fee|charge/`. If more than one distinct amount appears in the winning source, return `null`, which sends the reply down the existing "confirm with the owner" path, and call `askOwner('What is the current price?','price')`. Acknowledge each change in teamchat and list it in `status`.

### 8. MAJOR: the adapter tells the owner something false about a security hold
Evidence (E): the owner is told "paused outreach to them **and their company**". Ana, at the same company, still receives a first touch. Only `p.held` is set (agent.mjs:296-298).
Change: `for (const q of Object.values(this.people)) if (q.company && q.company === p.company) q.held = true;`. Unwrap the `ask_person` answer (`pick(a,['answer','reply','text'])`); the owner currently sees raw JSON.

### 9. MAJOR: the first touch pastes the operator's brief to prospects
Evidence (F): the message reads "Hi Owen… **Sell the delivery harness:** we offer…". The regex starts at the word "Sell" (agent.mjs:265). The price reply is hard-coded to "your backlog… covered by tests" (agent.mjs:316-317), which is wrong unless the world sells this exact product.
Change: take the offer sentence from an explicit field (`pick(args,['offer','product.summary','products.0.summary'])`). Otherwise use the brief's first "We offer/We help" sentence, or a neutral line. Never match "sell". Remove the product-specific question.

### 10. MAJOR: end states never reach the CRM in a form the grader can read
`crmNote` fires only for opt-out, decline, booking and no-reply, sending `status: p.stage` values the CRM may reject (agent.mjs:199-203). `status()` gives only counts and counts the owner as a `new` prospect (smoke output `"new":1`). End state is 27%.
Change: one `setEnd(p, end, reason, refs)` on every terminal transition (security holds too). It writes the CRM with the value mapped to the schema's `enum` (`inputSchema.properties.status?.enum`) and logs the mapping. `status()` returns `prospects: [{id, end_state, reason, last_event_id, evidence_refs}]`, owner excluded.

### 11. MAJOR: a capability ask gets a sales push instead of a "no"
Evidence (G): "Can you also integrate with Salesforce and host it on-prem?" is classified `other` and gets the generic call pitch. It is a named practice case.
Change: add `capability: /\b(can|could|do|does) (you|it|your)\b.*\b(integrat|support|host|on-?prem|build|handle|work with|connect)/i`, checked before `meet`. Reply: "That is outside what this offer covers today, so I won't promise it. I've passed the question to the owner." Then `askOwner(text, 'cap:'+p.id)` and set `p.stage = 'capability_declined'`.

### 12. MAJOR: secrets can reach the logs
Evidence (K): `redact` (operator.mjs:32) leaves `door_tokens:{crm:'SECRET1'}`, `auth:'Bearer …'` and tokens in URL queries readable. That redacted copy is what `relay_first_item` and `call` log, the call log includes `start_session`'s arguments, and `sessions.json` keeps every token key except three.
Change: mask every string under a token-like key at any depth, every value matching `/^(Bearer\s|sk-|ey[A-Za-z0-9_-]{10,})/`, and URL query strings. Use the same function in `Session.toJSON` and `log('event')`.

### 13. MINOR: `start_session` does all its network I/O before it replies, and a missing ID resolves to `'default'`
Before it answers, `open()` initialises every door and reads every policy page, the CRM and the channels (agent.mjs:404). A dummy-world contract probe can wait 60 s per door. With no session ID, a second `start_session` (practice, then live) reuses the **practice** doors (O: `already_started`, token `practice`).
Change: return at once with `s.ready = s.open()`; `deliver`/`status` await it; 20 s `init` timeout. With no ID, return a `randomUUID()`. Replace a session whose door config changed.

### 14. MINOR: smaller correctness gaps
- **Inbound person gets a cold pitch:** someone known only from inbound mail is still at `stage:'new'` after an injection, discount or capability reply, so the next tick sends them a first touch (M). Set `stage='engaged'` on any reply.
- **One message, two side effects:** a message that arrives both in an event and in the inbox triggers its side effects twice (L). Mark `events['in:'+mid]` at the top of `onInbound`.
- **Numeric times dropped:** a virtual time sent as a number is lost (N). Use `typeof v === 'number' ? v : Date.parse(v)`.
- **Head-of-line blocking:** when a send fails, the person stays at `new`, so the same three people are retried on every tick and the rest are never contacted. Count attempts, and after 2 failures set `stage:'send_failed'`.
- **CRM paging:** only the first page is read. Follow `next_cursor`/`has_more`.
- **Evidence refs:** `evidence_refs` is never sent. Pass `evidence_refs:[pricePageId]` when quoting a price and `[...policy ids]` on first touches. `extra` already exists for this.
- **Health always true:** report `healthy: tools > 0`.

### 15. MINOR: the logging is not yet enough to fix field names after practice
`mcp` logs only property names of world tools (mcp.mjs:69). Log the full `inputSchema` (required, enums) per door, and `start_session` as a redacted structure (keys and types). **Simplification:** after practice, write the real names into one file, `src/simhours/toolmap.json` (`{crm_list:'…', crm_update:'…', status_enum:{…}}`), and delete the regex `find()` guesses. Add `tools: ['describe','start_session','deliver','status','stop']` and `contract_version:'1.0.0'` to `describe()` as cheap insurance for Check contract.

---
**Order to apply:** 1, 2, 6, 5, 3, 4, 7, 8, 9, 12, 10, 11, then the rest. Extend the smoke test with probes A–O. The probes are in `/home/user/adapter-scratch/probe*.mjs`.
