// What model calls cost, and the daily limits on them.
import { AgentError } from '@utdk/agent';
import type { Args } from './core.js';
import type { Store } from './store.js';

/** Dollars per million tokens: input, cached input, output. */
type Rates = [number, number, number];

// List prices, used when a provider reports no cost.
const RATES: Record<string, Rates> = {
  'grok-4.5': [2, 0.5, 6],
  'grok-4.6': [2, 0.5, 6],
  'grok-4.7': [2, 0.5, 6],
  'claude-fable-5-2': [8, 0.2, 40],
  'claude-haiku-5-5': [0.1, 0.01, 0.5],
  'claude-opus-5-5': [4, 0.2, 20],
  'claude-opus-5-6': [4, 0.2, 20],
  'claude-sonnet-5-5': [2, 0.1, 10],
  'claude-sonnet-5-6': [2, 0.1, 10],
  'gemini-3.1-pro': [2, 0.2, 12],
  'gemini-3.8-flash': [0.75, 0.075, 3.75],
  'gemini-4-argon': [4, 0.2, 20],
  'gemini-4-carbon': [4, 0.2, 20],
  'gemini-4-hydrogen': [1.5, 0.075, 7.5],
  'gemini-4-neon': [3, 0.15, 15],
  'gpt-6-astra': [10, 1, 50],
  'gpt-6-luna': [0.1, 0.01, 0.5],
  'gpt-6-sol': [2, 0.2, 10],
  'gpt-6.1-sol': [2, 0.1, 10],
  'gpt-6.1-terra': [1, 0.05, 5],
  'gpt-6.2-astra': [8, 0.4, 40],
  'gpt-6.2-sol': [2, 0.1, 10],
  'gpt-6.3-astra': [8, 0.4, 40],
};

const norm = (m: string): string =>
  m
    .toLowerCase()
    .replace(/^.*\//u, '')
    .replace(/:.*$/u, '')
    .replace(/[._]/gu, '-');
const TABLE = Object.entries(RATES)
  .map(([k, v]): [string, Rates] => [norm(k), v])
  .sort((a, b) => b[0].length - a[0].length);
const ratesOf = (model: string): Rates | undefined => {
  const m = norm(model);
  return TABLE.find(([k]) => m === k || m.startsWith(`${k}-`))?.[1];
};

const n = (v: unknown): number => Math.max(0, Number(v) || 0);

/** Dollars one chat completion cost: reported, listed, or at `flat`. */
export function costOf(reply: Args, flat: number, asked = ''): number {
  const u: Args = reply?.usage ?? {};
  if (typeof u.cost === 'number' && u.cost >= 0) return u.cost;
  const input = n(u.prompt_tokens);
  let output = n(u.completion_tokens);
  // Some providers count reasoning outside completion tokens.
  if (n(u.total_tokens) > input + output) output = n(u.total_tokens) - input;
  const cached = Math.min(input, n(u.prompt_tokens_details?.cached_tokens));
  const [i, c, o] = ratesOf(String(reply?.model ?? '')) ??
    ratesOf(asked) ?? [flat, flat, flat];
  return ((input - cached) * i + cached * c + output * o) / 1e6;
}

export interface SpendLimits {
  /** Dollars per UTC day. Null is no limit. Default 5. */
  usd?: number | null;
  /** Model calls per UTC day. Null is no limit. Default 400. */
  calls?: number | null;
  /** Dollars per million tokens for models without a known price. Default 5. */
  price?: number;
}

export interface Usage {
  day: string;
  usd: number;
  calls: number;
  limits: { usd: number | null; calls: number | null };
}

export interface Spend {
  usage(): Usage;
  /** Changes limits. Undefined leaves one alone. */
  set(change: Pick<SpendLimits, 'usd' | 'calls'>): Usage;
  /** Why no more model calls may be made today. */
  refusal(): string | undefined;
  /** Counts one call, or throws when a limit is reached. */
  charge(): void;
  /** Records what a reply cost and returns it. */
  record(reply: Args, asked?: string): number;
}

const DEFAULTS = { usd: 5, calls: 400, price: 5 };

function checked(name: string, v: unknown): number | null {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)
    throw new AgentError(`${name} is a positive number, or off`, 400);
  return v;
}

export function openSpend(store: Store, o: SpendLimits = {}): Spend {
  const base = {
    usd: o.usd === undefined ? DEFAULTS.usd : checked('usd', o.usd),
    calls: o.calls === undefined ? DEFAULTS.calls : checked('calls', o.calls),
  };
  const flat =
    o.price === undefined ? DEFAULTS.price : checked('price', o.price)!;
  type Day = { usd: number; calls: number };
  const today = (): string => new Date().toISOString().slice(0, 10);
  const used = (): Day =>
    store.get<Day>('spend', today()) ?? { usd: 0, calls: 0 };
  const chosen = (): Pick<SpendLimits, 'usd' | 'calls'> =>
    store.get('settings', 'spend') ?? {};
  const limits = () => ({ ...base, ...chosen() });
  const add = (usd: number, calls: number): void => {
    const d = used();
    store.put('spend', today(), { usd: d.usd + usd, calls: d.calls + calls });
  };
  for (const day of store.keys('spend').slice(0, -90)) store.drop('spend', day);

  const refusal = (): string | undefined => {
    const d = used();
    const l = limits();
    if (l.usd !== null && d.usd >= l.usd)
      return `Today's $${l.usd} budget is used up`;
    if (l.calls !== null && d.calls >= l.calls)
      return `Today's limit of ${l.calls} model calls is used up`;
    return undefined;
  };
  const usage = (): Usage => ({ day: today(), ...used(), limits: limits() });
  return {
    usage,
    refusal,
    set: (change) => {
      const next = { ...chosen() };
      for (const k of ['usd', 'calls'] as const)
        if (change[k] !== undefined) next[k] = checked(k, change[k]);
      store.put('settings', 'spend', next);
      return usage();
    },
    charge: () => {
      const no = refusal();
      if (no) throw new Error(no);
      add(0, 1);
    },
    record: (reply, asked) => {
      const usd = costOf(reply, flat, asked);
      if (usd) add(usd, 0);
      return usd;
    },
  };
}
