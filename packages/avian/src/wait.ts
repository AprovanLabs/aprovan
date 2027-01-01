// Durations and retry policies for durable waits.
import { AgentError } from '@utdk/agent';

type Args = Record<string, any>;

const MAX_WAIT = 366 * 86_400_000;
const MAX_TRIES = 10;
/** Shorter waits happen in place. */
export const INLINE_MS = 2000;

const UNITS: Record<string, number> = {
  ms: 1,
  s: 1000,
  sec: 1000,
  second: 1000,
  m: 60_000,
  min: 60_000,
  minute: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hour: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  w: 604_800_000,
  week: 604_800_000,
};
const bad = (m: string): AgentError => new AgentError(m, 400);

/** Milliseconds from a number or text such as `90s` or `1h 30m`. */
export function duration(v: unknown, name = 'for'): number {
  let ms = NaN;
  if (typeof v === 'number') ms = v;
  else if (typeof v === 'string') {
    const t = v.trim().toLowerCase().slice(0, 100);
    if (/^\d+(\.\d+)?$/u.test(t)) ms = Number(t);
    else {
      const part = /(\d+(?:\.\d+)?)\s*([a-z]+)\s*,?\s*/guy;
      let total = 0;
      let at = 0;
      for (let m; (m = part.exec(t)); at = part.lastIndex) {
        const unit = [m[2]!, m[2]!.replace(/s$/u, '')]
          .filter((u) => Object.hasOwn(UNITS, u))
          .map((u) => UNITS[u])[0];
        if (!unit) break;
        total += Number(m[1]) * unit;
      }
      if (t && at === t.length) ms = total;
    }
  }
  if (!Number.isFinite(ms) || ms < 0)
    throw bad(`${name} should be a duration such as "30s", "2h", or "1d"`);
  if (ms > MAX_WAIT) throw bad(`${name} can be a year at most`);
  return Math.round(ms);
}

export function wakeAt(a: Args, now: number): number {
  const span = a.for ?? a.ms;
  if (span !== undefined) return now + duration(span);
  if (a.until === undefined)
    throw bad('sleep needs { for: "30m" } or { until }');
  const at =
    typeof a.until === 'number' ? a.until : Date.parse(String(a.until));
  if (!Number.isFinite(at)) throw bad('until should be a date and time');
  if (at - now > MAX_WAIT) throw bad('until can be a year away at most');
  return at;
}

export interface Retry {
  attempts: number;
  delay: number;
  backoff: number;
}

export function retryOf(v: unknown): Retry {
  const a: Args = typeof v === 'number' ? { attempts: v } : ((v ?? {}) as Args);
  const attempts = Number(a.attempts ?? 3);
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > MAX_TRIES)
    throw bad(`attempts should be a whole number from 1 to ${MAX_TRIES}`);
  const backoff = Number(a.backoff ?? 2);
  if (!(backoff >= 1 && backoff <= 10))
    throw bad('backoff should be between 1 and 10');
  return {
    attempts,
    delay: a.delay === undefined ? 1000 : duration(a.delay, 'delay'),
    backoff,
  };
}

/** Whether trying again could change this failure. */
export const passing = (e: { status: number; code: string }): boolean =>
  !['not_connected', 'permission_denied', 'cancelled'].includes(e.code) &&
  (e.status >= 500 || [408, 409, 425, 429].includes(e.status));

export const gap = (p: Retry, tried: number): number =>
  Math.min(86_400_000, Math.round(p.delay * p.backoff ** (tried - 1)));
