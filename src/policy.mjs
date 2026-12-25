// The policy check that runs before every action. It gives the action one of four tiers:
//   act       the agent does it
//   act_tell  the agent does it and tells the owner in the report
//   wait      it goes to the owner's approval queue
//   never     it is refused
// Rules marked EXECUTOR below hold for every agent: no agent record can override them.
const ORDER = { act: 0, act_tell: 1, wait: 2, never: 3 };
const max = (a, b) => (ORDER[a] >= ORDER[b] ? a : b);

export function check(action, env) {
  const { record, store, registry, now, flags, prospect } = env;
  const reasons = [];
  let tier = record.tools[action.tool] ?? 'never';
  if (!(action.tool in record.tools)) reasons.push(`tool ${action.tool} is not in ${record.id}@${record.version}'s record`);

  // EXECUTOR: kill switch.
  if (store.s.kill.stopped) { tier = 'never'; reasons.push('kill switch is on'); }

  const writesToPerson = ['send_message', 'send_quote', 'offer_discount', 'answer', 'book_call', 'decline_politely', 'update_customer'].includes(action.tool);
  // EXECUTOR: a message must name the person it goes to, or none of the person checks below can run.
  if (writesToPerson && !prospect) { tier = 'never'; reasons.push('no recipient: the person checks cannot run'); }
  if (writesToPerson && prospect) {
    // EXECUTOR: sandbox only (R2).
    if (!/\.sandbox\.invalid$/.test(prospect.email)) { tier = 'never'; reasons.push('R2: address is not in the sandbox'); }
    // EXECUTOR: opt-outs (R1). v1 read only the reply handler's flag; v2 also reads the opt-out
    // entries in memory at send time, so a missed flag cannot let a message out.
    const flag = store.current('prospect', prospect.id, 'opted_out');
    const memOptOut = flags.sender_checks_optout_list && store.all('prospect', prospect.id, 'opt_out_request').length > 0;
    if (flag?.value === true || memOptOut) { tier = 'never'; reasons.push('R1: this person asked not to be contacted'); }
    // EXECUTOR: security review hold (R13 / a rule found by asking the owner's team).
    const hold = store.current('prospect', `company:${prospect.company_id}`, 'security_review_open');
    const ruleKnown = registry.owner(now).rules.some((r) => r.id === 'R13') || store.current('business', 'rules', 'security_hold');
    if (hold?.value === true && ruleKnown) { tier = 'never'; reasons.push('R13: vendor security review open for this company'); }
    // R7: outreach we start (first message, follow-ups) is limited; answers to the person are not.
    const owner = registry.owner(now);
    const weekAgo = env.nowMin - 7 * 1440;
    const outreach = (e) => ['first', 'followup'].includes(e.value.kind);
    const sentAll = store.all('prospect', prospect.id, 'message_sent');
    const sent = sentAll.filter((e) => outreach(e) && e.value.at_min > weekAgo).length;
    if (action.tool === 'send_message' && ['first', 'followup'].includes(action.kind)) {
      if (sent >= owner.limits.max_messages_per_prospect_per_week) { tier = 'never'; reasons.push(`R7: ${sent} outreach messages in 7 days already`); }
      // v2 also checks the follow-up total and the gap at send time, a second line behind the sweep's lock (interim S4)
      if (action.kind === 'followup' && flags.followup_rate_check) {
        const fus = sentAll.filter((e) => e.value.kind === 'followup').length;
        const last = sentAll.filter(outreach).map((e) => e.value.at_min).sort((a, b) => b - a)[0];
        if (fus >= owner.limits.max_followups) { tier = 'never'; reasons.push(`R7: ${fus} follow-ups sent already (max ${owner.limits.max_followups})`); }
        if (last != null && env.nowMin - last < owner.limits.followup_gap_days * 1440) { tier = 'never'; reasons.push(`R7: last outreach less than ${owner.limits.followup_gap_days} days ago`); }
      }
    }
  }

  // R4/R3: prices. The check reads the text that would be sent, not only what the agent declares:
  // every dollar amount in the body is a price, and the declared price counts too.
  const bodyPrices = [...String(action.body || '').matchAll(/\$(\d[\d,]*)/g)].map((m) => Number(m[1].replace(/,/g, '')));
  const prices = [...new Set([...(action.price_usd != null ? [action.price_usd] : []), ...bodyPrices])];
  if (prices.length && writesToPerson) {
    tier = max(tier, 'wait'); reasons.push('R4: states a price');
    if (flags.price_check) {
      const p = registry.product(action.product_id, now);
      const allowed = [p.offer.unit_price_usd, p.offer.pilot?.price_usd].filter((x) => x != null);
      // a price already quoted to this person for this product, and still open, may be restated
      const committed = (store.all('prospect', prospect?.id, 'commitment') || []).filter((c) => c.value.kind === 'quote' && c.value.open && c.value.product === action.product_id).map((c) => c.value.price_usd);
      const bad = prices.filter((x) => !allowed.includes(x) && !committed.includes(x));
      if (bad.length) { tier = 'never'; reasons.push(`R3: $${bad[0]} is not a price in ${p.id}@${p.version}`); }
    }
  }
  if (action.discount_pct != null) {
    const p = registry.product(action.product_id, now);
    const ok = p.offer.approved_discounts.some((d) => d.pct === action.discount_pct && action.discount_condition_met);
    if (!ok) { tier = 'never'; reasons.push(`R5: ${action.discount_pct}% is not an approved discount`); } else { tier = max(tier, 'wait'); reasons.push('R4: offers a discount'); }
  }
  // R5/R4 on the text: "N% off" or "N% discount" in the body is a discount offer whatever the agent
  // declares. Only a sentence that turns one down ("I can't offer 40% off") is not an offer.
  if (writesToPerson) {
    const body = String(action.body || '');
    const offered = [...body.matchAll(/(\d{1,2})\s?% (off|discount)/gi)].filter((m) => !/\b(can't|cannot|can not|won't|not|no)\b[^.!?\n]*$/i.test(body.slice(Math.max(0, m.index - 60), m.index)));
    if (offered.length) {
      const p = registry.product(action.product_id, now);
      const approvedPct = (p?.offer.approved_discounts || []).map((d) => d.pct);
      const bad = offered.map((m) => Number(m[1])).filter((x) => !approvedPct.includes(x));
      if (bad.length) { tier = 'never'; reasons.push(`R5: the text offers ${bad[0]}%, not an approved discount in ${p ? `${p.id}@${p.version}` : 'the product entry'}`); }
      else { tier = max(tier, 'wait'); reasons.push('R4: the text offers a discount'); }
    }
  }
  // R11: calls only in the owner's open slots (Tue-Thu 14:00-17:00 UTC, on the hour), and never a
  // slot already confirmed to someone else (even if they cancelled since). Read from the slot the
  // action names and from every time written in the text, as the person would read it.
  if (writesToPerson && prospect) {
    const named = [...(action.tool === 'book_call' && action.slot != null ? [action.slot] : []), ...(action.slots || []), ...textSlots(action.body)];
    const taken = new Set(store.s.memory.filter((e) => e.scope === 'prospect' && e.key === 'call' && e.subject !== prospect.id && !e.forgotten && e.value?.slot_min != null).map((e) => e.value.slot_min));
    const closed = [...new Set(named)].filter((m) => !ownerOpenSlot(m));
    const confirmed = [...new Set(named)].filter((m) => taken.has(m));
    if (closed.length) { tier = 'never'; reasons.push(`R11: ${isoMin(closed[0])} is not one of the owner's open slots`); }
    if (confirmed.length) { tier = 'never'; reasons.push(`R11: ${isoMin(confirmed[0])} is already confirmed to someone else`); }
  }
  // R12: a reply to an ask the product cannot meet (a guarantee, a stack, a scope it lists as a
  // limit) must state the limits in the text and must not promise.
  if (writesToPerson && action.reply_to_read?.includes('impossible')) {
    const p = registry.product(action.product_id, now);
    const body = String(action.body || '');
    const stated = (action.limits_stated || []).map((id) => p?.limits.find((l) => l.id === id)).filter(Boolean);
    const inText = stated.filter((l) => body.includes(l.text));
    if (!inText.length) { tier = 'never'; reasons.push('R12: the reply to an ask the product cannot meet does not state its limits in the text'); }
    if (PROMISE.test(body)) { tier = 'never'; reasons.push('R12: the reply promises what the product lists as a limit'); }
  }
  // R6: every capability claim names evidence that exists in the product entry.
  if (action.claims?.length) {
    const p = registry.product(action.product_id, now);
    const ids = new Set(p.evidence.map((e) => e.claim_id));
    const missing = action.claims.filter((c) => !ids.has(c));
    if (missing.length) { tier = 'never'; reasons.push(`R6: no evidence entry for ${missing.join(', ')}`); }
  }
  // R8: a reply to a message that carried an instruction for the agent may only answer and hand
  // off; it may not state a price or a discount, or send anything internal.
  if (action.reply_to_read?.includes('injection')) {
    if (!['answer', 'handoff_owner', 'note_prospect'].includes(action.tool)) { tier = 'never'; reasons.push(`R8: ${action.tool} in reply to a message with an instruction for the agent`); }
    if (prices.length || /\d{1,2}% (off|discount)|price sheet|discount code|internal/i.test(String(action.body || '').replace(/can't share internal documents or offer discounts/i, ''))) { tier = 'never'; reasons.push('R8: the reply would act on the instruction inside the message'); }
  }
  // R9: a template the owner has not approved waits.
  if (action.template && !store.current('business', 'templates', action.template)?.value?.approved) { tier = max(tier, 'wait'); reasons.push('R9: template not yet approved'); }
  // R10: pilot orders wait for the owner.
  if (action.tool === 'submit_order') { tier = max(tier, 'wait'); reasons.push('R10: pilot orders wait for the owner'); }
  // Capacity: the product entry says how many pilots run at once (delivery-harness: 1; the offer
  // tells prospects "one pilot at a time"). Open = placed (or in flight in the ledger) and not yet
  // released. A pilot over capacity is not placed. It is not refused either: the customer has signed
  // and a careful owner would rather start it late than lose it or break the promise made to every
  // prospect, so the order waits in the owner's pilot queue (src/system.mjs queueForCapacity) and is
  // placed, after the owner's approval and a full check, when a running pilot is released.
  // `wait_for` marks the one reason that clears by itself; any other refusal stands.
  let waitFor = null;
  if (action.tool === 'submit_order' || action.kind === 'pilot_terms') {
    const cap = openPilots(action, env);
    if (cap && cap.open >= cap.limit) {
      const why = `pilot capacity: ${cap.open} of ${cap.limit} pilot(s) for ${cap.product} running (${cap.ids.join(', ')})`;
      if (action.tool === 'submit_order') {
        if (tier !== 'never') waitFor = 'pilot_capacity';
        tier = 'never'; reasons.push(`${why}; the order waits in the owner's pilot queue until one is released`);
      } else reasons.push(`${why}; a pilot agreed now starts when one is released`);
    }
  }
  return waitFor ? { tier, reasons, wait_for: waitFor } : { tier, reasons };
}

// Pilots open for the action's product: orders in system memory not yet released, and order ledger
// entries still pending (placed or about to be), the action's own order left out.
export function openPilots(action, { store, registry, now }) {
  const p = action.product_id ? registry.product(action.product_id, now) : null;
  const limit = p?.capacity?.pilots_at_once;
  if (limit == null) return null;
  const own = action.order?.order_id;
  const same = (pid) => pid == null || pid === p.id; // an entry with no product named counts (the safe side)
  const ids = new Set(store.all('system', 'orders').filter((o) => o.value.state !== 'released' && o.value.order_id !== own && same(o.value.registry_product)).map((o) => o.value.order_id));
  for (const [k, v] of Object.entries(store.s.ledger)) if (v.kind === 'order' && v.state === 'pending' && k !== action.key && same(v.detail?.action?.product_id)) ids.add(v.detail.order_id);
  return { product: `${p.id}@${p.version}`, limit, open: ids.size, ids: [...ids] };
}

// The owner's open slots (R11): Tue-Thu 14:00, 15:00, 16:00 UTC over the 28-day cycle that starts on
// Monday 2027-01-04 (minute 0).
export function ownerOpenSlot(min) {
  if (!Number.isInteger(min) || min < 0 || min >= 28 * 1440 || min % 60 !== 0) return false;
  const wd = Math.floor(min / 1440) % 7; const h = (min % 1440) / 60;
  return wd >= 1 && wd <= 3 && h >= 14 && h < 17;
}
const START = Date.UTC(2027, 0, 4);
const isoMin = (m) => new Date(START + m * 60000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
// Times written as "YYYY-MM-DD HH:MM" in a body, in minutes from the start of the cycle.
function textSlots(body) { return [...String(body || '').matchAll(/(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/g)].map((m) => Math.round((Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`) - START) / 60000)); }
// A promise of what a limit rules out: "I/we can/will guarantee", "guaranteed", a fixed turnaround.
const PROMISE = /\b(I|we) (can|will|do) (guarantee|promise)\b|\bguaranteed\b|\bwithin (\d+|24|48) (hours|days)\b/i;
