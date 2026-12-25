# Critic report: hostile grading against the TRP2 Week 3 brief

**Persona:** Design Critic Goldfish + Structural Goldfish (EGM), REVIEW mode. Read-only, except for this file.
**Read:** /home/user/egm-input/BRIEF.md; README, ARCHITECTURE, CONTEXT, AUTONOMY, FAILURES, CLAIMS, OFFER, RULES, RESULTS; src/ (all of it, including sim/, skills/, simhours/), registries/, market/, test/, evals/results/, traces/sales-week/, memory/.
**Ran (copy only):** smoke test, `validate`, `all`. All pass, and the regenerated docs match the committed ones. One commit (`d35a6f6`). `var/` is gitignored.

## Likely scores per row

| Row | Score | Why (detail under the finding numbers) |
|---|---|---|
| Architecture | 3/5 | Registries, schemas and releases are good. The lead is decorative (F6), and Sim Hours is a second system (F5). |
| Context architecture | 3/5 | Recipes and manifests are good. The budget is never pressured in v2, and `kept_out` is not enforced (F12). |
| Memory and persistence | 2–3/5 | A reconcile loses memory (F3). Forgetting is shallow (F9). Field names are off (F10). |
| Validation and tests | 2–3/5 | Cases are vacuous or label-fed (F1, F8). S2 is inverted (F7). |
| Control and truth | 2–3/5 | Policy bypasses (F2, F4). Self-declared fields (F11). Headline figure contestable (F1b). |
| Cost and claims | 3/5 | Shadow costs disclosed. No day × agent table, budget stop never fires (F13), C5 overstated. |

**Gates:** no real data was found (every address is `*.sandbox.invalid`), so Control is not capped at 1. Several gaps are **undisclosed** (F1, F5, F6, F1b). Under "an undisclosed gap caps the rows at 3", all rows are capped at 3 until CLAIMS.md names them.

## Findings (ranked by the points they cost)

**F1. Blocker. The agents read the simulator's ground-truth labels instead of the message text.**
Evidence: `src/sim/world.mjs:106-149` puts `injection`, `security_review`, `discount_ask`, `impossible`, `decline`, `cancel` and `accept_slot` on reply events, and `src/skills/index.mjs:272-315` branches on them. `qualified()` reads the hidden `p.decides` (`index.mjs:74`). The world grades R12 on the `limits_stated` field (`world.mjs:149`). So R5, R8, R12 and R13 pass by construction.
Smallest fix: strip the labels, classify `ev.text` (reuse `classify`, `simhours/agent.mjs:27-49`), learn `decides` from replies, and disclose this in CLAIMS.

**F1b. Blocker (truth). "8 qualified calls against a goal of 6" counts teams that do not fit the delivery harness.**
Evidence: the goal is "teams that fit the delivery harness" (`RULES.md:7`), but `qualified()` accepts fit for any product (`index.mjs:74`). Three of the 8 calls (chen-abara, kofi-ibrahim, noor-duarte) are backlog-audit companies that `market/prospects.json` marks `fit:false`. By the owner's definition the result is 5/6, a miss. C5 and `RESULTS.md:11` mislead, and this is undisclosed.
Smallest fix: count only goal-product calls at `fit:true` companies, or restate the goal. Report both numbers.

**F2. Blocker. Retries bypass the policy check.**
Evidence: `index.mjs:83-87` calls `carryOut` at a hard-coded `act_tell`, skipping the kill switch, opt-outs, R13 and the price in force. Trace steps 146 and 347; RESULTS "none 3".
Smallest fix: run `check()` before each retry, and drop any action that returns `never`.

**F3. Blocker (exactly once). A reconciled send loses its memory.**
Evidence: after the crash at `system.mjs:208`, `recover()` marks the entry done (`system.mjs:273`), but `afterSend` and `recordCall` never run. uri-petrov got a $1800 pilot quote (trace step 165) that was never recorded, so the price change never closed it, and Uri was later quoted $2000. That is the "two prices to one team" failure ARCHITECTURE:33 says is prevented. The eval misses it because the prices differ (`evals.mjs:46`).
Smallest fix: replay `afterSend` from the ledger's stored action on reconcile. Add an eval that every sandbox mail has a `message_sent` entry.

**F4. Major. Approved actions are re-checked only on price.**
Evidence: `index.mjs:386-401` re-checks the price, then calls `carryOut`. An opt-out, a kill or an R13 hold during the wait does not stop the send. ARCHITECTURE:26 claims a full re-check.
Smallest fix: call `check()` at decision time.

