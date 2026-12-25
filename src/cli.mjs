#!/usr/bin/env node
// node src/cli.mjs <validate|week|evals|docs|all> [--release v2] [--seed 1] [--out dir]
import path from 'node:path';
import { ROOT } from './util.mjs';
import { Registry } from './registry.mjs';
import { runWeek } from './sim/run.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const arg = (k, d) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : d; };

if (cmd === 'validate') {
  for (const r of ['v1', 'v2']) { const g = new Registry(r); console.log(`${r}: ${g.rejected.length ? JSON.stringify(g.rejected, null, 1) : 'all entries pass their schemas'}`); }
} else if (cmd === 'week') {
  const release = arg('release', 'v2'); const seed = Number(arg('seed', 1));
  const out = arg('out', path.join(ROOT, 'var', `week-${release}-seed${seed}`));
  const { restarts } = runWeek({ release, seed, out });
  console.log(`sales week done: ${out} (restarts: ${restarts.length})`);
} else if (cmd === 'evals') {
  const { runEvals } = await import('./evals.mjs');
  await runEvals({ k: Number(arg('k', 3)) });
} else if (cmd === 'docs') {
  const { writeDocs } = await import('./report.mjs');
  writeDocs();
} else if (cmd === 'spread') {
  const { goalSpread } = await import('./spread.mjs');
  goalSpread({ seeds: Number(arg('seeds', 40)) });
} else if (cmd === 'all') {
  const { submittedRun } = await import('./report.mjs');
  submittedRun();
  const { runEvals } = await import('./evals.mjs');
  await runEvals({ k: 3 });
  const { goalSpread } = await import('./spread.mjs');
  goalSpread({ seeds: 40 });
  const { writeDocs } = await import('./report.mjs');
  writeDocs();
} else {
  console.error('usage: node src/cli.mjs <validate|week|evals|spread|docs|all>');
  process.exit(2);
}
