// Server-side sign-in through an OpenID Connect provider, such as Amazon
// Cognito. The provider proves who someone is. The app decides who gets in.
import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto';

/** Who signed in. `sub` is stable. `email` is verified and lowercased. */
export interface Identity {
  sub: string;
  email: string;
  groups: string[];
}

export type Admit = (who: Identity) => boolean | Promise<boolean>;

type Maybe<T> = T | Promise<T>;

export interface StoredSession {
  /** Epoch milliseconds. */
  until: number;
  identity: Identity;
}

/** Where sessions live. Keys are hashes, so a leaked store opens nothing. */
export interface SessionStore {
  get(key: string): Maybe<StoredSession | undefined>;
  put(key: string, session: StoredSession): Maybe<void>;
  delete(key: string): Maybe<void>;
}

/** The parts of a request that sign-in reads. */
export interface SessionRequest {
  /** Path and query, or an absolute URL. */
  url?: string;
  /** The Cookie header. */
  cookie?: string;
}

export type Failure =
  | 'expired' // The flow is missing, stale, or from another browser.
  | 'failed' // The provider's answer did not check out.
  | 'unverified' // The account has no verified email.
  | 'refused' // `admit` said no.
  | 'unavailable'; // The provider did not answer.

/** What a sign-in step sends back to the browser. */
export interface Step {
  status: number;
  /** Where to redirect. */
  location?: string;
  /** Set-Cookie values. */
  cookies: string[];
  /** Present when the step failed and the app should explain why. */
  failure?: Failure;
  /** The account that signed in, or that was refused. */
  identity?: Identity;
  /** For a refusal, where the browser can sign in as someone else. */
  retry?: string;
}

export interface SessionOptions {
  issuer: string;
  clientId: string;
  /** Public origin of the app. The callback is `<origin>/auth/callback`. */
  origin: string;
  /** Names the cookie `__Host-<cookie>`. */
  cookie: string;
  store: SessionStore;
  /** Asked at sign-in and on every request. There is no default. */
  admit: Admit;
  /** Mixed into session keys. Changing it ends every session. */
  scope?: string;
  /** Session lifetime in milliseconds. Default seven days. */
  lifetime?: number;
  /** Path or URL to land on after sign-in. Default `/`. */
  home?: string;
  /** Other origins that `?return=` may lead to. */
  returns?: string[];
  /** Where the provider returns after sign-out. Default `<origin>/auth/signed-out`. */
  signedOut?: string;
  fetch?: typeof fetch;
  onError?: (error: Error) => void;
}

