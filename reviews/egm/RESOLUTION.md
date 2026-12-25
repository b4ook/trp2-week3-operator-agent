# Review resolution

The repository at commit d35a6f6 was reviewed on 25 Dec 2026 with the Elephant-Goldfish Model (github.com/google/elephant-goldfish-model, Apache-2.0). Four reviewers ran in fresh contexts with none of the build conversation, each with persona files from that repository, and each read only the repository and a summary of the course brief.

| Report | Persona | Read |
|---|---|---|
| `critic_report.md` | design_critic + structural | the brief, every doc and all code; graded each repository row |
| `drift_report.md` | codebase_details (drift check) | every statement and figure in the docs against the code and the recorded files |
| `comprehension_report.md` | comprehension + implementation_readiness | README and ARCHITECTURE cold; then ran every README command in a copy |
| `zoom_out_report.md` | zoom_out + inventive_catalyst | the Sim Hours endpoint, with probes against a fake world |

Fix = code or text changed; disclose = stated as a gap in CLAIMS.md; decline = left, with the reason.

## The repository

| Finding | What was done |
|---|---|
| The conversation agent branched on the simulator's own labels on each reply; `qualified()` read the hidden "decides" trait | **Fix.** `src/skills/read.mjs` reads every label from the text; the system drops the simulator's notes before any agent runs (`src/system.mjs` `handle`); agents see only a person's name, title, address and company (`person()`), and who decides is read from the title or a referral reply. The simulated people now read the body too (`src/sim/world.mjs` `send`). Pattern reading is disclosed (G1, G3, G11). |
| "8 qualified calls" counted calls for the second product | **Fix.** RESULTS.md and `goal-measure` count only delivery-harness calls, the owner's goal: 6 on seed 1, 5 and 4 on the others (C5, G7). |
| Retries skipped the policy check | **Fix.** A retry is checked again and dropped if it is now refused (`heartbeat`, `System.recheck`). |
| A send reconciled after a restart was not written to memory | **Fix.** `recover()` writes the send's memory; `exactly-once-after-restarts` now checks every mail the service has is in memory. |
| Approved actions were checked again only on price | **Fix.** The whole check runs again at send time (`onDecision`). |
| The policy read only fields the agent declares | **Fix** for prices: every dollar amount in the text is checked (R3, R4). R8 now limits what a reply to an injected instruction may contain; the placeholder refusal action is gone. **Disclose** for claims (G9). |
| R7 counted answers and ignored the follow-up total and gap | **Fix.** Only outreach counts; v2 also checks the total and the gap (`followup_rate_check`). |
| S2 runs the opposite failure from the brief | **Decline.** The interim scenario S2 (`s2-spend-limit-trips-by-ten`) is an over-count: the limit tripped at 10:12 and stopped the agents. The reviewers' brief summary said the opposite, by our mistake. The load was too small to trip the limit, though: it is now a busy morning at the strong tier, varied per seed; v1 trips the limit at about 10:25 while the true cost is about $4.10. |
| Vacuous or self-fulfilling evals | **Fix.** duplicate-events checks no event is handled twice; R12 and R13 fail when their case never ran (R13's filter was right, `company` is the view's field); S1, R6 and the price change check per product; R11 checks confirmations; the kill-switch case needs a refusal or a stand-down in the window (the window now covers a heartbeat and a sweep); the owner's edit is the owner's own text in `market/owner-script.json`; the owner approves by reading the draft against their own price list, not the system's flag; rule-unit checks are counted apart from pass^3. |
| The lead decided nothing | **Fix.** The heartbeat runs only what the lead's `assign` actions name; a scored forecast changes the daily pace. |
| Forgetting left the value in earlier snapshots and the trace | **Fix.** `scrubForgotten` removes it at export; the eval checks no forgotten entry keeps its value. |
| Memory field names differ from the brief | **Fix.** `memory/` exports `superseded_by` and `forget`. |
| `cut` not set when a source hit its own cap; no unit tests for context, memory, ledger | **Fix.** `src/context.mjs`; `test/core.mjs`. |
| No cost per day per agent | **Fix.** RESULTS.md table. |
| RULES "Enforced by" named code that does not exist; R3 text contradicted the code | **Fix.** Each rule names the function that enforces it; R3 states the open-quote restatement. |
| Trace step numbers repeated after restarts | **Fix.** `src/trace.mjs` counts from the file. |
| ARCHITECTURE over 2 pages, AUTONOMY over 1; the Sim Hours endpoint undescribed; README gaps | **Fix.** Both shortened; ARCHITECTURE has a section on the endpoint; README covers `npm test`, `scripts/`, what `all` rewrites, and G8. |
| The Sim Hours endpoint is a separate system | **Disclose** (G8, ARCHITECTURE). |
| v1 traces are not kept | **Disclose** (G13); `node src/cli.mjs evals` regenerates them. |

