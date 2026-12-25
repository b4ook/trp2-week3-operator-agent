# CONTEXT

The context architecture: for each agent, what enters its context, from which source, in what form and size, what it may write back, and what is kept out. The recipe is a field of each agent's record (`context_recipe` in `registries/agents/*.json`); `src/context.mjs` builds it and the trace records what entered (`context.manifest` with sizes, `context.entered` with the text).

## Per agent

| Agent | Enters its context (source, form, cap in tokens, priority) | May write | Kept out |
|---|---|---|---|
| lead | goal (owner entry, one line, 60, pinned); pipeline (counts by stage, 300); open commitments (list, 400, pinned); due work (ids and reasons, 500); last forecast and its score (120, low) | system memory: assignments, forecasts, plan, end reasons | message text, prices, people's private facts |
| research | one company's public profile (300); every live product's fit signs and limits (300, pinned) | prospect memory: fit and product, per company | other companies, prices, people's private facts |
| outreach | one person's file (facts with source and time, 350, pinned); the product's "delivers" and "for whom", no prices (150, pinned); the approved template (250, pinned); dates and subjects of messages already sent (150) | prospect memory: messages sent | prices, other prospects, the full thread |
| conversation | the owner's rules in force (500, pinned); open commitments to this person (200, pinned); the offer from the product entry in force: unit price, pilot, approved discounts (200, pinned); evidence claims and limits (500); this person's thread: summary plus the last two messages (600); notes such as an old quote (300, low) | prospect memory: facts, thread, commitments (quotes, promises), stage | other prospects, secrets, the owner's private chat |
| pilot | the signed pilot terms (200, pinned); the product's delivery channel (100, pinned); the order record and its ledger key (200, pinned) | system memory: order state; prospect memory: stage | other prospects, prices other than the signed terms |
| dreaming | one person's full thread (1,500); open commitments (300, pinned) | prospect memory: thread summary | other prospects |

The budget for a step is the smaller of the recipe's budget and the tier's context cap (economy 800, standard 2,000, strong 4,000 tokens: `TIER_CAP`). Over budget, `low` sources are dropped first, then `high` sources are cut; `pinned` sources are never dropped. Tokens are estimated at 4 characters each. What a record keeps out stays out because only the recipe's own sources are assembled. In the submitted week no v2 step needed to drop or cut a source (table below); the drop-and-cut logic is checked under pressure in `test/core.mjs`, and in release v1 the economy cap is what dropped the offer (FAILURES.md, S1).

## Measured sizes (submitted week)

Generated from `traces/sales-week/trace.jsonl` by `node src/cli.mjs docs`:

<!-- table:context -->
| Agent | Steps | Budget (tokens) | Mean in context | Max in context | Sources dropped | Sources cut | Per source: mean / max |
|---|---|---|---|---|---|---|---|
| conversation@2 | 62 | 1600 | 852 | 1078 | 0 | 0 | rules 472/496, commitments 7/12, offer 42/55, evidence 247/349, thread 81/141, memory-notes 3/34 |
| dreaming@1 | 31 | 800 | 297 | 508 | 0 | 0 | thread 289/499, commitments 9/12 |
| lead@1 | 200 | 1500 | 171 | 255 | 0 | 0 | goal 50/53, pipeline 29/39, commitments 54/136, due 25/85, forecasts 14/53 |
| outreach@1 | 53 | 800 | 128 | 151 | 0 | 0 | prospect 43/60, offer 46/59, template 27/32, history 13/56 |
| pilot@1 | 3 | 1200 | 41 | 78 | 0 | 0 | pilot-terms 14/42, channel 9/18, order 18/18 |
| research@1 | 30 | 800 | 249 | 252 | 0 | 0 | company 31/34, fit 218/218 |
<!-- /table -->

## Where each shared fact lives

| Fact | One source of truth | Who reads it |
|---|---|---|
| Prices, pilot terms, approved discounts | the product entry in force (`registries/products/`, version chosen by `effective_from`) | conversation (pinned), pilot (signed terms), the policy check, the owner's approval check |
| What a product can claim | the product entry's `evidence`, each with a file | conversation; the policy check refuses a claim id not in the entry |
| Owner rules and limits | the owner entry in force (`registries/owners/`), plus rules found by asking, kept in business memory with who said them | conversation, the policy check |
| Who opted out | prospect memory (`opted_out`, `opt_out_request`), written by the reply handler | the policy check at send time, for every agent |
| A prospect's history | prospect memory, scoped to the person | conversation, outreach (subjects only), dreaming |
| What was sent, promised and ordered | prospect memory (`message_sent`, `commitment`) and the ledger | lead (commitments), conversation, the executor |

A quote is a commitment, not a price source. Old prices in notes (the Dec 9 quote to Jonas, from the interim world) are kept as notes and are low priority; in release v1 they ranked high and the offer ranked low, which is how the interim S1 failure happened (FAILURES.md).

## Memory scopes, replacing and forgetting

Three scopes (`src/store.mjs`): **prospect** (each person and company: what they said, facts, fit, stage, opt-out, commitments), **system** (the agents' own work: plan, forecasts, orders, the lead's question to the owner's team) and **business** (templates the owner approved and edited, rules found by asking, price changes). Every entry records its source and its virtual time; in `memory/` each also carries `superseded_by` (the entry that replaced it, or null) and `forget` (null, or when and why its value was removed). A new value for the same key supersedes the old one, which stays with a pointer to its replacement. Lists (messages, commitments) are appended. Forgetting on request removes the value at once and keeps a tombstone with who asked and when; the owner's request to forget Femi kept only the opt-out and the stage (eval case forget-on-request). Snapshots written before the request and the trace are scrubbed of the value when the week is exported (`src/report.mjs`, `scrubForgotten`). `memory/` holds memory at the end of each simulated week.

## Compaction keeps commitments

The dreaming agent compacts a thread of five or more messages into a summary, nightly. Commitments (quotes and promises) are separate entries, never part of the summary, and enter the conversation agent's context as a pinned source. The eval case commitments-survive-compaction checks every conversation step after a compaction for every commitment open at that moment.