export interface Session {
  /** Handles GET `/auth/login` and `/auth/callback`. Undefined for other paths. */
  handle(req: SessionRequest): Promise<Step | undefined>;
  /** Starts sign-in. `back` is a path on this origin or a URL on an allowed one. */
  begin(back?: string): Promise<Step>;
  get(req: SessionRequest): Promise<Identity | null>;
  /** A stable, non-secret id for this browser's session. */
  id(req: SessionRequest): string;
  /** Ends the session. `next` also signs out at the provider. */
  end(req: SessionRequest): Promise<{ cookie: string; next: string }>;
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();
const random = (): string => randomBytes(32).toString('base64url');
const WEEK = 7 * 86_400_000;

/** Everyone with a verified email. */
export const anyone: Admit = () => true;

/** Members of one group. */
export function group(name: string): Admit {
  if (!name) throw new Error('group() needs a name');
  return (who) => who.groups.includes(name);
}

/** Listed subjects. */
export function subjects(list: readonly string[]): Admit {
  const set = new Set(list.filter(Boolean));
  if (!set.size) throw new Error('subjects() needs at least one subject');
  return (who) => set.has(who.sub);
}

/** Listed email addresses. */
export function emails(list: readonly string[]): Admit {
  const set = new Set(list.map((e) => e.trim().toLowerCase()).filter(Boolean));
  if (!set.size) throw new Error('emails() needs at least one address');
  return (who) => set.has(who.email);
}

/** Whoever any of the rules admits. */
export function anyOf(...rules: Admit[]): Admit {
  if (!rules.length) throw new Error('anyOf() needs at least one rule');
  return async (who) => {
    for (const rule of rules) if (await rule(who)) return true;
    return false;
  };
}

/** Sessions in memory, for tests and short-lived processes. */
export function memoryStore(): SessionStore {
  const all = new Map<string, StoredSession>();
  return {
    get: (k) => all.get(k),
    put(k, s) {
      for (const [key, old] of all) if (old.until < Date.now()) all.delete(key);
      all.set(k, s);
    },
    delete: (k) => void all.delete(k),
  };
}

type Claims = Record<string, unknown>;
const part = (s: string): Claims =>
  JSON.parse(Buffer.from(s, 'base64url').toString()) as Claims;

/** Returns the claims of an RS256 token from one issuer and audience. */
export function verifier(o: {
  issuer: string;
  audience: string;
  jwks: () => string | Promise<string>;
  fetch?: typeof fetch;
}): (token: string) => Promise<Claims | null> {
  let keys: (JsonWebKey & { kid?: string })[] = [];
  let fetched = 0;
  return async (token) => {
    try {
      const [h = '', p = '', s = '', extra] = token.split('.');
      if (extra !== undefined || token.length > 16_384) return null;
      const head = part(h);
      if (head.alg !== 'RS256') return null;
      if (
        Date.now() - fetched > 3_600_000 ||
        (!keys.some((k) => k.kid === head.kid) && Date.now() - fetched > 60_000)
      ) {
        fetched = Date.now();
        const res = await (o.fetch ?? fetch)(await o.jwks(), {
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) fetched = 0;
        else keys = ((await res.json()) as { keys: typeof keys }).keys;
      }
      const jwk = keys.find((k) => k.kid === head.kid);
      if (
        !jwk ||
        !verify(
          'RSA-SHA256',
          Buffer.from(`${h}.${p}`),
          createPublicKey({ key: jwk, format: 'jwk' }),
          Buffer.from(s, 'base64url'),
        )
      )
        return null;
      const c = part(p);
      const now = Date.now() / 1000;
      if (
        c.iss !== o.issuer ||
        ![c.aud].flat().includes(o.audience) ||
        !(Number(c.exp) > now) ||
        Number(c.nbf) > now + 60
      )
        return null;
      return c;
    } catch {
      return null;
    }
  };
}

interface Provider {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

const cookieOf = (req: SessionRequest, name: string): string => {
  for (const piece of (req.cookie ?? '').split(';')) {
    const at = piece.indexOf('=');
    if (at > 0 && piece.slice(0, at).trim() === name) {
      const value = piece.slice(at + 1).trim();
      return /^[\w.-]*$/u.test(value) ? value : '';
    }
  }
  return '';
};
const setCookie = (name: string, value: string, age: number): string =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

const local = (u: URL): boolean =>
  u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);

export function createSession(o: SessionOptions): Session {
  const { issuer, clientId, origin } = o;
  if (!issuer.startsWith('https://') || !clientId)
    throw new Error('Sign-in needs an https issuer and a client id');
  if (typeof o.admit !== 'function')
    throw new Error('Sign-in needs an admit rule');
  if (!/^[\w-]+$/u.test(o.cookie)) throw new Error('Bad cookie name');
  const site = new URL(origin);
  if (site.origin !== origin || !(site.protocol === 'https:' || local(site)))
    throw new Error('Sign-in needs an https origin');

  const name = `__Host-${o.cookie}`;
  const flow = `${name}-flow`;
  const life = o.lifetime ?? WEEK;
  const home = o.home ?? '/';
  const allowed = new Set([origin, ...(o.returns ?? [])]);
  const callback = `${origin}/auth/callback`;
  const signedOut = o.signedOut ?? `${origin}/auth/signed-out`;
  const get: typeof fetch = (u, i) =>
    (o.fetch ?? fetch)(u, {
      ...i,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });

  /** A safe place to return to, or the empty string. */
  const safe = (back: string | null | undefined): string => {
    if (!back || back.length > 1500 || /[\\\u0000-\u001f]/u.test(back))
      return '';
    const relative = back.startsWith('/');
    if (relative && back.startsWith('//')) return '';
    let u: URL;
    try {
      u = new URL(back, origin);
    } catch {
      return '';
    }
    if (!allowed.has(u.origin) || u.username || u.password) return '';
    if (!relative) return /^https?:\/\//u.test(back) ? u.href : '';
    const path = u.pathname + u.search + u.hash;
    return path.startsWith('//') ? '' : path;
  };

  let found: Promise<Provider> | undefined;
  const provider = (): Promise<Provider> =>
    (found ??= (async () => {
      const res = await get(
        `${issuer.replace(/\/$/u, '')}/.well-known/openid-configuration`,
      );
      if (!res.ok) throw new Error(`Discovery failed: ${res.status}`);
      const p = (await res.json()) as Provider;
      if (
        p.issuer !== issuer ||
        ![p.authorization_endpoint, p.token_endpoint, p.jwks_uri].every((u) =>
          u?.startsWith('https://'),
        )
      )
        throw new Error('Discovery returned another issuer');
      return p;
    })().catch((e) => {
      found = undefined;
      throw e;
    }));
  const claims = verifier({
    issuer,
    audience: clientId,
    jwks: async () => (await provider()).jwks_uri,
    ...(o.fetch ? { fetch: o.fetch } : {}),
  });

  const key = (token: string): string =>
    digest(o.scope ? `${o.scope}:${token}` : token).toString('hex');
  const keyOf = (req: SessionRequest): string => {
    const token = cookieOf(req, name);
    return token ? key(token) : '';
  };
  const current = async (req: SessionRequest): Promise<Identity | null> => {
    const k = keyOf(req);
    const s = k ? await o.store.get(k) : undefined;
    if (!s || !(s.until > Date.now())) return null;
    return (await o.admit(s.identity)) ? s.identity : null;
  };

  const leave = async (): Promise<string | undefined> => {
    const end = (await provider().catch(() => null))?.end_session_endpoint;
    if (!end?.startsWith('https://')) return undefined;
    const url = new URL(end);
    url.searchParams.set('client_id', clientId);
    // Cognito names the return address its own way.
    url.searchParams.set(
      url.hostname.endsWith('.amazoncognito.com')
        ? 'logout_uri'
        : 'post_logout_redirect_uri',
      signedOut,
    );
    return url.href;
  };

  const cleared = setCookie(flow, '', 0);
  const fail = (
    status: number,
    failure: Failure,
    more?: Partial<Step>,
  ): Step => ({
    status,
    failure,
    cookies: [cleared],
    ...more,
  });
  const guarded = async (run: () => Promise<Step>): Promise<Step> => {
    try {
      return await run();
    } catch (e) {
      o.onError?.(e as Error);
      return fail(502, 'unavailable');
    }
  };

  const begin = (back?: string): Promise<Step> =>
    guarded(async () => {
      const url = new URL((await provider()).authorization_endpoint);
      const [state, nonce, proof] = [random(), random(), random()];
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: callback,
        scope: 'openid email',
        state,
        nonce,
        code_challenge: digest(proof).toString('base64url'),
        code_challenge_method: 'S256',
      }).toString();
      const to = Buffer.from(safe(back)).toString('base64url');
      return {
        status: 302,
        location: url.href,
        cookies: [setCookie(flow, `${state}.${nonce}.${proof}.${to}`, 600)],
      };
    });

