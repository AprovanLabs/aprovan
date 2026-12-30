// A stand-in OpenID provider and upstream service for tests and local runs.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';

export const issuer = 'https://id.example.com';
export const clientId = 'client';

export function fakeIssuer() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const codes = new Map();
  const fetch = async (u) => {
    if (String(u).endsWith('openid-configuration'))
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/keys`,
        end_session_endpoint: `${issuer}/logout`,
      });
    if (String(u).endsWith('/keys'))
      return Response.json({
        keys: [{ ...publicKey.export({ format: 'jwk' }), kid: '1' }],
      });
    return undefined;
  };
  return {
    issuer,
    clientId,
    /** The callback path and query for a sign-in request. */
    approve(request, who) {
      const q = new URL(request).searchParams;
      const code = randomBytes(8).toString('hex');
      codes.set(code, {
        iss: issuer,
        aud: clientId,
        exp: Date.now() / 1000 + 60,
        nonce: q.get('nonce'),
        email_verified: true,
        ...who,
      });
      return `/auth/callback?${new URLSearchParams({ code, state: q.get('state') })}`;
    },
    async fetch(u, init) {
      const known = await fetch(u);
      if (known) return known;
      const code = new URLSearchParams(String(init?.body)).get('code');
      const claims = codes.get(code);
      codes.delete(code);
      if (!claims) return new Response('', { status: 400 });
      const data = `${enc({ alg: 'RS256', kid: '1' })}.${enc(claims)}`;
      const sig = sign('RSA-SHA256', Buffer.from(data), privateKey);
      return Response.json({
        id_token: `${data}.${sig.toString('base64url')}`,
      });
    },
  };
}

/** Answers like GitHub and echoes the credential it was sent. */
export async function fakeUpstream() {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        login: 'octo',
        path: req.url,
        echo: req.headers.authorization,
      }),
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
