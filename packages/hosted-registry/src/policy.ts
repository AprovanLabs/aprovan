// What Aprovan's hosted Registry offers and how much each account may use.
import {
  appFor,
  type Apps,
  type HostAdapter,
} from '@aprovan/registry-server/connections';
import type { Store } from './store.js';

export const LIMITS = {
  connections: 10,
  tokens: 5,
  tokenLife: 90 * 86_400_000,
  callsPerDay: 1000,
  allCallsPerDay: 50_000,
  rps: 2,
  burst: 10,
  concurrent: 4,
  allConcurrent: 16,
  resultBytes: 1_000_000,
  responseBytes: 5_000_000,
  bodyBytes: 256_000,
  historyDays: 30,
};
export type Limits = typeof LIMITS;

export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Per-account rate and concurrency, and daily quotas kept in storage. */
export class Quota {
  private buckets = new Map<string, { left: number; at: number }>();
  private running = new Map<string, number>();
  private total = 0;

  constructor(
    private store: Store,
    readonly limits: Limits = LIMITS,
  ) {}

  charge(tenant: string): void {
    const l = this.limits;
    const now = Date.now();
    const b = this.buckets.get(tenant) ?? { left: l.burst, at: now };
    b.left = Math.min(l.burst, b.left + ((now - b.at) / 1000) * l.rps);
    b.at = now;
    if (this.buckets.size > 10_000) this.buckets.clear();
    this.buckets.set(tenant, b);
    if (b.left < 1)
      throw new Refusal(
        429,
        'rate_limited',
        'Too many calls at once. Try again in a moment.',
      );
    if (this.store.used(tenant) >= l.callsPerDay)
      throw new Refusal(
        429,
        'rate_limited',
        `You've used today's ${l.callsPerDay} calls. The limit resets at midnight UTC.`,
      );
    if (this.store.usedByAll() >= l.allCallsPerDay)
      throw new Refusal(
        429,
        'rate_limited',
        'The service has reached its daily limit. Try again tomorrow.',
      );
    b.left -= 1;
    this.store.count(tenant);
  }

  async run<T>(tenant: string, work: () => Promise<T>): Promise<T> {
    const mine = this.running.get(tenant) ?? 0;
    if (mine >= this.limits.concurrent)
      throw new Refusal(
        429,
        'rate_limited',
        `At most ${this.limits.concurrent} calls can run at once.`,
      );
    if (this.total >= this.limits.allConcurrent)
      throw new Refusal(
        503,
        'unavailable',
        'The service is busy. Try again in a moment.',
      );
    this.running.set(tenant, mine + 1);
    this.total++;
    try {
      return await work();
    } finally {
      this.total--;
      const left = this.running.get(tenant)! - 1;
      if (left) this.running.set(tenant, left);
      else this.running.delete(tenant);
    }
  }
}

export function hostAdapter(quota: Quota, apps: Apps): HostAdapter {
  const l = quota.limits;
  return {
    name: 'Aprovan Registry',
    // Only providers with fixed addresses.
    offers: (p) => p.kind !== 'adapter',
    policy: () => ({
      // The daily quota is counted per account in `charge`.
      limits: { rps: l.rps, burst: l.burst },
      maxConnections: l.connections,
      maxResultBytes: l.resultBytes,
      editableLimits: false,
      servers: false,
      advanced: false,
    }),
    charge: ({ tenant }) => quota.charge(tenant),
    oauthApp: (_tenant, provider) => appFor(apps, provider),
    oauthApps: () => Object.values(apps),
    message: (reason, { namespace }) =>
      reason === 'not_connected'
        ? `${namespace} is not connected. Connect it on your account page.`
        : undefined,
  };
}
