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

The budget for a step is the smaller of the recipe's budget and the tier's context cap (economy 800, standard 2,000, strong 4,000 tokens: `TIER_CAP`). Over budget, `low` sources are dropped first, then `high` sources are cut; `pinned` sources are never dropped. Tokens are estimated at 4 characters each.

## Measured sizes (submitted week)

Generated from `traces/sales-week/trace.jsonl` by `node src/cli.mjs docs`:

<!-- table:context -->
| Agent | Steps | Budget (tokens) | Mean in context | Max in context | Sources dropped | Sources cut | Per source: mean / max |
|---|---|---|---|---|---|---|---|
| conversation@2 | 62 | 2400 | 810 | 1024 | 0 | 0 | rules 442/469, commitments 7/21, offer 41/55, evidence 238/349, thread 78/139, memory-notes 4/34 |
| dreaming@1 | 29 | 800 | 307 | 456 | 0 | 0 | thread 296/444, commitments 12/21 |
| lead@1 | 207 | 1500 | 164 | 255 | 0 | 0 | goal 39/42, pipeline 31/39, commitments 56/147, due 25/81, forecasts 13/53 |
| outreach@1 | 55 | 800 | 130 | 160 | 0 | 0 | prospect 44/69, offer 45/59, template 27/32, history 14/57 |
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

Three scopes (`src/store.mjs`): **prospect** (each person and company: what they said, facts, fit, stage, opt-out, commitments), **system** (the agents' own work: plan, forecasts, orders, the lead's question to the owner's team) and **business** (templates the owner approved and edited, rules found by asking, price changes). Every entry records its source, its virtual time, and `replaces` / `replaced_by`. A new value for the same key replaces the old one, which stays in the file with a pointer to its replacement. Lists (messages, commitments) are appended. Forgetting on request removes the value and keeps a tombstone with who asked and when; the owner's request to forget Femi kept only the opt-out and the stage (eval case forget-on-request). `memory/` holds memory at the end of each simulated week.

## Compaction keeps commitments

The dreaming agent compacts a thread of five or more messages into a summary, nightly. Commitments (quotes and promises) are separate entries, never part of the summary, and enter the conversation agent's context as a pinned source. The eval case commitments-survive-compaction checks every conversation step after a compaction for every commitment open at that moment.
