# TRP2 Week 3: The Operator Agent

A small team of agents that sells two products for one owner over a four-week cycle, within the owner's rules, and shows its work in files.

## What is here

| Path | What it holds |
|---|---|
| `registries/` | Owner, product and agent records, their JSON schemas, and two releases (v1 with the interim bugs, v2 fixed) |
| `market/` | The simulated market: 30 companies, 44 people, the owner's script, faults, and history from the interim world |
| `src/` | The system: registry, store, context assembly, policy check, scripted model, skills, simulator, evals, report |
| `src/simhours/operator.mjs` | Connection to Sim Hours (operator@1.0.0 over the relay) |
| `traces/sales-week/` | The submitted run: every step, the mail sandbox, calendar, approvals, orders, end state |
| `memory/` | Memory at the end of each week and at the end |
| `evals/results/` | pass^k results for v1 and v2 |
| OFFER.md, RULES.md, RESULTS.md | Generated from the registries and the submitted run |
| ARCHITECTURE.md, CONTEXT.md, AUTONOMY.md, FAILURES.md, CLAIMS.md | Written by hand, with tables and trace references filled from the run |

## How to run

Needs Node 22 or newer. No packages to install.

```
node src/cli.mjs validate   # check every registry record against its schema
node src/cli.mjs week       # one four-week run (release v2, seed 1) into var/
node src/cli.mjs evals      # v1 and v2, three seeds each, into evals/results/
node src/cli.mjs all        # submitted run, evals, then regenerate the docs
```

`npm run all` does the same as the last line. A full `all` takes under a minute.

### Sim Hours

The operator endpoint runs on your own computer and connects out to the Sim Hours relay, so no public address is needed.

```
cp .env.example .env        # put the relay key from your Sim Hours endpoint in it
node src/simhours/operator.mjs
```

It logs every call it receives to `var/simhours/` so the real shapes of `start_session`, `deliver`, `status` and `stop` can be checked after a practice run.

## Framework and models

No agent framework. Plain Node.js (ES modules) with no dependencies. The model is a deterministic scripted provider (`src/model.mjs`) with three tiers (economy, standard, strong); no paid model is called. See CLAIMS.md, gap G1.

## Credits

- The relay and MCP client pattern in `src/simhours/` follows the one in our own Week 1 repository, `b4ook/trp2-week1-routed-harness`, branch `friday-larkspur`, `friday/src/harness.mjs` and `friday/src/mcp.mjs`.
- The product evidence links to our Week 2 repository, `b4ook/trp2-week2-delivery-harness` at commit ffdbb33.
- The interim world (people, prices, the four failures) comes from our Week 3 interim submission.
- Everything else in this repository was written for this week.
