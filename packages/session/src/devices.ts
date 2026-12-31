// Sessions for apps on a person's devices. The app sends the person to the
// browser, the person approves there, and the app trades a one-time code for
// a token. PKCE ties the code to the app that asked for it.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Admit, Identity } from './index.js';

type Maybe<T> = T | Promise<T>;

/** A connected device, as people see it. */
export interface Device {
  id: string;
  name: string;
  identity: Identity;
  /** Epoch milliseconds. */
  createdAt: number;
  usedAt: number;
  /** When the session ends unless it is used before then. */
  until: number;
}

/** Where device sessions live. Keys are hashes of tokens. */
export interface DeviceStore {
  get(key: string): Maybe<Device | undefined>;
  put(key: string, device: Device): Maybe<void>;
  delete(key: string): Maybe<void>;
  list(): Maybe<[string, Device][]>;
}

/** What an app asks for when it opens the browser. */
export interface DeviceRequest {
  /** The device's name, chosen by the app. */
  name: string;
  /** Base64url SHA-256 of the app's secret verifier. */
  challenge: string;
  state: string;
  /** Where the browser takes the code. */
  redirect: string;
}

export type DeviceFailure =
  | 'invalid' // The request is malformed or names a redirect not allowed.
  | 'expired' // The code is unknown, used, stale, or doesn't match.
  | 'refused' // `admit` said no.
  | 'full'; // Too many devices are connected.

export class DeviceError extends Error {
  constructor(
    readonly code: DeviceFailure,
    message: string,
  ) {
    super(message);
    this.name = 'DeviceError';
  }
}

export interface DevicesOptions {
  store: DeviceStore;
  /** Asked on approval, on exchange, and on every request. */
  admit: Admit;
  /** Mixed into keys. Changing it ends every device session. */
  scope?: string;
  /** How long an unused session lasts. Default 30 days. */
  idle?: number;
  /**
   * App addresses that may receive a code, such as `com.example.app:/auth`.
   * Loopback addresses `http://127.0.0.1:<port>/...` and `http://[::1]:...`
   * are always accepted.
   */
  redirects?: string[];
  /** Starts every token, so leaked ones are recognizable. */
  prefix?: string;
  /** Most devices connected at once. Default 50. */
  limit?: number;
  now?: () => number;
}

