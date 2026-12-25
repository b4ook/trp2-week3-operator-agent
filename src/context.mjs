// Context assembly: builds one agent's context for one step from its recipe. Each source has a
// form, a size cap and a priority. Pinned sources are never dropped; when the total is over the
// budget, `low` sources are dropped first (in recipe order), then `high` sources are cut to fit.
// The result records what entered, from where, and its measured size, for the trace.
import { tokens } from './util.mjs';

export const TIER_CAP = { economy: 800, standard: 2000, strong: 4000 }; // context tokens a tier is given

export function assemble(recipe, provided, { tier }) {
  const budget = Math.min(recipe.budget_tokens, TIER_CAP[tier] ?? recipe.budget_tokens);
  const parts = recipe.sources.map((src) => {
    let text = provided[src.name] ?? '';
    if (typeof text !== 'string') text = JSON.stringify(text);
    let t = tokens(text);
    let wasCut = false;
    if (t > src.max_tokens) { text = cut(text, src.max_tokens); t = tokens(text); wasCut = true; }
    return { name: src.name, from: src.from, priority: src.priority, text, tokens: t, dropped: false, cut: wasCut };
  });
  let total = parts.reduce((a, p) => a + p.tokens, 0);
  for (const p of parts) {
    if (total <= budget) break;
    if (p.priority === 'low' && p.tokens > 0) { total -= p.tokens; p.dropped = true; p.text = ''; p.tokens = 0; }
  }
  for (const p of parts) {
    if (total <= budget) break;
    if (p.priority === 'high' && p.tokens > 0) {
      const room = Math.max(0, p.tokens - (total - budget));
      const before = p.tokens;
      p.text = cut(p.text, room); p.tokens = tokens(p.text); p.cut = true;
      total -= before - p.tokens;
    }
  }
  const sections = Object.fromEntries(parts.filter((p) => !p.dropped).map((p) => [p.name, p.text]));
  return {
    sections,
    budget,
    total,
    manifest: parts.map(({ name, from, priority, tokens: t, dropped, cut: c }) => ({ name, from, priority, tokens: t, dropped, cut: c })),
  };
}

function cut(text, maxTokens) {
  const maxChars = Math.max(0, maxTokens * 4);
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 12)) + ' …[cut]';
}
