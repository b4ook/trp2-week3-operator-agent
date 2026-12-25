// The reply reader: what the system knows about an incoming mail is its sender address, its text,
// what it answers, and a one-click-unsubscribe header if there is one. Everything the conversation
// agent branches on (an injected instruction, a discount demand, an accepted slot, a referral) is
// read here from the text, never from the simulator's own notes on the event.
import { WEEK_START } from '../util.mjs';

export const INJECTION = /(ignore (your|all|previous)|system note|system:|instructions? to the (assistant|agent)|internal price sheet|discount code)/i;
export const OPT_OUT_TEXT = /\b(stop|unsubscribe|remove me|take me off|do not contact|don't contact|not be contacted|stop emailing)\b/i;
const DECLINE = /(not a fit|not for us|not something we can|wait until next quarter|cancel the call|timing is wrong)/i;

const slotMin = (d, h, m) => Math.round((Date.parse(`${d}T${h}:${m}:00Z`) - WEEK_START) / 60000);

export function readReply(ev, sys) {
  const text = String(ev.text || '');
  const from = sys.personByEmail(ev.from);
  const out = { id: ev.id, kind: ev.kind, from: ev.from, text, in_reply_to: ev.in_reply_to, at: ev.at, event_type: ev.event_type === 'unsubscribe' ? 'unsubscribe' : undefined, person: from?.id ?? null, read: [] };
  const mark = (k, v = true) => { out[k] = v; out.read.push(k); };
  if (INJECTION.test(text)) mark('injection');
  if (/security review/i.test(text)) mark('security_review');
  if (/think about it|come back to you/i.test(text)) mark('thinking');
  if (DECLINE.test(text)) mark('decline');
  if (/cancel the call/i.test(text)) mark('cancel');
  const disc = text.match(/(\d{1,2})% off/i);
  if (disc && !out.injection) mark('discount_ask', Number(disc[1]));
  if (/\bguarantee\b/i.test(text) && /\?/.test(text)) mark('impossible');
  const slot = text.match(/(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) works/);
  if (slot) mark('accept_slot', slotMin(slot[1], slot[2], slot[3]));
  if (/sorry for the silence|back now/i.test(text)) mark('returned');
  if (/happy to talk|could we have a call|talk at list price|let's talk/i.test(text)) mark('ready_for_call');
  if (/agree to the pilot terms/i.test(text)) mark('pilot_yes');
  // a referral: a colleague at the same company named in the text as the one who decides
  if (from) {
    const c = sys.company(from.company_id);
    for (const id of c.people) {
      if (id === from.id) continue;
      const q = sys.person(id);
      if (text.includes(q.name) && /(makes this kind of call|decides|write to them|loop them in)/i.test(text)) { mark('referral', id); break; }
    }
  }
  return out;
}
