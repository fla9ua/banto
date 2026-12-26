// Token prices and the cost of agents.
// ---------- Prices ----------
import { totalSpan } from './judge.mjs';

// USD per million tokens: input, 5-minute cache write, 1-hour cache write, cache read, output.
// Source: https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-26).
export const PRICES_CHECKED = '2026-12-26';
const OPUS_5 = [5, 6.25, 10, 0.5, 25];
const OPUS_55 = [4, 5, 8, 0.2, 20];
const SONNET_55 = [2, 2.5, 4, 0.1, 10];
const PRICES = {
  'claude-fable-5-2': [8, 10, 16, 0.2, 40],
  'claude-fable-5-1': [10, 12.5, 20, 0.25, 50],
  'claude-fable-5': [10, 12.5, 20, 1, 50],
  'claude-opus-5-6': OPUS_55,
  'claude-opus-5-5': OPUS_55,
  'claude-opus-5': OPUS_5,
  'claude-opus-4-8': OPUS_5,
  'claude-opus-4-7': OPUS_5,
  'claude-opus-4-6': OPUS_5,
  'claude-opus-4-5': OPUS_5,
  'claude-sonnet-5-6': SONNET_55,
  'claude-sonnet-5-5': SONNET_55,
  'claude-sonnet-5': [2, 2.5, 4, 0.2, 10],
  'claude-sonnet-4-6': [3, 3.75, 6, 0.3, 15],
  'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5],
  'claude-haiku-4-5': [1, 1.25, 2, 0.1, 5],
};
// Haiku 5.5 charges more when one request's prompt (input plus cache reads and writes) is over this.
const LONG_PROMPT = 100_000;
const LONG_PRICES = { 'claude-haiku-5-5': [0.5, 0.625, 1, 0.05, 2.5] };
// Fast mode input and output prices. Cache prices rise by the same factor as input.
const FAST_PRICES = {
  'claude-fable-5-2': [16, 80],
  'claude-opus-5-6': [8, 40],
  'claude-opus-5-5': [8, 40],
  'claude-opus-5': [10, 50],
};
const US_FACTOR = 1.1; // inference_geo "us", on Claude 4.6 and later
const NO_US_PRICE = ['claude-opus-4-5', 'claude-haiku-4-5'];
const SEARCH_USD = 10 / 1000; // per web search request

// The prices that apply to one response, or null when they are not known.
function ratesOf({ model, input, cacheRead, cacheWrite, fast, us }) {
  const id = String(model).replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');
  if (!Object.hasOwn(PRICES, id)) return null;
  const long = LONG_PRICES[id] && input + cacheRead + cacheWrite > LONG_PROMPT;
  let [inPrice, write5m, write1h, read, outPrice] = long ? LONG_PRICES[id] : PRICES[id];
  if (fast) {
    if (!Object.hasOwn(FAST_PRICES, id)) return null;
    const factor = FAST_PRICES[id][0] / inPrice;
    [inPrice, write5m, write1h, read] = [inPrice, write5m, write1h, read].map((p) => p * factor);
    outPrice = FAST_PRICES[id][1];
  }
  return { inPrice, write5m, write1h, read, outPrice, factor: us && !NO_US_PRICE.includes(id) ? US_FACTOR : 1 };
}

// The same cost by kind of token. It adds up to costOf().
export function costPartsOf(response) {
  const rates = ratesOf(response);
  if (!rates) return null;
  const { input, output, cacheRead, cacheWrite, cacheWrite1h = 0, searches = 0 } = response;
  const oneHour = Math.min(cacheWrite1h, cacheWrite);
  const usd = (tokens) => (tokens / 1e6) * rates.factor;
  return {
    cacheRead: usd(cacheRead * rates.read),
    cacheWrite: usd((cacheWrite - oneHour) * rates.write5m + oneHour * rates.write1h),
    output: usd(output * rates.outPrice),
    input: usd(input * rates.inPrice),
    search: searches * SEARCH_USD,
  };
}

// Cost of one response in USD, or null when the price is not known.
export function costOf(response) {
  const parts = costPartsOf(response);
  return parts && Object.values(parts).reduce((sum, part) => sum + part, 0);
}

const tokensOf = (r) => r.input + r.output + r.cacheRead + r.cacheWrite;
// Which copy of one response to count when two records have it: the fuller one, then the one priced first.
const preferred = (a, b) => tokensOf(a) > tokensOf(b) || (tokensOf(a) === tokensOf(b) && (a.checked ?? '') < (b.checked ?? ''));

// Time spent, and tokens and estimated cost per model, for some agents. Each response (id) counts once.
export function usageOf(agents) {
  const seen = new Map();
  for (const a of agents) {
    for (const [id, row] of a.usage ?? []) if (!seen.has(id) || preferred(row, seen.get(id))) seen.set(id, row);
  }
  const spans = agents.flatMap((a) => a.spans ?? []);
  if (!seen.size && !spans.length) return null;
  const models = new Map();
  // Costs are added response by response, because some prices depend on the single request.
  for (const response of seen.values()) {
    const { model, input, output, cacheRead, cacheWrite } = response;
    const sum = models.get(model) ?? { model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    // A saved response already has its amount.
    const cost = response.cost ?? costOf(response);
    // A model with any response of unknown price gets no amount at all, rather than a low one.
    sum.cost = cost === null || sum.cost === null ? null : sum.cost + cost;
    sum.input += input;
    sum.output += output;
    sum.cacheRead += cacheRead;
    sum.cacheWrite += cacheWrite;
    models.set(model, sum);
  }
  const list = [...models.values()].sort((a, b) => a.model.localeCompare(b.model));
  const priced = list.filter((m) => m.cost !== null);
  return {
    activeMs: totalSpan(spans),
    models: list,
    cost: priced.length ? priced.reduce((total, m) => total + m.cost, 0) : null,
    unpriced: priced.length < list.length,
  };
}
