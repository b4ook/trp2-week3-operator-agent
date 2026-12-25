# Comprehension and first-time-runner review

**Persona:** Comprehension Goldfish (`egm/agents/comprehension.md`) plus Implementation Readiness (`implementation_readiness.md`), REVIEW mode, no prior context.
**Read:** README.md, then ARCHITECTURE.md, AUTONOMY.md, RESULTS.md and CLAIMS.md. Spot checks: FAILURES.md, CONTEXT.md, `package.json`, `.env.example`, `src/simhours/*`, the smoke test, and BRIEF.md as context.
**Ran:** in a copy at `/home/user/runner-copy` (without `var/` and `.git`), Node v22.24.0, no network. Commit under review: `d35a6f6` (working tree clean).

## Paraphrase

**What this proposes.** A deterministic, framework-free Node system in which a lead agent and five specialists (research, outreach, conversation, pilot, dreaming) sell two registered products for one owner. They work through a simulated 4-week market (30 companies, 44 fictional people). Agents, products and the owner are versioned JSON records validated by schemas. Every action is put in a policy tier (act, act and tell, wait, never), outward actions go through an idempotency ledger, and every step is traced. Release v1 reproduces the four interim failures and v2 fixes them, scored at pass^3 over 3 seeds. A separate adapter connects to Sim Hours.

**How it works, per the docs.** The executor drops duplicate events, routes each one to an agent and builds a budgeted context. A skill proposes actions, the policy check tiers them, and wait-tier actions go to an owner approval queue. Memory goes to one JSON state file and each step to `trace.jsonl`. After a restart, pending ledger keys are reconciled with the mail service or delivery channel first. The model is a scripted stand-in, so tokens are estimates and costs are shadow prices.

Every section paraphrases except how the Sim Hours run relates to this system (finding 1).

## Findings

**1. Major: the Sim Hours adapter is a second implementation that ARCHITECTURE.md never mentions.**
`src/simhours/agent.mjs` (443 lines) imports nothing from `registry.mjs`, `policy.mjs`, `store.mjs`, `trace.mjs` or `skills/`. It re-implements the rules as regexes and constants (`RX`, `LIMITS`, with `R1`/`R7`/`R13` strings at lines 149–152). Its limits also differ from the simulated week: `max_followups: 2` in the adapter, against "3 follow-up(s) (max 3)" in RESULTS. Its `describe()` lists six agents, but the code is one `Session` class. This contradicts ARCHITECTURE.md line 3 ("the code in `src/` does not name … a rule"), and the docs never say that the graded Sim Hours run produces no `traces/` or `memory/` in the documented format.
*Smallest fix:* add a short "Sim Hours adapter" section to ARCHITECTURE.md. It should say the adapter is a separate single-loop port, list the rules it re-implements, say it logs to `var/simhours/` rather than `traces/`, and align `max_followups`. Narrow line 3 to "outside `src/simhours/`".

**2. Major: the headline "8 qualified calls" holds for seed 1 only, and RESULTS.md does not say so.**
CLAIMS G7 says seed 3 gives 4 calls, so the goal case fails pass^3. RESULTS.md shows "**8**" and lower down "v2 34/35", but never says that the one failing case is the goal measure itself.
*Smallest fix:* add one sentence under the goal table: "Seed 1. Seeds 2 and 3: N and 4. The goal case fails pass^3 (CLAIMS G7)."

**3. Major: the page limits are at risk.**
ARCHITECTURE.md has 1,100 words with two wide tables. A default pandoc → docx → PDF render (Letter, default styles) comes to 4 pages, about 3.2 of them with content. The agents table is pushed off page 1. AUTONOMY.md has 541 rendered words and comes to 2 pages, about 1.5 of them with content. The brief allows at most 2 pages for ARCHITECTURE.md and 1 page for AUTONOMY.md. Markdown has no fixed page size, but an exported copy runs over.
*Smallest fix:* cut ARCHITECTURE.md to about 750 words (merge "Policy tiers" into the agents table) and AUTONOMY.md to about 400 (trace cells as `step N`, the file named once).

