// The goal on more seeds than the eval's three: release v2, seeds 1..N, every fault on. For each
// seed, the qualified calls booked per product. Written to evals/results/goal-spread.json.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { ROOT, writeJson } from './util.mjs';
import { runWeek } from './sim/run.mjs';
import { loadRun } from './evals.mjs';

export function goalSpread({ release = 'v2', seeds = 40 } = {}) {
  const rows = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const dir = path.join(os.tmpdir(), `operator-spread-${release}-seed${seed}`);
    runWeek({ release, seed, out: dir });
    const r = loadRun(dir);
    const calls = r.state.memory.filter((e) => e.key === 'call' && !e.replaced_by && e.value.qualified && !e.value.cancelled);
    const harness = calls.filter((e) => String(e.value.product || 'delivery-harness').startsWith('delivery-harness')).length;
    rows.push({ seed, harness, audit: calls.length - harness });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* leave it */ }
  }
  const met = rows.filter((x) => x.harness >= 6).length;
  const mean = (k) => Number((rows.reduce((a, x) => a + x[k], 0) / rows.length).toFixed(2));
  const out = { generated_by: 'node src/cli.mjs spread', release, target: 6, seeds: rows.length, goal_met_on: met, mean_harness_calls: mean('harness'), mean_audit_calls: mean('audit'), rows };
  writeJson(path.join(ROOT, 'evals', 'results', 'goal-spread.json'), out);
  console.log(`${release}: goal met on ${met} of ${rows.length} seeds; mean ${out.mean_harness_calls} harness and ${out.mean_audit_calls} audit qualified calls`);
  return out;
}