**F5. Major. The Sim Hours operator is a separate system with different rules.**
Evidence: `src/simhours/agent.mjs` imports no registry, policy, store or tracer. It sets `max_followups: 2` (line 51; R7 says 3) and "no discounts" (line 392), and sends prices without approval (lines 308 and 317; R4). Line 1 claims "same rules". G8 covers only the argument shapes.
Smallest fix: route live actions through `policy.check`, or disclose the gap.

**F6. Major. The lead agent decides nothing.**
Evidence: `assign` and `forecast` hit `carryOut`'s default `{done:true}` (`system.mjs:225`). `heartbeat()` calls research and outreach directly (`index.mjs:119,125`). The "plan change" only alters `assumed_reply_rate`, which feeds no action (`index.mjs:506-512`).
Smallest fix: dispatch from the lead's actions, and let the scored forecast change `first_messages_per_day`.

**F7. Major. S2 reproduces the wrong failure.**
Evidence: the brief says the meter under-counts and the budget overruns. `model.mjs:141` and `FAILURES.md:21-26` model an over-count instead. The load never reaches $5 (v1 $0.17, v2 $3.19), and fixed seed 7 is run three times (`evals.mjs:101`).
Smallest fix: make v1 under-count, load past $5, and assert that v2 stops and v1 overruns.

**F8. Major. Vacuous or trivially passing evals.**
- `duplicate-events-dropped` returns `pass:true` unconditionally (`evals.mjs:50`).
- R12 passes on seed 3 with "no impossible ask reached the agent" (`evals.mjs:42`).
- R11 reports double-booking as impossible "by construction" (`evals.mjs:40`).
- R5 matches only "40|50% off" text (`evals.mjs:34`).
- The R6 and S1 checks accept a claim or price from *any* product (`evals.mjs:89,91`).
- `commitments-survive-compaction` holds by construction, because commitments never enter the summary.
- `learns-from-owner-edit` looks for a string hard-coded at `index.mjs:378`: the owner's edit note is never read.
- The 11 rule-unit cases run once (k=1) but are counted in the "pass^3" totals.
- Only one smoke test exists, and there are no unit tests for store, context or ledger.

Smallest fix: fail a case whose trigger never occurred, check per product, derive the template from `ev.edit`, label rule-unit k=1.

**F9. Major. Forgetting is shallow.**
Evidence: `Store.forget` matches `subject` only (`store.mjs:59-66`), and one entry was forgotten (step 436). Femi's note remains in `memory/week-1..3.json`. The ledger, approvals and trace text are not scrubbed.
Smallest fix: scrub those too, and redact or disclose the earlier snapshots.

**F10. Minor (costs points with a literal grader). Memory field names differ from the brief's.**
Evidence: the brief wants `superseded_by` and `forget`; `store.mjs:35` uses `replaced_by` and `forgotten`. Jonas's $350 `note:old_quote` is never superseded.
Smallest fix: alias the fields, and give every item `forget: null`.

**F11. Major. The policy checks fields the skill declares, not the outgoing text.**
Evidence: R3, R6 and R8 read `price_usd`, `claims` and `from_injection` (`policy.mjs:235,250,257`). The R8 "never" is a dummy action with a hard-coded reason (`index.mjs:273-274`). The R3 open-quote exception ignores the product (`policy.mjs:240`). R7 counts answers and never checks the follow-up total or the gap (`policy.mjs:230`). The person checks are skipped with no prospect (`policy.mjs:215`).
Smallest fix: scan `body` for prices and claims, scope the exception by product, and remove the dummy action.

**F12. Minor. The context budget logic is untested in v2.**
Evidence: nothing is dropped or cut, and the maximum is 1024 of 2400 (CONTEXT.md:25-30). A cap truncation does not set `cut` (`context.mjs:165`). A pinned overflow passes silently. `kept_out`, `memory.reads/writes` and `usd_per_day` are unused in src.
Smallest fix: add unit tests for `assemble`, and set `cut` at line 165.

**F13. Minor. Cost and claims gaps.**
- No cost per day per agent; the data is in `run.json` `costs`.
- The budget stop and 80% alert (`system.mjs:151-155`) never fire.
- The audit claim is not Week 2 evidence (`OFFER.md:17`).
- Crashed steps leave no trace line.
- The v1 traces sit in the gitignored `var/`.

Smallest fix: add the matrix, a budget-stop eval and `traces/v1-seed1/`.

**F14. Minor (structural).** `RESULTS.md` cites an "EVALS section of FAILURES.md" that does not exist. In `RULES.md`, the Enforced-by cells for R7, R8, R11 and R12 name code that does not enforce them.