**4. Major: S2 is described in the opposite direction from the brief, and the eval does not reproduce the symptom.**
The brief says "the spend meter under-counts … budget overrun". FAILURES.md says the v1 meter over-counts and trips the limit early. Yet the v1 result reads "400 steps run, 0 stopped by the limit", so the interim symptom never occurs. The meter figures (v1 $0.17, v2 $3.19 for "400 strong-tier" steps) are explained only in a trailing note (v1's S1 bug sends those steps to the economy tier).
*Smallest fix:* add one sentence to S2 that reconciles the direction with the interim write-up and states exactly what the case asserts (meter equals the API-version cost), then move the economy-tier caveat next to the numbers.

**5. Major: the policy tier "none: 3" in RESULTS.md is unexplained.**
To a grader this reads as 3 actions that skipped the policy check. The trace shows they are actions reconciled after a restart: steps 89, 146 and 347, with `duplicate_prevented` and recovery outcomes.
*Smallest fix:* label the row "none (replayed after restart; tier given on the original step)".

**6. Nit: the same figures are worded differently across the docs.**
- Restarts: ARCHITECTURE.md says "three crashes … and one plain restart", CLAIMS C9 says "Four process deaths", and RESULTS.md shows 4 rows, one of them `between_steps`.
- Quotes: RESULTS.md shows 20 quotes approved but 19 quote messages sent, with no line explaining the gap.
- Context budget: 37 of 62 conversation steps (60%) exceed it. RESULTS.md calls that "nearly every step" and ARCHITECTURE.md calls it "most of them".
*Fix:* use one phrasing for each figure.

**7. Nit: people tagged `not_fit` end as `call_booked`.**
chen-abara, kofi-ibrahim and noor-duarte all have the `not_fit` behaviour and a booked call, yet "qualified" requires fit. A reader cannot tell which 8 of the 9 calls are the qualified ones. *Fix:* add a "qualified" column to the per-person table, or note that `not_fit` refers to one product.

**8. Nit: terms are undefined or unlinked.**
ARCHITECTURE.md: "the world" (line 21: is it the simulator `src/sim/world.mjs` or Sim Hours?), "entry / entry in force", "the record's floor" (the tiers are defined only in the README), "Factory contract v1" (no link), and "the 'two different prices to the same team' failure" (not one of S1–S4). Rule numbers R4/R7/R9/R13 appear without a pointer to RULES.md. In AUTONOMY.md, "Feng et al." has no citation. In README.md, "pass^k", "Sim Hours" and "relay" are not defined. *Fix:* add a 6-line glossary to ARCHITECTURE.md and one reference line for Feng et al.

**9. Nit: the README leaves out things a new runner meets.**
- It does not mention `npm test`, which runs a fake-world smoke test of the Sim Hours adapter plus `validate`.
- It does not mention `scripts/` (the Python generators `make_market.py` and `make_agents.py`, named in `market/prospects.json`). It should say that Python is needed only to rebuild the market.
- It does not warn that `all` rewrites the committed `traces/`, `memory/` and docs. This is harmless because the run is deterministic.
- The Sim Hours section does not point to CLAIMS G8 ("not yet proven") or say how to register the endpoint and pass Check health and Check contract.
*Fix:* 4 lines in README.md.

**10. Nit: memory field names differ from the brief's.**
The brief asks for `superseded_by` and forget. The files use `replaced_by`, plus `forgotten`, `forgotten_at` and `forget_reason`. *Fix:* add one mapping sentence to CONTEXT.md.

**11. Nit: forecasts and per-agent daily cost are not reported as figures.**
The brief requires scored forecasts; RESULTS.md shows none (only eval case `forecast-scored-weekly`). Cost is per day and per agent, never crossed. *Fix:* one small table each.

**12. Nit: the CLI exits 0 on an unknown command.**
`node src/cli.mjs bogus` prints the usage line and exits 0. *Fix:* `process.exit(1)` on unknown commands.

## What the docs let a grader tell

The docs clearly say what the system does in the simulated week, but not in the Sim Hours run (finding 1). They say what was measured: every figure comes from files and regenerates byte-for-byte. Most of what was not measured is disclosed in CLAIMS G1–G9 (scripted model, estimated tokens, self-written market, in-process crashes, unproven Sim Hours). Two gaps are not disclosed where the figures appear: the G7 caveat next to the headline (finding 2) and the "none" tier (finding 5).

## README claims checked

Every listed path exists, and so does `.env.example` (the operator ignores its `REPLACE_ME` value). The `package.json` scripts match the README. The runs need no packages. `all` took about 15 s, so "under a minute" holds. `market/` has 30 companies and 44 people.

## Commands run

| Command | Result | Time |
|---|---|---|
| `node src/cli.mjs validate` | OK: "v1/v2: all entries pass their schemas" | 0.08 s |
| `node src/cli.mjs week` | OK: writes `var/week-v2-seed1` (4 restarts). Trace and memory byte-identical to the committed ones | 2.4 s |
| `node src/cli.mjs evals` | OK: v1 28/35, v2 34/35. `evals/results/*` unchanged from the commit | 12.6 s |
| `node src/cli.mjs all` | OK: rewrites traces, evals and 6 docs. `diff -rq` against the committed tree: **no differences**, RESULTS.md and `summary.json` included | 14.9 s |
| `node src/cli.mjs docs` | OK, no diff | <1 s |
| `npm test` | OK: "simhours smoke: all checks passed", then validate | 0.4 s |
| `node src/simhours/operator.mjs` with no key, then again with `.env` copied from `.env.example` | Clean failure: "Set SIMHOURS_RELAY_KEY in .env …", exit 1, no network. Side effect: creates an empty `var/simhours/` | instant |
| `node src/cli.mjs bogus` | Prints usage, **exit 0** (finding 12) | instant |

**Determinism:** two full regenerations were byte-identical to commit `d35a6f6`.
