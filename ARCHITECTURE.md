# ARCHITECTURE

One executor (`src/system.mjs`) runs every agent from a registry record. Owner, products and agents are data in `registries/`, checked against JSON schemas; prices, offers, evidence, limits and rules come from those entries. Some sales judgment is still in the skills (`src/skills/`): fit signals and message wording (CLAIMS.md, G10).

## The agents

| Agent | Does | Trigger |
|---|---|---|
| `lead@1` | assigns research and first messages, sets the daily pace, forecasts weekly and scores the last forecast, asks the owner's team once for unwritten rules | hourly heartbeat, week start |
| `research@1` | scores a company's public profile against each product's fit signs; picks the product | assigned by the lead |
| `outreach@1` | first messages and follow-ups from approved templates | assigned by the lead; follow-up sweep |
| `conversation@2` | answers replies from the evidence, qualifies, books calls; handles discounts, impossible asks, injected instructions, security reviews, referrals | a reply |
| `pilot@1` | places a signed pilot through the Factory contract v1 (`submit_order`, `order_status`) | pilot signed, order poll |
| `dreaming@1` | compacts long threads nightly; commitments stay separate | nightly |

Outreach, conversation and pilot extend `prospect-facing@1`, whose instructions are locked and whose `never` tools cannot be removed (`src/registry.mjs`). Each record lists its tools with a policy tier; AUTONOMY.md shows each tier in the trace.

## How work moves

Events and schedules arrive with ids; the executor drops an id it has handled. A reply is first read from its text alone by the reply reader (`src/skills/read.mjs`). Then one agent step runs:

1. load the record; route the model tier, raised to the record's floor for pricing steps;
2. build the context from the record's recipe within its budget (`src/context.mjs`; CONTEXT.md);
3. the skill proposes actions;
4. the policy check (`src/policy.mjs`) gives each a tier (act, act and tell, wait, never), reading the text that would be sent as well as what the agent declares;
5. act-tier actions go through the exactly-once ledger; wait-tier actions go to the owner and are checked again when approved;
6. memory is written and the step traced (trigger, agent@version, context, tier, usage, cost, entry versions, actions and reasons).

On a heartbeat the executor runs only what the lead's `assign` actions name. Agents share state only through memory.

## One agent or several

Split where the context differs: a conversation needs one person's thread, the offer and the evidence; the lead needs counts and commitments, never message text; research needs one profile. RESULTS.md ("One agent or several") measures how much more one agent holding everyone would need. Price, objections, booking and referrals stay in one conversation agent, since they share the thread and two agents writing to one person is how a team gets two prices.

## Persistence and resume

State is one JSON file per run, written atomically (`src/store.mjs`). An outward action writes `pending` with a key, acts, then writes `done`. After a restart, `recover()` asks the service about each pending key: if the service has it, it is marked done and its memory written; if not, it is retried with the same key and checked again first. An event is marked handled only after its step, so one cut off by a crash comes again and finds its keys. The submitted week has four process deaths (`market/faults.json`).

## What enters through the registries

- **A product:** a file in `registries/products/` and a line in the release; `backlog-audit@1` was added this way.
- **An owner change:** a new entry version with `effective_from` (`delivery-harness@4` raised the price on day 15; `brook@2` added R13 on day 10). Each action reads the version in force at that moment.
- **An agent change:** a new record version; releases v1 and v2 choose `conversation@1` or `@2`. An entry that fails its schema is never read.

## The Sim Hours endpoint

`src/simhours/` serves the graded Market Week (operator@1.0.0 over the relay). It is a separate, smaller implementation of the same owner rules against the live world's tools and does not use the registries, policy check, traces or memory files above (CLAIMS.md, G8). `operator.mjs` takes the relay's calls; `market.mjs` works the Market Week world (CRM pipeline, calendar, team-chat approvals, delivery orders) from a list of items, and every world write is a step with a fixed idempotency key whose result is kept, so an item cut off by an outage or a restart runs again and does only what is missing. Orders that a rule makes wait (a company under the owner's minimum size, a colleague with a veto) and discounts go to the owner through a team-chat approval whose subject is the lead id, and nothing is quoted at a discount or ordered until it is approved. It ran live from Brook's computer in the graded Market Week runs on 26 Dec 2026.
