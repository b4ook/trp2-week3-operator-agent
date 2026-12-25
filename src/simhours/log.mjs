import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../util.mjs';

export const logDir = process.env.LOG_DIR || path.join(ROOT, 'var', 'simhours');
fs.mkdirSync(logDir, { recursive: true });
export const logFile = path.join(logDir, `run-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);

export function log(kind, data = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), kind, ...data });
  if (process.env.SIMHOURS_NO_LOG !== '1') fs.appendFileSync(logFile, line + '\n');
  if (process.env.QUIET !== '1') console.log(line.length > 400 ? line.slice(0, 400) + '…' : line);
}
