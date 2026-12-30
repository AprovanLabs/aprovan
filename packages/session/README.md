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
