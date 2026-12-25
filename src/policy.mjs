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
  return { tier, reasons };
}
