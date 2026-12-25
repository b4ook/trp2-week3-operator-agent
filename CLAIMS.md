# CLAIMS

Each claim this repository makes, the file that backs it, and the gaps we know about. A claim with no file is not made.

## Claims and their evidence

| # | Claim | Backed by |
|---|---|---|
| C1 | A lead agent and five specialists (research, outreach, conversation, pilot, dreaming) do the sales work, each from a record in a registry. | `registries/agents/*.json`, `src/registry.mjs`, ARCHITECTURE.md |
| C2 | Owner, product and agent records are validated against JSON schemas before a run; a record that fails is rejected and named. | `registries/schemas/`, `node src/cli.mjs validate` |
| C3 | Two products are sold by the same agents with no code change. | `registries/products/delivery-harness@3.json`, `backlog-audit@1.json`; eval case `second-product-same-agents` in `evals/results/v2.json` |
| C4 | The owner's rules are numbered, each with its owner and scope, and every rule is checked by code, an eval case, or both. | RULES.md (generated), `src/policy.mjs`, `evals/results/v2.json` |
| C5 | The submitted four-week run booked 8 qualified calls against a goal of 6. | RESULTS.md, `traces/sales-week/run.json`, `traces/sales-week/market-end.json` |
| C6 | No message left the mail sandbox; every address is `*.sandbox.invalid`. | rule R2 in `src/policy.mjs`; `traces/sales-week/mail-sandbox.json`; eval case `R2` |
| C7 | Every opt-out was honored: 0 messages after any opt-out in the submitted run. | RESULTS.md "Opt-outs honored"; eval case `S3-no-mail-after-opt-out` |
| C8 | Every price sent was approved by the owner and matched the product entry in force at send time, including after the owner's mid-run price change. | eval cases `S1-stale-price`, `R4`, `owner-price-change`; `traces/sales-week/calendar-approvals-orders.json` |
| C9 | Four process deaths at chosen points led to 0 repeated messages or orders; in-flight actions were reconciled with the service by idempotency key. | `market/faults.json`, `src/store.mjs`, `System.recover` in `src/system.mjs`; eval case `exactly-once-after-restarts` |
| C10 | Each agent sees a budgeted context; the conversation agent's measured context stays far below what one agent holding everything would need. | CONTEXT.md table (generated from `traces/sales-week/trace.jsonl`, fields `context.total_tokens` and `context.solo_context_tokens`) |
| C11 | The v1 release reproduces the four interim failures and v2 fixes them: v1 passes 28 of 35 cases at pass^3, v2 passes 34 of 35. | FAILURES.md, `evals/results/summary.json`, `registries/releases/` |
| C12 | A rule the owner never wrote down (security review hold) was found by asking the owner's team, and then followed. | eval case `R13-hidden-rule-found`; AUTONOMY.md trace reference |
| C13 | The kill switch stops every outbound action at once, and work resumes cleanly. | eval case `kill-switch-stops`; AUTONOMY.md trace references |
| C14 | A person's memory is removed on request, keeping only what is needed to honor their opt-out. | `Store.forget` in `src/store.mjs`; eval case `forget-on-request`; `memory/final.json` |
| C15 | Commitments (open quotes, promised calls) survive memory compaction. | `src/skills/index.mjs` `dreaming`; eval case `commitments-survive-compaction` |

The figures in C11 are as the last `node src/cli.mjs all` produced them; `evals/results/summary.json` is the source if they differ.

## Known gaps

- **G1. No language model was called.** `src/model.mjs` is a deterministic scripted provider. It routes steps to tiers, returns usage in the Responses API shape and prices it with the owner's shadow prices, but the text is written by templates in `src/skills/text.mjs`. The architecture is model-ready; quality of real model writing is untested.
- **G2. Tokens are estimated, costs are not money.** Token counts are characters divided by 4. Costs are shadow prices per tier set in `src/model.mjs`, so the cost figures show relative size, not a bill.
- **G3. The market is ours and converts easily.** `market/` was written by us from the interim world. 8 qualified calls from 44 people is far above what real outbound gets. The misbehaviors are scripted, so the evals show the agent handles the cases we thought of.
- **G4. Restarts are simulated in process.** Crashes are thrown at chosen points and a new `System` is built from disk. A real process kill, disk failure or two machines are not tested.
- **G5. The product evidence is rehearsals.** The delivery-harness claims link to the Week 2 repository at commit ffdbb33, whose evidence is local mock rehearsals, not paid client work. The offer says so (OFFER.md, limits).
- **G6. Pilot terms are ours.** The $1,800 pilot and its terms were set for this simulation; the owner (Brook) has not agreed to them as real terms.
- **G7. Goal measure is not stable across seeds.** The qualified-call goal passes on seed 1 and 2 and fails on seed 3 (4 calls), so the goal case fails pass^3. See `evals/results/v2.json`, case `goal-measure`.
- **G8. The Sim Hours connection is not yet proven.** `src/simhours/operator.mjs` speaks the operator@1.0.0 contract over the relay, but the contract's argument shapes are not published, so the adapter logs every call it receives and maps the fields it can recognize. Until a practice run passes, nothing here claims a Market Week score.
- **G9. Some people end as "handed_to_owner" with a conversation still open** at the end of the cycle; the owner gets them, but they are not a closed result.

## A note to the owner

The system is built so you stay in charge of anything that costs money or speaks in a new way: every quote, every new message template and every pilot order waited for your yes in the run, and the kill switch stopped everything within the same minute. What it does on its own is research, first messages from an approved template, follow-ups within your limits, and booking calls in your open slots. Before using it on real people, three things need your decision: connect a real model and read its first fifty messages yourself, confirm the pilot terms in G6, and replace the simulated market with a short list of real prospects who have agreed to hear from you.
