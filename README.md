# TRP2 Week 3: The Operator Agent

A small team of agents that sells two products for one owner over a four-week cycle, within the owner's rules, and shows its work in files. The four weeks run in a simulated market (virtual time, a few seconds of real time); nothing is sent to a real person.

## Where the evidence is

| Rubric line | Read | Backed by |
|---|---|---|
| Architecture | [ARCHITECTURE.md](ARCHITECTURE.md) | [registries/](registries/), [src/system.mjs](src/system.mjs) |
| Context architecture | [CONTEXT.md](CONTEXT.md) | [src/context.mjs](src/context.mjs), [the trace](traces/sales-week/trace.jsonl) |
| Memory and persistence | [ARCHITECTURE.md, "Persistence and resume"](ARCHITECTURE.md) | [memory/](memory/), [src/store.mjs](src/store.mjs), [market/faults.json](market/faults.json) |
| Validation and tests | [FAILURES.md](FAILURES.md), [RESULTS.md](RESULTS.md) | [evals/results/](evals/results/) |
| Control and truth | [AUTONOMY.md](AUTONOMY.md), [OFFER.md](OFFER.md), [RULES.md](RULES.md) | [src/policy.mjs](src/policy.mjs), [traces/sales-week/](traces/sales-week/) |
| Cost and claims | [RESULTS.md](RESULTS.md), [CLAIMS.md](CLAIMS.md) | [traces/sales-week/run.json](traces/sales-week/run.json) |

**Cost of the submitted week** (from RESULTS.md, "Cost"; estimated shadow prices, not money spent): conversation $0.2208 + lead $0.0631 + dreaming $0.0032 + outreach $0.0026 + research $0.0015 + pilot $0.0009 = **$0.2921**, against a limit of $5.00 a day.

**Claims and gaps:** CLAIMS.md lists 18 claims, each with the files behind it, and 17 known gaps. The largest: no language model was called (G1), the market is ours (G3), and the submitted week missed the goal with 4 of 6 calls (G7).

**Decisions for the owner** (CLAIMS.md, "A note to the owner"): before any real use, connect a real model and read its first fifty messages, confirm the pilot terms, and choose a short list of real prospects who have agreed to hear from you.

## What is here

| Path | What it holds |
|---|---|
| `registries/` | Owner, product and agent records, their JSON schemas, and two releases (v1 with the interim bugs, v2 fixed) |
| `market/` | The simulated market: 30 companies, 44 people, the owner's script, faults, and history from the interim world |
| `src/` | The system: registry, store, context assembly, policy check, reply reader, scripted model, skills, simulator, evals, report |
| `src/simhours/` | The Sim Hours endpoint (operator@1.0.0 over the relay; the Market Week world in `market.mjs`), a separate implementation (ARCHITECTURE.md, last section) |
| `traces/sales-week/` | The submitted week: every step, the mail sandbox, calendar, approvals, orders, end state |
| `memory/` | Memory at the end of each simulated week and at the end |
| `evals/results/` | pass^k results for v1 and v2 |
| `test/` | Unit checks (context, memory, ledger, reply reader) and the Sim Hours endpoint against a fake world, including 26 Market Week cases |
| `scripts/` | The Python scripts that generated `market/` and `registries/agents/` (rerunning them reproduces the same files) |
| `reviews/egm/` | An outside-eyes review of this repository and what was done about each finding |
| OFFER.md, RULES.md, RESULTS.md | Generated from the registries and the submitted week |
| ARCHITECTURE.md, CONTEXT.md, AUTONOMY.md, FAILURES.md, CLAIMS.md | Written by hand, with tables and trace references filled from the run |

## How to run

Needs Node 22 or newer. No packages to install.

```
node src/cli.mjs validate   # check every registry record against its schema
node src/cli.mjs week       # one four-week run (release v2, seed 1) into var/
node src/cli.mjs evals      # v1 and v2, three seeds each, into evals/results/
node src/cli.mjs all        # the submitted week, the evals, then regenerate the docs
npm test                    # unit checks and the Sim Hours endpoint against a fake world
```

`all` takes about two and a half minutes (most of it the goal over 40 seeds) and rewrites the committed files `traces/`, `memory/`, `evals/results/`, OFFER.md, RULES.md, RESULTS.md and the generated tables in FAILURES.md, AUTONOMY.md and CONTEXT.md. The runs are deterministic, so a clean checkout reproduces them byte for byte.

### Sim Hours

The endpoint runs on your own computer and connects out to the Sim Hours relay, so no public address is needed.

```
cp .env.example .env        # put the relay key from your Sim Hours endpoint in it
node src/simhours/operator.mjs
```

It logs every call it receives to `var/simhours/` (secrets redacted) so the real shapes of `start_session`, `deliver`, `status` and `stop` can be checked after a practice run. It keeps its sessions, including the world's door tokens, in `var/simhours/sessions.json`; delete that file after the run. It ran live in the graded Market Week runs on 26 Dec 2026; the logs stay on the computer that ran it (CLAIMS.md, G8).

## Framework and models

No agent framework. Plain Node.js (ES modules) with no dependencies. The model is a deterministic scripted provider (`src/model.mjs`) with three tiers (economy, standard, strong); no paid model is called (CLAIMS.md, G1).

## Credits

- The relay and MCP client pattern in `src/simhours/` follows our Week 1 repository, `b4ook/trp2-week1-routed-harness`, branch `friday-larkspur`, `friday/src/harness.mjs` and `friday/src/mcp.mjs`.
- The product evidence links to our Week 2 repository, `b4ook/trp2-week2-delivery-harness` at commit ffdbb33.
- The interim world (people, prices, the four failures) comes from our Week 3 interim submission.
- The review in `reviews/egm/` used the persona files of the Elephant-Goldfish Model (github.com/google/elephant-goldfish-model, Apache-2.0).
- Everything else in this repository was written for this week.
