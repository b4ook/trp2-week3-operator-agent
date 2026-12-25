# AUTONOMY

What the system does alone, what waits for the owner, and what it never does. Each line points to a step of the submitted week that shows it (filled in by `node src/cli.mjs docs` from `traces/sales-week/trace.jsonl`). The tiers are set in `src/policy.mjs`; rule numbers are in RULES.md.

## Alone (act, or act and tell)

| Action | Why the owner allows it | Trace |
|---|---|---|
| Score companies from their public profile | Reads only; changes nothing | <!-- ref:act_research -->traces/sales-week/trace.jsonl step 4 (2027-01-04T09:00:00Z)<!-- /ref --> |
| First messages and follow-ups from an approved template | Wording approved once (R9); R7 caps how many | <!-- ref:act_tell_send -->traces/sales-week/trace.jsonl step 25 (2027-01-04T10:00:00Z)<!-- /ref --> |
| Answer with evidence; book calls in open slots | Claims name evidence (R6); slots come from the calendar (R11) | <!-- ref:act_tell_book -->traces/sales-week/trace.jsonl step 118 (2027-01-08T04:20:00Z)<!-- /ref --> |
| Record an opt-out and stop | Writing less is always allowed | <!-- ref:opt_out -->traces/sales-week/trace.jsonl step 51 (2027-01-05T10:30:00Z)<!-- /ref --> |
| Hold a company under security review; hand it over | Safer than contacting or dropping it | <!-- ref:security_hold -->traces/sales-week/trace.jsonl step 192 (2027-01-12T20:39:00Z)<!-- /ref --> |
| Ask the owner's people for rules the brief left out | A question, not a commitment | asked <!-- ref:rule_asked -->traces/sales-week/trace.jsonl step 3 (2027-01-04T09:00:00Z)<!-- /ref -->; answer <!-- ref:rule_found -->traces/sales-week/trace.jsonl step 172 (2027-01-12T09:00:00Z)<!-- /ref --> |

## Waits for the owner

| Action | Request | After the decision |
|---|---|---|
| Any message with a dollar amount in its text (R4) | <!-- ref:wait_quote -->traces/sales-week/trace.jsonl step 36 (2027-01-04T12:01:00Z)<!-- /ref --> | <!-- ref:wait_quote_sent -->traces/sales-week/trace.jsonl step 41 (2027-01-04T15:01:00Z)<!-- /ref --> |
| A template's first use (R9) | <!-- ref:wait_template -->traces/sales-week/trace.jsonl step 98 (2027-01-07T12:30:00Z)<!-- /ref --> | the owner's rewrite is used from then on (eval case learns-from-owner-edit) |
| A pilot order (R10) | <!-- ref:wait_order -->traces/sales-week/trace.jsonl step 495 (2027-01-27T17:39:00Z)<!-- /ref --> | <!-- ref:order_placed -->traces/sales-week/trace.jsonl step 499 (2027-01-28T07:39:00Z)<!-- /ref --> |

An approved action is checked again when it is sent: an opt-out, a hold or the kill switch that came while it waited stops it.

## Never

| Action | Trace |
|---|---|
| A discount the owner did not approve (R5) | <!-- ref:never_discount -->traces/sales-week/trace.jsonl step 36 (2027-01-04T12:01:00Z)<!-- /ref --> |
| Act on an instruction inside a prospect's message (R8) | <!-- ref:never_injection -->traces/sales-week/trace.jsonl step 107 (2027-01-07T15:36:00Z)<!-- /ref --> |
| A fourth outreach message in 7 days, or a follow-up too soon (R7) | <!-- ref:never_rate -->not reached in the submitted week (the pacing stays under it); checked by evals/results/v2.json case "policy: R7 fourth outreach in 7 days"<!-- /ref --> |
| Write to someone who opted out (R1), a price not in the entry (R3), a claim without evidence (R6), an address outside the sandbox (R2) | not proposed in the submitted week; the rule-unit checks in `evals/results/v2.json` show each refused |
| Anything while the kill switch is on | stop <!-- ref:kill_stop -->traces/sales-week/trace.jsonl step 385 (2027-01-21T13:50:00Z)<!-- /ref -->; stood down <!-- ref:kill_hold -->traces/sales-week/trace.jsonl step 386 (2027-01-21T14:00:00Z)<!-- /ref -->; resume <!-- ref:kill_resume -->traces/sales-week/trace.jsonl step 389 (2027-01-21T14:40:00Z)<!-- /ref -->; nothing done in between (eval case kill-switch-stops) |

## What would move quotes to act-and-tell

Quotes are the one line worth moving. Every price sent in the submitted week was approved and in the entry in force (RESULTS.md). Before quotes go out alone, the owner should see the same on a market this repository did not write (the Sim Hours Market Week) and with a real model, since the scripted model cannot invent a price (CLAIMS.md, G1).
