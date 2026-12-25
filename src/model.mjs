// The model provider, the router and the cost meter.
//
// The default provider is a deterministic scripted model: each skill decides with plain rules and
// writes text from templates, and the provider reports usage as a model API would (in the
// Responses API shape, with cached input). No paid model is called by default. Tokens are an
// estimate (4 characters per token) of what entered the context and what was written.
//
// Shadow prices: the owner budgets model spend with these per-tier prices (USD per million tokens).
// They are the owner's budgeting figures, not a provider's price list, and no money was spent.
export const SHADOW_PRICES = {
  economy: { input: 0.2, cached_input: 0.02, output: 0.8 },
  standard: { input: 1.0, cached_input: 0.1, output: 4.0 },
  strong: { input: 3.0, cached_input: 0.3, output: 15.0 },
};
const TIER_ORDER = ['economy', 'standard', 'strong'];

// Router: the tier for a step is the record's tier raised to its floor. Release flag
// `router_floor_key` names the field the router reads (interim S1: v1 read `floor` after the key was
// renamed to `min_tier`, so the floor came back empty and pricing steps ran on economy).
export function route(record, step, flags) {
  const base = record.model.tier;
  const floor = record.model[flags.router_floor_key] ?? null;
  const needsFloor = ['price-question', 'objection', 'pilot', 'discount', 'quote'].includes(step);
  let tier = base;
  if (needsFloor && floor && TIER_ORDER.indexOf(floor) > TIER_ORDER.indexOf(base)) tier = floor;
  return { tier, floor_read: flags.router_floor_key, floor_value: floor };
}

// Usage in the Responses API shape. A stable prefix (instructions + pinned sources) counts as cached.
export function usage(contextTokens, pinnedTokens, outputTokens) {
  return {
    api_version: 'responses',
    input_tokens: contextTokens,
    input_tokens_details: { cached_tokens: Math.min(pinnedTokens, contextTokens) },
    output_tokens: outputTokens,
  };
}

// Cost meter. Release flag `meter_cached_field` names where it reads cached tokens (interim S2: v1
// read the Chat Completions field, got 0, and priced every token as full input).
export function price(u, tier, flags) {
  const p = SHADOW_PRICES[tier];
  let cached;
  if (flags.meter_cached_field === 'by_api_version') cached = u.api_version === 'responses' ? u.input_tokens_details?.cached_tokens ?? 0 : u.prompt_tokens_details?.cached_tokens ?? 0;
  else cached = u.prompt_tokens_details?.cached_tokens ?? 0;
  const fresh = u.input_tokens - cached;
  return (fresh * p.input + cached * p.cached_input + u.output_tokens * p.output) / 1e6;
}

// Optional real model for wording only (never for a price, a date or a rule). Off unless
// OPERATOR_MODEL=claude-cli|anthropic|openrouter is set. The sales week in this repository ran without it.
export async function polish(text) {
  return text;
}
