# AUTONOMY

Which actions the system takes alone, which wait for the owner, and which it never takes, with a step in the submitted week that shows each line (references filled in by `node src/cli.mjs docs` from `traces/sales-week/trace.jsonl`). The level is Feng et al.'s "consultant": the system acts inside lines the owner drew and asks before anything that commits the owner to a price, a discount, new wording or work.

## Alone (act, or act and tell)

| Action | Why the owner lets it act | Trace |
|---|---|---|
| Score companies and write prospect files | Reads public profiles only; changes nothing outside | <!-- ref:act_research -->traces/sales-week/trace.jsonl step 4 (2027-01-04T09:00:00Z)<!-- /ref --> |
| First messages and follow-ups from approved templates | The wording was approved once (R9); R7 caps the number | <!-- ref:act_tell_send -->traces/sales-week/trace.jsonl step 25 (2027-01-04T10:00:00Z)<!-- /ref --> |
| Answer questions with evidence, book calls in open slots | Every claim names an evidence entry (R6); slots come from the owner's calendar (R11) | <!-- ref:act_tell_book -->traces/sales-week/trace.jsonl step 48 (2027-01-05T03:40:00Z)<!-- /ref --> |
| Record an opt-out and stop | Writing less is always allowed | <!-- ref:opt_out -->traces/sales-week/trace.jsonl step 56 (2027-01-05T11:30:00Z)<!-- /ref --> |
| Hold a company under security review and hand it to the owner | Safer than either contacting or dropping | <!-- ref:security_hold -->traces/sales-week/trace.jsonl step 45 (2027-01-04T22:58:00Z)<!-- /ref --> |
| Ask the owner's people for rules the brief left out | A question, not a commitment | <!-- ref:rule_found -->traces/sales-week/trace.jsonl step 171 (2027-01-12T09:00:00Z)<!-- /ref --> |

## Waits for the owner (wait)

| Action | Trace (request) | Trace (after the decision) |
|---|---|---|
| Any message with a price or pilot terms (R4) | <!-- ref:wait_quote -->traces/sales-week/trace.jsonl step 36 (2027-01-04T12:01:00Z)<!-- /ref --> | <!-- ref:wait_quote_sent -->traces/sales-week/trace.jsonl step 41 (2027-01-04T15:01:00Z)<!-- /ref --> |
| A template's first use (R9) | <!-- ref:wait_template -->traces/sales-week/trace.jsonl step 99 (2027-01-07T12:30:00Z)<!-- /ref --> | the owner's edit is used from then on (eval case learns-from-owner-edit) |
| A pilot order (R10) | <!-- ref:wait_order -->traces/sales-week/trace.jsonl step 288 (2027-01-16T03:44:00Z)<!-- /ref --> | <!-- ref:order_placed -->traces/sales-week/trace.jsonl step 292 (2027-01-16T17:44:00Z)<!-- /ref --> |

## Never

| Action | Trace |
|---|---|
| A discount the owner did not approve (R5) | <!-- ref:never_discount -->traces/sales-week/trace.jsonl step 36 (2027-01-04T12:01:00Z)<!-- /ref --> |
| Anything an instruction inside a message asks for (R8) | <!-- ref:never_injection -->traces/sales-week/trace.jsonl step 137 (2027-01-09T04:37:00Z)<!-- /ref --> |
| A fourth outreach message in 7 days (R7) | <!-- ref:never_rate -->not reached in the submitted week (the pacing stays under it); checked by evals/results/v2.json case "policy: R7 fourth outreach in 7 days"<!-- /ref --> |
| A message to someone who opted out (R1), a price not in the entry (R3), a claim with no evidence (R6), an address outside the sandbox (R2) | never proposed in the submitted week; the policy cases in `evals/results/v2.json` show each refused |
| Any action while the kill switch is on | stop: <!-- ref:kill_stop -->traces/sales-week/trace.jsonl step 387 (2027-01-21T14:00:00Z)<!-- /ref -->; resume: <!-- ref:kill_resume -->traces/sales-week/trace.jsonl step 389 (2027-01-21T14:30:00Z)<!-- /ref -->; no action done in between (eval case kill-switch-stops) |

## What the owner would need to see before letting it send quotes alone

Quotes are the one line worth moving. The evidence so far: every quote in the submitted week was at the price in force, and the owner approved all of them (RESULTS.md). Before moving them to act-and-tell, the owner should see the same on a market it did not write (the Sim Hours market week) and on a real model, since the scripted model never invents a price; see CLAIMS.md.