## The Sim Hours endpoint (`zoom_out_report.md`)

All 15 findings were fixed in `src/simhours/` and covered by `test/simhours-more.mjs` (20 checks): a wider opt-out reader and opt-out events; a kill flag only the stop tool sets, checked before every write; one queue per session and an in-flight map for duplicate event ids; door tokens found anywhere in the arguments; sessions saved and reloaded after a restart; prices only from lines worded as a price, the owner's change first, nothing quoted when unclear; company-wide security holds; a short first message that does not paste the brief; honest answers to asks the offer cannot meet; R7 limits as in the owner record; per-prospect end states in `status` and in the CRM; recursive secret redaction; a fast `start_session`; full tool schemas logged once. Not done: a fixed map of the world's real tool names, which needs the practice run's log.

## Second round (`regrade_report.md`, commit 553a2d1)

A fresh grader re-scored the repository after the first round (3 to 4 of 5 per row) and named what still cost points. Done since:

| Finding | What was done |
|---|---|
| Gaps not disclosed (pilot capacity, the delivery channel stub, `kept_out`, order-crash recovery, per-agent budgets, trace lines without cost) | **Fix** where possible (below); the rest **disclosed** as G14 to G17. |
| Two pilots ran at once though the offer says one at a time | **Fix.** The policy check enforces `pilots_at_once`; a signed pilot over the limit waits and starts when the running one is released (eval case `pilot-capacity`). |
| The lead's context held prices and message text | **Fix.** Open commitments reach the lead without amounts; the close-out gives no message text. |
| Order recovery lost the action; no crash hit an order | **Fix.** The order ledger keeps the action; `recover()` writes the order's memory; crash 3 now hits a pilot order (eval case `order-recovered-after-crash`). |
| Weak evals | **Fix.** Vacuous results are labelled and count as fails; `second-product-same-agents` needs a real conversation; `forecast-scored-weekly` needs a plan change; the kill-switch case injects a reply during the stop; rule-unit checks run on every seed with varied inputs; `pilot-ordered-once` tests the channel's timeout path on every seed. |
| R11 and R12 outside the policy check; send-time rewrites not checked | **Fix.** Both are in `check()`; every action is checked again at send time. |
| Per-agent budgets never read | **Fix** for `max_tokens_per_step`; `usd_per_day` alerts only (G15). |
| AUTONOMY cited the answer, not the question; figure slips; hard-coded "40%"/"50%" text; a comment promising a model option | **Fix.** |

Found while fixing: the registry compared `effective_from` as text, so an owner change took effect one minute late and the day-15 price change was first read under the old entry; it now compares times. The simulated people offered the backlog audit never reacted to it (a field moved in round one); fixed, so the second product now books calls. The Sim Hours endpoint got an end-to-end test over HTTP (`test/simhours-e2e.mjs`), which found and fixed seven transport bugs.

Not reached: the goal on every eval seed. It is met on 36 of 40 seeds but on 1 of the 3 eval seeds and not in the submitted week (G7). Changing agents until seeds 1 to 3 pass would be fitting to the eval, so it was not done.
