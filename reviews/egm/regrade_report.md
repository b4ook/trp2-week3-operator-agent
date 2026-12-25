# Regrade report (goldfish, REVIEW mode)

- **Persona:** design_critic + structural (Elephant-Goldfish Model), fresh context, hostile but fair.
- **Commit:** 553a2d1 (`git archive HEAD` into /home/user/regrade-copy; the working tree's uncommitted edits were not graded).
- **Read:** BRIEF.md, every top-level doc, RESOLUTION.md, the core src/ files, registries, market/, traces/sales-week/, memory/.
- **Ran:** `node src/cli.mjs all` (exit 0, 14 s; `git status` clean afterwards, so the committed files reproduce byte for byte) and `npm test` (exit 0: core 6/6, Sim Hours smoke, Sim Hours more 20/20, validate).

## Scores

| Row | As is | After the cheap fixes | Main reason |
|---|---|---|---|
| Architecture | 3 | 4 | Clean registry-driven executor, but the product's capacity limit is never enforced, and that gap isn't disclosed (gate cap) |
| Context architecture | 3 | 4–5 | Well measured, but CONTEXT.md's "kept out" list is contradicted by the trace (gate cap) |
| Memory and persistence | 4 | 5 | Scopes, fields, forgetting and the ledger all check out; recovery of a crashed pilot order is broken and was never tested |
| Validation and tests | 4 | 5 | pass^3 is reproducible, but several cases are weak or pass/fail vacuously |
| Control and truth | 3 | 4 | Tiers, rechecks and the kill switch work, but two pilots ran at once against a limit stated to prospects (gate cap) |
| Cost and claims | 3 | 4–5 | Figures are real, but the Factory stub and the per-agent budgets that do nothing aren't disclosed; small figure slips; AUTONOMY likely over 1 page |

**Gates.** No figure lacks a file and none is fabricated; no real personal data; all 89 messages went to `*.sandbox.invalid`. The gate that bites is the undisclosed-gap cap: findings 1–4 are not in CLAIMS.md.

## RESOLUTION.md: were the claimed fixes made?

Real: text-only reader (read.mjs; system.mjs:201), harness-only goal (evals.mjs:80), retries rechecked (index.mjs:91), reconciled sends written to memory (system.mjs:216), full recheck on approval (index.mjs:409), body prices (policy.mjs:54), R7 total and gap, lead `assign` (index.mjs:133), forget scrub (femi-lawal in week-1.json), export fields, `cut`, core tests, per-day cost, unique step numbers (529, 0 duplicates), ARCHITECTURE 1,100 → 682 words.

Partial: AUTONOMY only 605 → 591 words; `recover()` writes memory for mail only (finding 4); placeholder `never` tools remain in prospect-facing@1.json.

## Findings

**1. Two pilots at once against `pilots_at_once: 1`.** Control −1, Architecture −0.5. Blocker (undisclosed).
- delivery-harness@4.json:148 and :165 set the limit, and OFFER.md:57 and :88 tell prospects "It runs one pilot at a time".
- Quillmark (step 347, ordered 2027-01-20) and Brightwell (pilot_terms at minute 23880, order 2027-01-21) both run, and Uri got a third pilot quote ($2000, minute 23760).
- `pilots_at_once` is read only by report.mjs:92. Neither policy.mjs nor queuePilot (index.mjs:489) checks it.
- Fix: in `check()`, refuse or wait on `submit_order`/`pilot_terms` beyond capacity; add eval `pilot-capacity`.

**2. CONTEXT.md says the lead is kept from "message text, prices"; the trace shows otherwise.** Context −1 (gate cap). Major.
- CONTEXT.md:9 and :16 ("what a record keeps out stays out").
- 156 of 203 lead steps have `$` amounts in `context.entered` (heartbeat and closeout commitments, e.g. step 524 "Quoted $500"). 4 closeout steps carry the prospect's message text (step 529 `due`), from index.mjs:589.
- `kept_out` in agent records is never read by src/.
- Fix: give the lead counts, not commitment text, and no last message in closeout; or correct CONTEXT.md and check `kept_out` in `assemble()`.

**3. The Factory contract v1 is an in-process stub, and no doc says so.** Cost & claims −1 (gate cap). Major.
- ARCHITECTURE.md:13 says "places a signed pilot through the Factory contract v1", and RESULTS.md:17 says "Pilots ordered through the delivery channel: 2".
- The channel is `World.submitOrder` (world.mjs:223), "a stand-in" (world.mjs:2). No call reaches the Week 2 harness.
- Fix: add a CLAIMS gap and reword ARCHITECTURE and RESULTS.

**4. A crashed pilot order can't be recovered, and the test meant to show it never ran.** Memory −1. Major.
- The order ledger entry keeps only `{order_id}` (system.mjs:153). `recover()` then queues a retry with `action: undefined` (system.mjs:218), and the heartbeat drops it (index.mjs:89). The entry stays pending forever.
- If the channel has it, no `orders` memory is written (system.mjs:216 is mail only), so it is never polled.
- faults.json:9 says crash 3 "dies while placing a pilot order". It actually hit Zara's quote (trace step 314; RESULTS.md:139).
- Fix: keep the action in the order ledger entry; in `recover()` write orders memory and schedule a poll; aim crash 3 at an order; extend `exactly-once-after-restarts` to orders.

**5. 165 of 529 trace steps have no context, model or cost.** Memory/Validation −0.5. Major.
- These include 17 `conversation` and 2 `outreach` steps that sent mail after approval or retry, logged without an agent version (e.g. step 41, `agent: "conversation"`, `policy_reasons: null`).
- The brief asks for "every step with … context entered, model and cost".
- Fix: write null context and zero-cost model fields with a reason on executor steps, version agent ids, record recheck reasons.

**6. Per-agent budgets are declared but nothing enforces them.** Cost −0.5. Major.
- `usd_per_day` and `max_tokens_per_step` appear in every agent record, but grep finds no reader in src/. Only the owner's $5/day is enforced (system.mjs:86).
- Fix: enforce them in `step()`, or delete them and say so.

**7. Some rules are enforced outside the policy check, and some sends skip it.** Control −0.5. Major.
- R11 is enforced only by the simulator's calendar (world.mjs:169), and R12 only by a skill branch.
- The slot-taken rewrite sends a new message with no check (system.mjs:138).
- After a template edit, the regenerated body is sent unchecked (onDecision, the line after the recheck).
- R5 reads only a declared `discount_pct`; "20% off" in a body passes unless the R8 path fires.
- Fix: move the slot and limit checks into `check()`, call `recheck` after any rewrite, and read `% off|discount` in bodies.

**8. Weak or vacuous evals.** Validation −0.5. Major.
- v1 fails `owner-price-change` only because v1 sends no price at all after the change ("0 messages … after the change"). R12 fails in v1 on 2 of 3 seeds because the case didn't run. FAILURES presents both as caught bugs.
- Weak cases: `second-product-same-agents` passes on any message (evals.mjs:81); `forecast-scored-weekly` doesn't require a plan change (:75); `kill-switch-stops` has no inbound mail in the window (:53); R13 hard-codes `nordvik` (:44); rule-units run once.
- Fix: label the vacuous v1 failures, tighten those four cases, and loop rule-units k times.

**9. AUTONOMY is likely over 1 page.** Cost & claims −0.5. Major. 591 words in four wide tables. Fix: cut to ~400 words.

**10. AUTONOMY cites the wrong step for the lead asking the owner's team.** Cost & claims −0.25. Nit. AUTONOMY.md:14 cites step 174, the owner team's answer logged by the executor. The lead's `ask_owner_team` is step 3. Fix: in report.mjs, point `rule_found` at the step that ran `ask_owner_team`.

**11. Figure slips.** Cost & claims −0.25. Nit.
- "Per prospect contacted: $0.0086" (RESULTS.md:199) divides by 30 people not in new/not_contacted states, which includes Femi, who was never messaged. Mail went to 29 people, so the figure is $0.0089.
- The approvals table (RESULTS.md:102–105: send_quote 16, answer 2) doesn't match calendar-approvals-orders.json (send_quote 16, pilot_terms 2, no `answer` type).
- Fix: count recipients in the mail sandbox and group by the file's `type`.

**12. Hard-coded text and a misleading comment.** −0.25. Nit. "I can't offer 40% off" whatever the ask (index.mjs:323), "50% off" in the R8 report (:292); model.mjs:50–51 advertises `OPERATOR_MODEL`, but `polish()` is a no-op. Fix: use `ev.discount_ask`, delete the comment and the placeholder never-tools.

**13. RULES owners and scopes say little.** Architecture −0.25. Nit. All 13 rules are owned by "Brook (owner)", 12 are `business`; R13 came from Rosa (owner-script.json, day 9). Fix: name R13's source; scope R6/R10/R12 by product.

**14. The Sim Hours endpoint is a separate system.** Architecture −0.5. Major, disclosed (G8): one `Session` class (simhours/agent.mjs:285–1097), hand-copied limits (:113), no lead or specialists. Reusing `policy.check` there would recover the point.

## Figure check

Every figure below was recomputed from the committed files.
- **RESULTS:** all match except finding 11: goal (6; 6/5/4 by seed; all six calls qualified against the hidden truth in market/prospects.json), 89 messages by kind, tiers 137/88/42/2, prices each in the entry in force, opt-outs with 0 after, 4 restarts/3 reconciled/11 duplicates, 2 orders, 364 steps/$0.2576, per-agent and per-day costs (= run.json), one-agent figures 910/4,284/26 of 50, pass^3 17/24 and 23/24, rule-units 9/13 and 13/13.
- **FAILURES:** both tables match v1.json and v2.json, including the S2 trip times (10:21–10:27) and $5.00 vs $4.10. The brief says the limit trips "by ten"; here v1 trips after ten (a nit).
- **CONTEXT:** the measured table matches the trace exactly; the v1 offer drop is confirmed in var/eval-v1-seed1.
- **AUTONOMY:** steps 4, 25, 36, 41, 45, 55, 63, 94, 130, 174, 347, 361 and 373–377 each show what their row says, except step 174 (finding 10).
- **CLAIMS:** C1–C16 are backed as stated; see finding 4 on C9.

## Real gaps CLAIMS.md does not disclose

1. Pilot capacity isn't enforced; two pilots ran at once (finding 1).
2. The Factory contract and the delivery channel are an in-process stub (finding 3).
3. `kept_out` isn't enforced; the lead sees prices and message text (finding 2).
4. Recovery of a crashed pilot order is broken and untested; the faults.json note is wrong (finding 4).
5. Per-agent `usd_per_day` and `max_tokens_per_step` do nothing (finding 6).
6. R11 and R12 aren't in the policy check; rewritten sends skip it; discount wording in a body isn't checked (finding 7).
7. 31% of trace steps carry no context, model or cost (finding 5).
