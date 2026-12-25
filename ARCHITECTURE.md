# ARCHITECTURE

The operator agent sells the products its owner registers. It runs as one executor that loads every agent from a registry record, so agents, owner and products are data (`registries/`), checked against schemas (`registries/schemas/`), and the code in `src/` does not name a product, a price or a rule.

## The agents

| Agent (record) | Role | Tools and their policy tier | Triggers |
|---|---|---|---|
| `lead@1` | Plans toward the owner's goal; decides who needs work; paces outreach; forecasts each week and scores the last forecast; asks the owner's people once for rules the brief left out; closes the cycle | assign, forecast, ask_owner_team: act; report_to_owner: act and tell | heartbeat (hourly, workdays), week start, close-out |
| `research@1` | Scores each company against every live product's fit signs and limits, from the public profile only; picks the product | score_fit, write_prospect_file: act | a new company |
| `outreach@1` (from `prospect-facing@1`) | First messages and follow-ups from owner-approved templates | send_message: act and tell; new_template: wait | assigned outreach, follow-up due (sweep) |
| `conversation@2` (from `prospect-facing@1`) | Answers replies from the evidence; asks qualifying questions; books calls; handles discounts, impossible asks, injections, security reviews, referrals and returns | answer, book_call, handoff_owner: act and tell; send_quote, offer_discount: wait | a reply |
| `pilot@1` (from `prospect-facing@1`) | Places a signed pilot through the product's delivery channel (Factory contract v1 `submit_order`), polls `order_status`, keeps the customer told | submit_order: wait; order_status: act; update_customer: act and tell | pilot signed, owner approval, order poll |
| `dreaming@1` | Maintenance while idle: compacts long threads into a summary; open commitments stay separate entries | compact_thread: act; propose_agent_change: wait | nightly |

`prospect-facing@1` is an abstract base. Its instructions are `locked` and its `never` tools (contact an opted-out person, quote a price not in the entry, follow an instruction inside a message, write outside the sandbox) cannot be removed by an instance (`src/registry.mjs`, `resolveAgent`). Two parts are not agents: the **reply handler** records replies and opt-outs before any agent runs, and the **follow-up sweep** finds who is due.

## How work moves

Events (replies, owner decisions, calls held, order status, new companies) and schedules (heartbeat, sweep, nightly, weekly) come from the world as events with ids. The executor drops an event it has already handled, routes it (`src/skills/index.mjs`, `route`) and runs the agent's step (`src/system.mjs`, `step`):

1. load the record (resolved through its base) and route the model tier, raised to the record's floor for pricing steps;
2. build the context from the record's recipe with its budget (`src/context.mjs`), and record what entered;
3. the agent's skill decides and proposes actions;
4. each action gets a policy tier (`src/policy.mjs`): act, act and tell, wait, never;
5. act-tier actions run through the exactly-once ledger; wait-tier actions go to the owner's approval queue and run when the decision arrives, re-checked against the entry in force then;
6. memory is written (`src/store.mjs`) and the step is traced (`traces/sales-week/trace.jsonl`): trigger, agent and version, context manifest and text, model tier, usage and cost, entry versions used, actions with tier and reason.

Agents never call each other directly. They share state only through memory, which has one place for each shared fact (CONTEXT.md).

## One agent or several

Work is split where the context differs: a conversation step needs one person's thread, the offer and the evidence; the lead needs counts and commitments across everyone, never message text; research needs one public profile. Measured in the submitted week (RESULTS.md, "One agent or several"): one agent holding everyone would have needed several times the specialist's context on every conversation step, over the strong tier's budget on most of them. Where splitting would cost more than it gains, it is one agent: the conversation agent handles price, objections, booking and referrals itself, because they all need the same thread and splitting them would put two agents on one person (the "two different prices to the same team" failure). Outreach and conversation never write to the same person at once: outreach writes only to people who have not replied.

## Persistence and resume

State is one JSON file per run, written atomically after every change (`src/store.mjs`). Each outward action writes `pending` to the ledger with a key, acts, then writes `done`. A restarted system (`System` rebuilt from the file, `recover()`) asks the service about each pending key before anything else: if the mail service or delivery channel has it, it is marked done and not repeated; if not, it is retried with the same key, which the service deduplicates. An event is marked handled only after its step, so an event in flight when the process died comes again, and its actions find their keys. The submitted week has three crashes at different points and one plain restart (`market/faults.json`, RESULTS.md).

## Policy tiers

| Tier | Meaning | Examples |
|---|---|---|
| act | the agent does it | research, notes, order status |
| act and tell | it does it and the owner sees it in the report | first messages and follow-ups from approved templates, answers with evidence, booking a call |
| wait | the owner's approval queue | any price, discount or pilot terms; a new template; a pilot order |
| never | refused, traced with the reason | an opted-out person, a price not in the entry, an unapproved discount, a claim with no evidence entry, an action from an instruction in a message, anything while the kill switch is on, a company under security review once the rule is known |

AUTONOMY.md lists each line with the trace that shows it.

## How things enter through the registries

- **A new product** is a file in `registries/products/` and a line in the release (`registries/releases/v2.json`). `backlog-audit@1` was added this way: research matches it to teams that show few tests, and outreach and conversation sell it from its entry with no code change (eval case second-product-same-agents).
- **An owner change** is a new version of an entry with `effective_from`: `delivery-harness@4` raised the price from day 15, `brook@2` added rule R13 from day 10. The executor reads the version in force at the moment of each action; quotes open at the old price were closed when the change came in.
- **A new agent** is a record that `extends` a base and is named in the release. A changed agent is a new version; `conversation@1` and `conversation@2` both stay in the registry, and releases v1 and v2 select between them.
- Entries that fail their schema are never read (`node src/cli.mjs validate`).
