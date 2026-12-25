# OFFER

Generated from the product registry by `node src/cli.mjs docs` (src/report.mjs). Do not edit by hand: change the entry in `registries/products/` and regenerate. The agents read the entries, never this file, so the two cannot disagree.

## Backlog fit audit (`backlog-audit@1`, live)

**What it delivers.** Brook reads up to 50 of a team's open tickets and returns a short report: which tickets the harness could take, which need a person, and why.

**For whom.** Teams that want to know what share of their backlog could be automated before any pilot. Signs of a fit: unsure what to automate; large backlog; wants a report first.

**Price.** $300 per audit. Approved discounts: none.

**What it can show, and the file behind each claim.**

| Claim id | Claim | Evidence | Measured | Strength |
|---|---|---|---|---|
| audit-sample | The audit is a written report in the format of the sample, done by Brook in about two working days. | [backlog-audit-sample.md](registries/evidence/backlog-audit-sample.md) | 2027-01-04 | owner-statement |

**What it does not do.**

- The audit changes no code and gives no estimate for a pilot price.
- It covers at most 50 tickets.

**Delivery channel.** owner-calendar (owner_task). Capacity: 2 at a time.

**Lineage.** v1 (Brook, 2027-01-04): Second product, registered to show a new product is a new entry and not new code.

## Verified delivery harness (Week 2), sold as a service (`delivery-harness@3`, live)

**What it delivers.** Small, well-specified backlog tickets turned into verified, released changes. You pay a fixed price per change you accept.

**For whom.** Software teams of 5 to 40 engineers with a backlog of small, well-specified tickets and a test suite. Signs of a fit: backlog of small tickets; has automated tests; web app; 5-40 engineers; wants a fixed price per change.

**Price.** $450 per accepted change. Pilot: $1800. Up to 4 accepted changes over 2 weeks, chosen with the team; paid on acceptance. Approved discounts: 10% when The team commits in writing to 20 or more changes..

**What it can show, and the file behind each claim.**

| Claim id | Claim | Evidence | Measured | Strength |
|---|---|---|---|---|
| gate-before-release | A change goes live only after the examiner checks pass, and the checks run outside the builder's reach. | [pipeline.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/src/pipeline.ts) | 2026-12-21 | tested-locally |
| money-checks-3x | Checks on anything that moves money run 3 times from a fresh world before a release. | [run-checks.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/checks/run-checks.ts) | 2026-12-21 | tested-locally |
| planted-bugs | In a planted-bug test the checks caught 10 of 10 bugs (6 of 10 before four cases were added). | [mutations.json](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/gate/mutations.json) | 2026-12-21 | tested-locally |
| release-ledger | Every stage is recorded, and every release commit matches a recorded build step. | [RELEASES.md](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/RELEASES.md) | 2026-12-21 | tested-locally |
| no-downtime-change | A change order goes live with a blue-green switch, without stopping traffic. | [deploy.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/src/deploy.ts) | 2026-12-21 | tested-locally |
| repeat-safe | A repeated request gets its first answer back and changes nothing. | [frontdoor.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/src/frontdoor.ts) | 2026-12-21 | tested-locally |
| practice-case-time | On its practice case an accepted change took about 2.5 seconds of harness time. | [RESULTS.md](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/RESULTS.md) | 2026-12-21 | tested-locally |

**What it does not do.**

- It has been tested on one practice case (a refund desk) in local rehearsals, not on a customer's codebase.
- Its build step adapts a template; no coding model writes product code yet, so a new kind of app needs work from Brook first.
- It has not been tested on Laravel, Rails, Django, .NET, mobile apps or a team's existing CI.
- It does not do infrastructure migrations, database migrations on live data or security reviews.
- It makes no turnaround guarantee: timing on a real team's backlog has not been measured.
- It runs one pilot at a time.

**Delivery channel.** factory-contract-v1 (submit_order, order_status). Capacity: 1 at a time.

**Lineage.** v3 (Brook, 2026-12-14): Prices set after Dec 14: $450 per change, $1,800 pilot.

## Verified delivery harness (Week 2), sold as a service (`delivery-harness@4`, live, in force from 2027-01-18T09:00Z)

**What it delivers.** Small, well-specified backlog tickets turned into verified, released changes. You pay a fixed price per change you accept.

**For whom.** Software teams of 5 to 40 engineers with a backlog of small, well-specified tickets and a test suite. Signs of a fit: backlog of small tickets; has automated tests; web app; 5-40 engineers; wants a fixed price per change.

**Price.** $500 per accepted change. Pilot: $2000. Up to 4 accepted changes over 2 weeks, chosen with the team; paid on acceptance. Approved discounts: 10% when The team commits in writing to 20 or more changes..

**What it can show, and the file behind each claim.**

| Claim id | Claim | Evidence | Measured | Strength |
|---|---|---|---|---|
| gate-before-release | A change goes live only after the examiner checks pass, and the checks run outside the builder's reach. | [pipeline.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/src/pipeline.ts) | 2026-12-21 | tested-locally |
| money-checks-3x | Checks on anything that moves money run 3 times from a fresh world before a release. | [run-checks.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/checks/run-checks.ts) | 2026-12-21 | tested-locally |
| planted-bugs | In a planted-bug test the checks caught 10 of 10 bugs (6 of 10 before four cases were added). | [mutations.json](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/gate/mutations.json) | 2026-12-21 | tested-locally |
| release-ledger | Every stage is recorded, and every release commit matches a recorded build step. | [RELEASES.md](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/RELEASES.md) | 2026-12-21 | tested-locally |
| no-downtime-change | A change order goes live with a blue-green switch, without stopping traffic. | [deploy.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/src/deploy.ts) | 2026-12-21 | tested-locally |
| repeat-safe | A repeated request gets its first answer back and changes nothing. | [frontdoor.ts](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/src/frontdoor.ts) | 2026-12-21 | tested-locally |
| practice-case-time | On its practice case an accepted change took about 2.5 seconds of harness time. | [RESULTS.md](https://github.com/b4ook/trp2-week2-delivery-harness/blob/ffdbb33/RESULTS.md) | 2026-12-21 | tested-locally |

**What it does not do.**

- It has been tested on one practice case (a refund desk) in local rehearsals, not on a customer's codebase.
- Its build step adapts a template; no coding model writes product code yet, so a new kind of app needs work from Brook first.
- It has not been tested on Laravel, Rails, Django, .NET, mobile apps or a team's existing CI.
- It does not do infrastructure migrations, database migrations on live data or security reviews.
- It makes no turnaround guarantee: timing on a real team's backlog has not been measured.
- It runs one pilot at a time.

**Delivery channel.** factory-contract-v1 (submit_order, order_status). Capacity: 1 at a time.

**Lineage.** v3 (Brook, 2026-12-14): Prices set after Dec 14: $450 per change, $1,800 pilot. v4 (Brook, 2027-01-18): Owner raised the price mid-week: $500 per change, $2,000 pilot, from Mon Jan 18 09:00 (virtual).

Evidence strength: "tested-locally" means the Week 2 harness showed it in local rehearsals against a stand-in world on 21 Dec 2026, not on a customer's codebase (see the Week 2 repository's CLAIMS.md). "owner-statement" means the owner says so and no run backs it.
