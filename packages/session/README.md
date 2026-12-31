# @aprovan/session

Server-side sign-in through an OpenID Connect provider such as Amazon Cognito.
The provider proves who someone is, and the app decides who gets in. The
package has no dependencies.

```ts
import { createSession, group, memoryStore } from '@aprovan/session';

const session = createSession({
  issuer: 'https://id.example.com/pool',
  clientId: 'client-id',
  origin: 'https://app.example.com',
  cookie: 'app',
  store: memoryStore(),
  admit: group('team'),
});

const req = { url: request.url, cookie: request.headers.cookie };
const step = await session.handle(req); // /auth/login and /auth/callback
const who = await session.get(req); // { sub, email, groups } or null
const { cookie, next } = await session.end(req);
```

- Register a public client that uses the authorization code flow with PKCE,
  the callback `<origin>/auth/callback`, and the sign-out address
  `<origin>/auth/signed-out` or `signedOut`.
- `admit` is required and runs at sign-in and on every request. Use `anyone`,
  `group(name)`, `subjects([...])`, `emails([...])`, or `anyOf(...)`.
- Accounts without a verified email are refused. Key records by `sub`.
- The browser holds an `HttpOnly`, `Secure`, `__Host-` cookie. The store keeps
  only its hash. Provider tokens are discarded after sign-in.
- `scope` is mixed into session keys, so changing it ends every session.
- `/auth/login?return=` accepts a path on this origin or a URL on one of the
  `returns` origins. Anything else lands on `home`.
- A failed step carries a `failure` code. The app renders its own page.
- The app still checks the `Origin` of state-changing requests.

## Devices

Apps on a person's devices sign in through the browser and get a token of
their own. This works on top of any sign-in the app already has.

```ts
import { createDevices, memoryDevices } from '@aprovan/session';

const devices = createDevices({ store: memoryDevices(), admit: group('team') });

const request = devices.request(url.searchParams); // show request.name
const to = await devices.approve(request, who); // redirect the browser here
const { token } = await devices.exchange({ code, verifier, redirect });
const device = await devices.get(headers.authorization); // or null
await devices.revoke(device.id);
```

- The app opens a page of yours with `name`, `challenge` (base64url SHA-256 of
  a random verifier), `state`, and `redirect`.
- Always ask the signed-in person before calling `approve`. `deny` returns the
  address for a refusal.
- `redirect` is a loopback address such as `http://127.0.0.1:53124/done`, or
  one of the reverse-domain app addresses in `redirects`.
- A code works once, within two minutes. Pending codes are kept in memory.
- A session lasts while used and ends after `idle`, 30 days by default.
  `scope` ends every device session when it changes.
- The store keeps only token hashes. The app decides which calls a device
  token may make.
