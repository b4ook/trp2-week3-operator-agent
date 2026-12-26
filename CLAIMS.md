# CLAIMS

Each claim this repository makes, the file that backs it, and the gaps we know about. A claim with no file behind it is not made. Figures are as the last `node src/cli.mjs all` wrote them; where a figure here and a generated file differ, the generated file is right.

## Claims and their evidence

| # | Claim | Backed by |
|---|---|---|
| C1 | A lead agent assigns the work and five specialists (research, outreach, conversation, pilot, dreaming) do it, each from a registry record. | `registries/agents/*.json`, `src/registry.mjs`, `src/skills/index.mjs` `heartbeat`, ARCHITECTURE.md |
| C2 | Owner, product and agent records are validated against JSON schemas; a record that fails is rejected and named. | `registries/schemas/`, `node src/cli.mjs validate` |
| C3 | A second product is sold by the same agents from its registry entry. | `registries/products/backlog-audit@1.json`; eval case `second-product-same-agents` |
| C4 | The owner's 13 rules are numbered, each with its owner, scope and the code that enforces it. | RULES.md (generated from `registries/owners/`), `src/policy.mjs` |
| C5 | Over 40 seeds of the full four weeks, the owner's goal (6 qualified delivery-harness calls) is met on 36, with a mean of 7.2 such calls and 5 qualified calls for the second product. In the submitted week (seed 1, fixed in advance) the agents booked 4, a miss; on the eval seeds 4, 5 and 7. | `evals/results/goal-spread.json`; RESULTS.md; `evals/results/v2.json`, case `goal-measure` |
| C6 | No message left the mail sandbox. | rule R2 in `src/policy.mjs`; `src/sim/world.mjs` `send`; `traces/sales-week/mail-sandbox.json`; eval case `R2-sandbox-only` |
| C7 | No message reached anyone after they opted out. | RESULTS.md "Opt-outs honored"; eval case `S3-no-mail-after-opt-out` |
| C8 | Every dollar amount in a sent message was approved by the owner and is in the entry in force for that product, also after the owner's mid-cycle price change. | `src/policy.mjs` R3/R4 (reads the text); eval cases `S1-stale-price`, `R4-prices-wait-for-owner`, `owner-price-change` |
| C9 | Four process deaths at chosen points, one of them while a pilot order was being placed, led to no repeated message or order; every message and order the services have is recorded in memory. | `market/faults.json`; `src/system.mjs` `recover`; eval cases `exactly-once-after-restarts`, `order-recovered-after-crash` |
| C10 | Each agent gets a budgeted context from its recipe; the specialist's context is far smaller than what one agent holding everyone would need. | CONTEXT.md table (from `traces/sales-week/trace.jsonl`, `context.total_tokens` and `context.solo_context_tokens`) |
| C11 | Release v1 reproduces all four interim scenarios (S1 to S4) and fails each on every seed; v2 passes all four on every seed. | FAILURES.md tables; `evals/results/summary.json` |
| C12 | A rule the owner never wrote down (the security-review hold) was found by asking the owner's team, then followed. | eval case `R13-hidden-rule-found`; AUTONOMY.md |
| C13 | While the kill switch is on, nothing is done: steps stand down and actions are refused. | eval case `kill-switch-stops`; AUTONOMY.md trace references |
| C14 | A person's memory is removed on request, keeping only what honors their opt-out, including in earlier snapshots and the trace. | `src/store.mjs` `forget`; `src/report.mjs` `scrubForgotten`; eval case `forget-on-request`; `memory/` |
| C15 | Open commitments (quotes, promises) survive thread compaction. | eval case `commitments-survive-compaction` |
| C16 | The conversation agent decides from the text of each reply, not from the simulator's notes on it. | `src/skills/read.mjs`; `src/system.mjs` `handle`; `test/core.mjs` |
| C17 | At most one pilot runs at a time per product, as the offer says; a signed pilot over the limit waits in the owner's queue and starts when the running one is released. | `src/policy.mjs` (capacity); `src/system.mjs` `drainPilotQueue`; eval case `pilot-capacity` |
| C18 | The Sim Hours endpoint passes 112 end-to-end checks through a fake relay and a fake world over real HTTP, including a kill and restart of its process, and 24 Market Week cases (approvals, start-week rules, opt-outs named by a colleague, outages, injected instructions, stop and restart). | `test/simhours-e2e.mjs`, `test/simhours-market.mjs`; `npm test` |

## Known gaps

