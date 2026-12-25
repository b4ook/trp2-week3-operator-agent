// Every step is traced: trigger, agent (id@version), what entered its context (manifest with sizes),
// model tier and cost, the action, its policy tier and the reason.
import path from 'node:path';
import { appendJsonl } from './util.mjs';

export class Tracer {
  constructor(file) { this.file = file; this.n = 0; }
  write(step) { this.n += 1; appendJsonl(this.file, { step: this.n, ...step }); }
}
export const traceFile = (dir) => path.join(dir, 'trace.jsonl');
