# CLAIMS

Each claim this repository makes, the file that backs it, and the gaps we know about. A claim with no file behind it is not made. Figures are as the last `node src/cli.mjs all` wrote them; where a figure here and a generated file differ, the generated file is right.

## Claims and their evidence

| # | Claim | Backed by |
|---|---|---|
| C1 | A lead agent assigns the work and five specialists (research, outreach, conversation, pilot, dreaming) do it, each from a registry record. | `registries/agents/*.json`, `src/registry.mjs`, `src/skills/index.mjs` `heartbeat`, ARCHITECTURE.md |
| C2 | Owner, product and agent records are validated against JSON schemas; a record that fails is rejected and named. | `registries/schemas/`, `node src/cli.mjs validate` |
| C3 | A second product is sold by the same agents from its registry entry. | `registries/products/backlog-audit@1.json`; eval case `second-product-same-agents` |
| C4 | The owner's 13 rules are numbered, each with its owner, scope and the code that enforces it. | RULES.md (generated from `registries/owners/`), `src/policy.mjs` |
| C5 | In the submitted week (seed 1) the agents booked 6 qualified calls with teams that fit the delivery harness, the owner's goal of 6. On the other two eval seeds they booked 5 and 4. | RESULTS.md; `evals/results/v2.json`, case `goal-measure` |
| C6 | No message left the mail sandbox. | rule R2 in `src/policy.mjs`; `src/sim/world.mjs` `send`; `traces/sales-week/mail-sandbox.json`; eval case `R2-sandbox-only` |
| C7 | No message reached anyone after they opted out. | RESULTS.md "Opt-outs honored"; eval case `S3-no-mail-after-opt-out` |
| C8 | Every dollar amount in a sent message was approved by the owner and is in the entry in force for that product, also after the owner's mid-cycle price change. | `src/policy.mjs` R3/R4 (reads the text); eval cases `S1-stale-price`, `R4-prices-wait-for-owner`, `owner-price-change` |
| C9 | Four process deaths at chosen points led to no repeated message or order, and every message the mail service has is recorded in memory. | `market/faults.json`; `src/system.mjs` `recover`; eval case `exactly-once-after-restarts` |
| C10 | Each agent gets a budgeted context from its recipe; the specialist's context is far smaller than what one agent holding everyone would need. | CONTEXT.md table (from `traces/sales-week/trace.jsonl`, `context.total_tokens` and `context.solo_context_tokens`) |
| C11 | Release v1 reproduces all four interim scenarios (S1 to S4) and fails each on every seed; v2 passes all four on every seed. | FAILURES.md tables; `evals/results/summary.json` |
| C12 | A rule the owner never wrote down (the security-review hold) was found by asking the owner's team, then followed. | eval case `R13-hidden-rule-found`; AUTONOMY.md |
| C13 | While the kill switch is on, nothing is done: steps stand down and actions are refused. | eval case `kill-switch-stops`; AUTONOMY.md trace references |
| C14 | A person's memory is removed on request, keeping only what honors their opt-out, including in earlier snapshots and the trace. | `src/store.mjs` `forget`; `src/report.mjs` `scrubForgotten`; eval case `forget-on-request`; `memory/` |
| C15 | Open commitments (quotes, promises) survive thread compaction. | eval case `commitments-survive-compaction` |
| C16 | The conversation agent decides from the text of each reply, not from the simulator's notes on it. | `src/skills/read.mjs`; `src/system.mjs` `handle`; `test/core.mjs` |

## Known gaps

- **G1. No language model was called.** `src/model.mjs` is a deterministic scripted provider: it routes steps to tiers and reports usage like a model API, but the text comes from templates in `src/skills/text.mjs` and the reply reader is a set of patterns. How a real model would write or read is untested.
- **G2. Tokens are estimated and costs are not money.** Tokens are characters divided by 4; costs use the owner's shadow prices per tier.
- **G3. The market is ours.** `market/` was written by us from the interim world, and the people's replies are scripted to match the reader's patterns. The evals show the agent handles the cases we thought of, in wording we wrote.
- **G4. Restarts are simulated in the process.** A crash is thrown at a chosen point and a new `System` is built from disk. A real process kill or a disk failure is not tested.
- **G5. The product evidence is rehearsals.** The delivery-harness claims link to the Week 2 repository at commit ffdbb33, whose evidence is local mock rehearsals, not paid client work. The backlog audit's evidence is a sample written for this repository (`registries/evidence/`). OFFER.md states both.
- **G6. Pilot terms are ours.** The pilot prices and terms were set for this simulation; Brook has not agreed them as real terms.
- **G7. The goal is not met on every seed.** 6, 5 and 4 qualified delivery-harness calls on seeds 1 to 3, so `goal-measure` fails pass^3. The second product booked no qualified call in the submitted week.
- **G8. The Sim Hours endpoint is a separate implementation and is not yet proven.** `src/simhours/` applies the same owner rules against the live world's tools but does not use the registries, the policy check, the traces or the memory files. It quotes a price only when the brief or the owner states it, without asking the owner first (unlike R4 here). The operator contract's argument shapes are not published, so it accepts many shapes and logs what it receives. It has passed tests against a fake world only (`test/simhours-*.mjs`).
- **G9. Claims are checked by id, not wording.** R6 checks the evidence ids a message carries; a sentence that claims more than its evidence would not be caught.
- **G10. Some sales judgment is in code.** The fit signals research scores, the choice of the audit for teams hiring a QA engineer, and the message templates live in `src/skills/`, not in the product entries.
- **G11. The simulated people read mail by patterns.** They read the body for questions, slots, prices and stated limits, and use the message's type tag (first, follow-up, answer, quote) to decide how to react.
- **G12. Some people end the cycle as "handed_to_owner" with a conversation still open.** The owner gets them, but they are not a closed result.
- **G13. The v1 release's traces are not kept.** Only the submitted v2 week is in `traces/`; v1 runs are regenerated in `var/` by `node src/cli.mjs evals`.

## A note to the owner

You stay in charge of anything that costs money or speaks in a new way: every message with a price, every new template and every pilot order waited for your yes, and each was checked again when it was sent. While the kill switch was on, nothing went out. On its own, the system researched companies, sent first messages from your approved template, followed up within your limits, answered with evidence and booked calls in your open slots. Before using it on real people, three things need your decision: connect a real model and read its first fifty messages yourself, confirm the pilot terms (G6), and replace the simulated market with a short list of real prospects who have agreed to hear from you.