  const finish = (req: SessionRequest, url: URL): Promise<Step> =>
    guarded(async () => {
      const [state, nonce, proof, to = ''] = cookieOf(req, flow).split('.');
      const back = safe(Buffer.from(to, 'base64url').toString()) || home;
      if (await current(req))
        return { status: 302, location: back, cookies: [cleared] };
      const code = url.searchParams.get('code');
      if (
        !state ||
        !nonce ||
        !proof ||
        !code ||
        !timingSafeEqual(
          digest(state),
          digest(url.searchParams.get('state') ?? ''),
        )
      )
        return fail(400, 'expired');
      const res = await get((await provider()).token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: callback,
          code_verifier: proof,
        }).toString(),
      });
      const c = res.ok
        ? await claims(String(((await res.json()) as Claims).id_token ?? ''))
        : null;
      if (
        !c ||
        c.nonce !== nonce ||
        (c.token_use && c.token_use !== 'id') ||
        typeof c.sub !== 'string' ||
        !c.sub
      )
        return fail(400, 'failed');
      const groups = c['cognito:groups'] ?? c.groups;
      const identity: Identity = {
        sub: c.sub,
        email: typeof c.email === 'string' ? c.email.toLowerCase() : '',
        groups: Array.isArray(groups)
          ? groups.filter((g): g is string => typeof g === 'string')
          : [],
      };
      const verified =
        identity.email &&
        (c.email_verified === true || c.email_verified === 'true');
      if (!verified || !(await o.admit(identity)))
        return fail(403, verified ? 'refused' : 'unverified', {
          identity,
          retry: (await leave()) ?? '/auth/login',
        });
      const token = random();
      await o.store.put(key(token), { until: Date.now() + life, identity });
      return {
        status: 302,
        location: back,
        identity,
        cookies: [setCookie(name, token, Math.floor(life / 1000)), cleared],
      };
    });

  return {
    begin,
    get: current,
    id: (req) => {
      const k = keyOf(req);
      return k ? digest(`id:${k}`).toString('base64url') : '';
    },
    async handle(req) {
      const url = new URL(req.url ?? '/', origin);
      if (url.pathname === '/auth/login')
        return begin(url.searchParams.get('return') ?? undefined);
      if (url.pathname === '/auth/callback') return finish(req, url);
      return undefined;
    },
    async end(req) {
      const k = keyOf(req);
      if (k) await o.store.delete(k);
      return {
        cookie: setCookie(name, '', 0),
        next: (await leave()) ?? signedOut,
      };
    },
  };
}

export {
  createDevices,
  DeviceError,
  memoryDevices,
  type Device,
  type DeviceFailure,
  type DeviceRequest,
  type Devices,
  type DevicesOptions,
  type DeviceStore,
} from './devices.js';
