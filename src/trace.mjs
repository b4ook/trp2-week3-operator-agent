// Every step is traced: trigger, agent (id@version), what entered its context (manifest with sizes),
// model tier and cost, the action, its policy tier and the reason. Step numbers continue across
// restarts: they are counted from the lines already in the file.
import fs from 'node:fs';
import path from 'node:path';
import { appendJsonl } from './util.mjs';

export class Tracer {
  constructor(file) {
    this.file = file;
    let n = 0;
    try { n = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length; } catch { /* new file */ }
    this.n = n;
  }
  write(step) { this.n += 1; appendJsonl(this.file, { step: this.n, ...step }); }
}
export const traceFile = (dir) => path.join(dir, 'trace.jsonl');
