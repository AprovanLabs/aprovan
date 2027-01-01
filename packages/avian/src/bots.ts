// Bots: named setups a run can start from.
import { AgentError } from '@utdk/agent';
import type { Store } from './store.js';

export interface Bot {
  name: string;
  title?: string;
  /** One line about what it does. */
  about?: string;
  program: string;
  instructions?: string;
  model?: string;
  /** The only connections it may use, besides the model. Absent means all. */
  uses?: string[];
}

export interface Bots {
  list(): Bot[];
  get(name: string): Bot | undefined;
  /** Creates or replaces a bot. */
  put(name: string, bot: Partial<Bot>): Bot;
  remove(name: string): boolean;
}

export const NAME = /^[a-z0-9][a-z0-9_-]{0,59}$/u;
const MAX_BOTS = 200;
const TEXT = { title: 100, about: 300, instructions: 50_000, model: 200 };

export function openBots(store: Store): Bots {
  const get = (name: string): Bot | undefined =>
    typeof name === 'string' ? store.get<Bot>('bots', name) : undefined;
  return {
    list: () => store.keys('bots').map((k) => get(k)!),
    get,
    put: (name, given) => {
      const bad = (m: string) => new AgentError(m, 400);
      if (typeof name !== 'string' || !NAME.test(name))
        throw bad('A bot name uses lowercase letters, digits, - and _');
      if (!given || typeof given !== 'object' || Array.isArray(given))
        throw bad('A bot is an object');
      if (!get(name) && store.keys('bots').length >= MAX_BOTS)
        throw new AgentError(`Avian keeps at most ${MAX_BOTS} bots`, 409);
      const program = given.program ?? 'default';
      if (typeof program !== 'string' || !NAME.test(program))
        throw bad('That is not a program name');
      const bot: Bot = { name, program };
      for (const [k, max] of Object.entries(TEXT) as [
        keyof typeof TEXT,
        number,
      ][]) {
        const v = given[k];
        if (v === undefined || v === null || v === '') continue;
        if (typeof v !== 'string' || v.length > max)
          throw bad(`${k} must be text of at most ${max} characters`);
        bot[k] = v;
      }
      if (given.uses !== undefined && given.uses !== null) {
        if (
          !Array.isArray(given.uses) ||
          given.uses.length > 100 ||
          given.uses.some((u) => typeof u !== 'string' || !u || u.length > 200)
        )
          throw bad('uses is a list of connection names');
        bot.uses = [...new Set(given.uses)];
      }
      store.put('bots', name, bot);
      return bot;
    },
    remove: (name) => store.drop('bots', String(name)),
  };
}