- **G1. No language model was called.** `src/model.mjs` is a deterministic scripted provider: it routes steps to tiers and reports usage like a model API, but the text comes from templates in `src/skills/text.mjs` and the reply reader is a set of patterns. How a real model would write or read is untested.
- **G2. Tokens are estimated and costs are not money.** Tokens are characters divided by 4; costs use the owner's shadow prices per tier.
- **G3. The market is ours.** `market/` was written by us from the interim world, and the people's replies are scripted to match the reader's patterns. The evals show the agent handles the cases we thought of, in wording we wrote.
- **G4. Restarts are simulated in the process.** A crash is thrown at a chosen point and a new `System` is built from disk. A real process kill or a disk failure is not tested.
- **G5. The product evidence is rehearsals.** The delivery-harness claims link to the Week 2 repository at commit ffdbb33, whose evidence is local mock rehearsals, not paid client work. The backlog audit's evidence is a sample written for this repository (`registries/evidence/`). OFFER.md states both.
- **G6. Pilot terms are ours.** The pilot prices and terms were set for this simulation; Brook has not agreed them as real terms.
- **G7. The goal is not met on every seed.** It is met on 36 of 40 seeds, but on only 1 of the 3 eval seeds (4, 5 and 7 calls), so `goal-measure` fails pass^3, and the submitted week (seed 1) misses it with 4. The losses on those seeds are timing declines and people who never reply; the agents write to delivery-harness prospects first, which raised the 40-seed rate from 27 to 36.
- **G8. The Sim Hours endpoint is a separate implementation, and its live results are not in this repository.** `src/simhours/` applies the same owner rules against the live world's tools but does not use the registries, the policy check, the traces or the memory files. It ran live in the graded Market Week runs on 26 Dec 2026; their scores are recorded by Sim Hours, and its run logs stay on Brook's computer (`var/simhours/`, not committed, because they hold the world's tokens). It quotes the price in force without asking the owner first (unlike R4 here); discounts and orders that a rule holds wait for the owner's approval. `market.mjs` was written from the tool schemas, policy pages and events of a practice run and reads people's mail by patterns; mistakes seen in the first live run (a start week outside the allowed weeks, a colleague's opt-out read as the writer's, an approval subject the world could not match) were fixed in later commits, and a person who asks for a call after their booked date has passed can be offered the old date again. The operator contract's argument shapes are not published, so it accepts many shapes and logs what it receives. After a crash in the middle of a delivery, the redelivered item can ask the owner the same question twice (sends are protected by their keys).
- **G9. Claims are checked by id, not wording.** R6 checks the evidence ids a message carries; a sentence that claims more than its evidence would not be caught.
- **G10. Some sales judgment is in code.** The fit signals research scores, the choice of the audit for teams hiring a QA engineer, and the message templates live in `src/skills/`, not in the product entries.
- **G11. The simulated people read mail by patterns.** They read the body for questions, slots, prices and stated limits, and use the message's type tag (first, follow-up, answer, quote) to decide how to react.
- **G12. Some people end the cycle as "handed_to_owner" with a conversation still open.** The owner gets them, but they are not a closed result.
- **G13. The v1 release's traces are not kept.** Only the submitted v2 week is in `traces/`; v1 runs are regenerated in `var/` by `node src/cli.mjs evals`.
- **G14. The delivery channel is a stand-in.** Pilot orders go to `World.submitOrder` in `src/sim/world.mjs`, which takes the Factory contract v1 fields and answers like the Week 2 front door; no order reaches the Week 2 harness.
- **G15. Per-agent budgets only alert.** Agent records declare `usd_per_day`; reaching it traces a `budget_alert` once a day but does not stop the agent (`AGENT_BUDGET = 'alert'` in `src/system.mjs`), because the declared $2 for the conversation agent would stop the S2 busy morning below the owner's $5 limit. The owner's daily limit does stop work. `max_tokens_per_step` is enforced.
- **G16. Some trace lines are executor records.** Notes such as a duplicate event dropped, an owner decision recorded or a stand-down for the kill switch carry no context, model or cost, because no agent step ran.
- **G17. What a record keeps out is kept out by construction.** Only a recipe's own sources enter an agent's context; no separate check reads the `kept_out` field.

## A note to the owner

You stay in charge of anything that costs money or speaks in a new way: every message with a price, every new template and every pilot order waited for your yes, and each was checked again when it was sent. While the kill switch was on, nothing went out. On its own, the system researched companies, sent first messages from your approved template, followed up within your limits, answered with evidence and booked calls in your open slots. Before using it on real people, three things need your decision: connect a real model and read its first fifty messages yourself, confirm the pilot terms (G6), and replace the simulated market with a short list of real prospects who have agreed to hear from you.