export interface Devices {
  /** Reads and checks the query of the address the app opened. */
  request(query: URLSearchParams): DeviceRequest;
  /** After the person approves. Returns where to send the browser. */
  approve(request: DeviceRequest, who: Identity): Promise<string>;
  /** After the person declines. Returns where to send the browser. */
  deny(request: DeviceRequest): string;
  /** Trades a code for a token. Each code works once. */
  exchange(o: {
    code: unknown;
    verifier: unknown;
    redirect: unknown;
  }): Promise<{ token: string; device: Device }>;
  /** The device holding this `Authorization` header. Renews its session. */
  get(authorization: string | undefined): Promise<Device | null>;
  list(): Promise<Device[]>;
  /** Ends one device's session. False when there is none. */
  revoke(id: string): Promise<boolean>;
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();
const random = (n = 32): string => randomBytes(n).toString('base64url');
const DAY = 86_400_000;
const CODE_LIFE = 120_000;
const MAX_CODES = 200;

/** Device sessions in memory, for tests and short-lived processes. */
export function memoryDevices(): DeviceStore {
  const all = new Map<string, Device>();
  return {
    get: (k) => all.get(k),
    put: (k, d) => void all.set(k, d),
    delete: (k) => void all.delete(k),
    list: () => [...all],
  };
}

const loopback = (to: string): boolean =>
  /^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{3,4}\/[\w/-]{0,100}$/u.test(to) &&
  Number(/:(\d+)\//u.exec(to)![1]) <= 65535;

const invalid = (why: string): DeviceError => new DeviceError('invalid', why);

export function createDevices(o: DevicesOptions): Devices {
  if (typeof o.admit !== 'function')
    throw new Error('Device sign-in needs an admit rule');
  const prefix = o.prefix ?? '';
  if (!/^[\w-]{0,20}$/u.test(prefix)) throw new Error('Bad token prefix');
  const redirects = new Set(o.redirects ?? []);
  for (const r of redirects)
    if (!/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+:\/[\w/-]*$/u.test(r))
      throw new Error(`Use a reverse-domain app address, not ${r}`);
  const idle = o.idle ?? 30 * DAY;
  const limit = o.limit ?? 50;
  const now = o.now ?? Date.now;
  const touch = Math.min(3_600_000, idle / 10);
  const key = (token: string): string =>
    digest(`device:${o.scope ?? ''}:${token}`).toString('hex');
  const codes = new Map<
    string,
    { request: DeviceRequest; who: Identity; until: number }
  >();

  const check = (r: Partial<Record<keyof DeviceRequest, unknown>>) => {
    const str = (v: unknown): string => (typeof v === 'string' ? v : '');
    const name = str(r.name)
      .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 60);
    const challenge = str(r.challenge);
    const state = str(r.state);
    const redirect = str(r.redirect);
    if (!name) throw invalid('The device has no name');
    if (!/^[\w-]{43}$/u.test(challenge))
      throw invalid('The sign-in request is incomplete');
    if (!/^[\w.~-]{16,128}$/u.test(state))
      throw invalid('The sign-in request is incomplete');
    if (!loopback(redirect) && !redirects.has(redirect))
      throw invalid('That app cannot receive a sign-in from here');
    return { name, challenge, state, redirect };
  };
  const back = (r: DeviceRequest, q: Record<string, string>): string =>
    `${r.redirect}?${new URLSearchParams({ ...q, state: r.state })}`;
  const live = async (): Promise<[string, Device][]> => {
    const out: [string, Device][] = [];
    for (const [k, d] of await o.store.list()) {
      if (d.until > now() && (await o.admit(d.identity))) out.push([k, d]);
      else await o.store.delete(k);
    }
    return out;
  };
  const admit = async (who: Identity): Promise<void> => {
    if (!(await o.admit(who)))
      throw new DeviceError('refused', 'This account has no access');
    if ((await live()).length >= limit)
      throw new DeviceError(
        'full',
        `Disconnect a device first. At most ${limit} can be connected.`,
      );
  };

  return {
    request: (q) =>
      check({
        name: q.get('name'),
        challenge: q.get('challenge'),
        state: q.get('state'),
        redirect: q.get('redirect'),
      }),
    async approve(given, who) {
      const request = check(given);
      await admit(who);
      for (const [k, c] of codes) if (c.until <= now()) codes.delete(k);
      if (codes.size >= MAX_CODES) codes.delete(codes.keys().next().value!);
      const code = random();
      codes.set(digest(code).toString('hex'), {
        request,
        who,
        until: now() + CODE_LIFE,
      });
      return back(request, { code });
    },
    deny: (given) => back(check(given), { error: 'access_denied' }),
    async exchange({ code, verifier, redirect }) {
      const stale = new DeviceError(
        'expired',
        'That sign-in expired. Start again.',
      );
      if (typeof code !== 'string' || typeof verifier !== 'string') throw stale;
      const k = digest(code).toString('hex');
      const c = codes.get(k);
      codes.delete(k);
      if (
        !c ||
        c.until <= now() ||
        c.request.redirect !== redirect ||
        !/^[\w.~-]{43,128}$/u.test(verifier) ||
        !timingSafeEqual(
          digest(verifier),
          Buffer.from(c.request.challenge, 'base64url'),
        )
      )
        throw stale;
      await admit(c.who);
      const token = prefix + random();
      const at = now();
      const device: Device = {
        id: random(12),
        name: c.request.name,
        identity: c.who,
        createdAt: at,
        usedAt: at,
        until: at + idle,
      };
      await o.store.put(key(token), device);
      return { token, device };
    },
    async get(authorization) {
      const token = /^Bearer ([\w-]{43,63})$/u.exec(authorization ?? '')?.[1];
      if (!token?.startsWith(prefix)) return null;
      const k = key(token);
      const d = await o.store.get(k);
      if (!d) return null;
      const at = now();
      if (!(d.until > at) || !(await o.admit(d.identity))) {
        await o.store.delete(k);
        return null;
      }
      if (at - d.usedAt < touch) return d;
      // It may have been revoked while `admit` ran.
      if (!(await o.store.get(k))) return null;
      const next = { ...d, usedAt: at, until: at + idle };
      await o.store.put(k, next);
      return next;
    },
    list: async () =>
      (await live()).map(([, d]) => d).sort((a, b) => b.usedAt - a.usedAt),
    async revoke(id) {
      const hit = (await o.store.list()).find(([, d]) => d.id === id);
      if (hit) await o.store.delete(hit[0]);
      return Boolean(hit);
    },
  };
}
