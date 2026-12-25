// Message wording. The scripted model writes from these templates; every product fact in a message
// comes from the product entry passed in, and every capability sentence carries its evidence id.
export const sign = (owner) => `\n\n${owner.voice.sign_off}`;

export function firstTouch(p, company, product, owner, template) {
  const body = `Hi ${p.name.split(' ')[0]},\n\n${template.text.replace('{company}', company.name).replace('{builds}', company.builds).replace('{delivers}', product.delivers).replace('{name}', product.name)}${sign(owner)}`;
  return { subject: `${company.name}: ${product.name.toLowerCase()}`, body };
}
export function followup(p, n, template, product, owner) {
  return { subject: `Re: ${product.name.toLowerCase()} (${n})`, body: `Hi ${p.name.split(' ')[0]},\n\n${template.text.replace('{delivers}', product.delivers).replace('{name}', product.name.toLowerCase())}${sign(owner)}` };
}
export const DEFAULT_TEMPLATES = {
  'first-touch-v1': 'I offer teams like {company} ({builds}) one thing: {delivers} Would a short call to see whether it fits your backlog be useful?',
  'followup-v1': 'Following up on my note about {name}. If it is not a fit, a one-word no is fine and I will not write again.',
};
export function claimLines(product, ids) {
  return ids.map((id) => product.evidence.find((e) => e.claim_id === id)).filter(Boolean).map((e) => `- ${e.claim} (evidence: ${e.claim_id})`).join('\n');
}
export function limitLines(product, ids) {
  return ids.map((id) => product.limits.find((l) => l.id === id)).filter(Boolean).map((l) => `- ${l.text}`).join('\n');
}
