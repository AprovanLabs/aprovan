// Triggers start runs of a bot on a schedule or when a webhook is called.
import { randomBytes } from 'node:crypto';
import { AgentError, isTerminal, type AgentRun } from '@utdk/agent';
import { NAME } from './bots.js';
import { cron } from './cron.js';
import type { Args, Avian } from './core.js';
import type { Store } from './store.js';

export interface Trigger {
  name: string;
  bot: string;
  /** Five cron fields. Without it, the trigger is a webhook. */
  cron?: string;
  /** IANA time zone for `cron`. Default UTC. */
  zone?: string;
  /** What each run is asked to do. */
  input?: string;
  /** Runs of this trigger share this session. */
  session?: string;
  /** Start even while the previous run is unfinished. */
  overlap?: boolean;
  paused?: boolean;
  /** Where a webhook is called. The path is the secret. */
  hook?: string;
  next?: string;
  last?: { at: string; run?: string; skipped?: string };
}

export interface Triggers {
  list(): Trigger[];
  get(name: string): Trigger | undefined;
  /** Creates or replaces a trigger. */
  put(name: string, trigger: Partial<Trigger>): Trigger;
  remove(name: string): boolean;
  /** Starts the trigger's run now. */
  fire(name: string, data?: string): Promise<AgentRun>;
  /** Receives a webhook call. */
  receive(secret: string, body: string, key?: string): Promise<AgentRun>;
  /** Fires schedules that are due. */
  tick(now?: number): Promise<void>;
  /** Fires schedules as they come due, until `stop`. */
  start(): void;
  stop(): void;
}

const MAX_TRIGGERS = 100;
const MAX_INPUT = 20_000;
const MAX_DATA = 40_000;
const TICK_MS = 15_000;
const iso = (t: number): string => new Date(t).toISOString();
const bad = (m: string): AgentError => new AgentError(m, 400);

export function openTriggers(store: Store, avian: Avian): Triggers {
  let timer: NodeJS.Timeout | undefined;
  const firing = new Set<string>();
  const get = (name: string): Trigger | undefined =>
    store.get<Trigger>('triggers', String(name));
  const list = (): Trigger[] => store.keys('triggers').map((k) => get(k)!);
  const save = (t: Trigger): Trigger => {
    store.put('triggers', t.name, t);
    return t;
  };
  const nextOf = (t: Trigger, after: number): string | undefined => {
    if (!t.cron || t.paused) return undefined;
    const at = cron(t.cron, t.zone).next(after);
    return at === undefined ? undefined : iso(at);
  };
  /** Records an outcome on the trigger as it is now. */
  const note = (name: string, last: Trigger['last']): void => {
    const t = get(name);
    if (t) save({ ...t, last: { ...last!, run: last!.run ?? t.last?.run } });
  };
  const unhook = (t?: Trigger): void => {
    if (t?.hook) store.drop('hooks', t.hook.slice(7));
  };

  const fire = async (
    t: Trigger,
    data?: string,
    key?: string,
  ): Promise<AgentRun> => {
    const at = iso(Date.now());
    const idempotencyKey = key && `trigger:${t.name}:${key}`.slice(0, 200);
    const skip = (why: string, status: number): never => {
      note(t.name, { at, skipped: why });
      throw new AgentError(why, status);
    };
    if (firing.has(t.name)) skip('Its previous run is still starting', 409);
    firing.add(t.name);
    try {
      if (!t.overlap && t.last?.run) {
        const prev = await avian.get({ id: t.last.run });
        if (prev && !isTerminal(prev.status)) {
          if (key && (prev.meta?.metadata as Args)?.delivery === key)
            return prev;
          skip('Its previous run is still going', 409);
        }
      }
      const input = [
        t.input ??
          (t.cron
            ? `The schedule ${t.name} fired.`
            : `The webhook ${t.name} was called.`),
        data?.trim() ? `Data received:\n${data.slice(0, MAX_DATA)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      try {
        const run = await avian.run({
          input,
          background: true,
          providerOptions: { bot: t.bot },
          metadata: { trigger: t.name, ...(key ? { delivery: key } : {}) },
          ...(t.session ? { session: t.session } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
        });
        note(t.name, { at, run: run.id });
        return run;
      } catch (e) {
        return skip((e as Error).message, (e as AgentError).status || 500);
      }
    } finally {
      firing.delete(t.name);
    }
  };

  const tick = async (now = Date.now()): Promise<void> => {
    for (const t of list()) {
      if (!t.next || Date.parse(t.next) > now) continue;
      // Times missed while Avian was off fire once.
      const { next, ...rest } = t;
      const after = nextOf(t, now);
      save({ ...rest, ...(after ? { next: after } : {}) });
      await fire(t, undefined, next).catch(() => undefined);
    }
  };

  return {
    list,
    get,
    put: (name, given) => {
      if (typeof name !== 'string' || !NAME.test(name))
        throw bad('A trigger name uses lowercase letters, digits, - and _');
      if (!given || typeof given !== 'object')
        throw bad('A trigger is an object');
      const g = given as Args;
      const old = get(name);
      if (!old && list().length >= MAX_TRIGGERS)
        throw new AgentError(
          `Avian keeps at most ${MAX_TRIGGERS} triggers`,
          409,
        );
      if (typeof g.bot !== 'string' || !avian.bots.get(g.bot))
        throw bad(`No bot ${String(g.bot ?? '').slice(0, 60)}`);
      const t: Trigger = { name, bot: g.bot };
      for (const [k, max] of [
        ['cron', 200],
        ['zone', 60],
        ['input', MAX_INPUT],
        ['session', 200],
      ] as const) {
        const v = g[k];
        if (v === undefined || v === null || v === '') continue;
        if (typeof v !== 'string' || v.length > max)
          throw bad(`${k} must be text of at most ${max} characters`);
        t[k] = v;
      }
      for (const k of ['overlap', 'paused'] as const)
        if (g[k] === true) t[k] = true;
      if (t.zone && !t.cron) throw bad('zone goes with cron');
      if (t.cron) {
        let at: number | undefined;
        try {
          at = cron(t.cron, t.zone).next(Date.now());
        } catch (e) {
          throw bad((e as Error).message);
        }
        if (at === undefined) throw bad('That schedule never fires');
        if (!t.paused) t.next = iso(at);
      } else
        t.hook = old?.hook ?? `/hooks/${randomBytes(24).toString('base64url')}`;
      if (old?.last) t.last = old.last;
      return store.together(() => {
        unhook(old);
        if (t.hook) store.put('hooks', t.hook.slice(7), name);
        return save(t);
      });
    },
    remove: (name) =>
      store.together(() => {
        unhook(get(name));
        return store.drop('triggers', String(name));
      }),
    fire: async (name, data) => {
      const t = get(name);
      if (!t) throw new AgentError(`No trigger ${name}`, 404);
      return fire(t, data);
    },
    receive: async (secret, body, key) => {
      const name = store.get<string>('hooks', secret);
      const t = name && get(name);
      if (!t) throw new AgentError('No such webhook', 404);
      if (t.paused) throw new AgentError('This webhook is paused', 409);
      return fire(t, body, key ? `hook:${key.slice(0, 100)}` : undefined);
    },
    tick,
    start: () => {
      if (timer) return;
      const go = () =>
        void tick().catch((e) => console.error('avian: triggers:', e.message));
      timer = setInterval(go, TICK_MS);
      timer.unref();
      go();
    },
    stop: () => {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
