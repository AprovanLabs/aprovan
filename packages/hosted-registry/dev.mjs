// Runs the service locally with a stand-in sign-in and a stand-in GitHub.
//   pnpm dev
// DEV_SITE=<url> uses a local catalog build as the site.
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { group } from '@aprovan/session';
import { start } from './dist/server.js';
import { fakeIssuer, fakeUpstream } from './test/issuer.mjs';

process.env.CREDENTIALS_CIPHER_SECRET = 'local-development-only-secret-00';
const port = Number(process.env.PORT ?? 4100);
const origin = `http://localhost:${port}`;
const local = `http://localhost:${port + 1}`;
const site = process.env.DEV_SITE ?? `${local}/registry/`;
const people = {
  ada: { email: 'ada@example.com', groups: ['invited'] },
  owner: { email: 'owner@example.com', groups: ['invited', 'workspace'] },
  guest: { email: 'guest@example.com', groups: [] },
};
const idp = fakeIssuer();
const upstream = await fakeUpstream();

const app = await start({
  dir: process.env.DATA_DIR ?? mkdtempSync(join(tmpdir(), 'hosted-dev-')),
  origin,
  site,
  issuer: idp.issuer,
  clientId: idp.clientId,
  fetch: idp.fetch,
  admit: group('invited'),
  workspace: { url: `${local}/workspace`, group: 'workspace' },
  baseUrls: { github: upstream.url },
});
// The library insists on https endpoints, so send the browser here instead.
const [handle] = app.server.listeners('request');
app.server.removeAllListeners('request');
const toLocal = (s) => s.replace(idp.issuer, local);
app.server.on('request', (req, res) => {
  const head = res.writeHead.bind(res);
  const end = res.end.bind(res);
  res.writeHead = (status, h) =>
    head(status, h.location ? { ...h, location: toLocal(h.location) } : h);
  res.end = (body) => end(typeof body === 'string' ? toLocal(body) : body);
  handle(req, res);
});
app.server.listen(port, 'localhost');

createServer((req, res) => {
  const url = new URL(req.url, local);
  const q = url.searchParams;
  if (url.pathname === '/logout')
    return res
      .writeHead(302, { location: q.get('post_logout_redirect_uri') })
      .end();
  if (url.pathname === '/auth' && people[q.get('as')]) {
    const sub = q.get('as');
    return res
      .writeHead(302, {
        location: origin + idp.approve(url.href, { sub, ...people[sub] }),
      })
      .end();
  }
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const body =
    url.pathname === '/auth'
      ? `<h1>Local sign-in</h1>${Object.keys(people)
          .map(
            (p) =>
              `<p><a href="${esc(`${url.pathname}${url.search}&as=${p}`)}">${p}</a></p>`,
          )
          .join('')}`
      : `<h1>Local catalog</h1><p><a href="${origin}/account">Account</a></p>
<p><a href="${origin}/account/connect?provider=github&amp;return=${encodeURIComponent(`${local}/registry/github`)}">Connect GitHub</a></p>
<button id="call">Call github.users.getAuthenticated</button><pre id="out"></pre>
<script>
const host = '${origin}';
const out = document.getElementById('out');
const show = async (p) => { out.textContent = JSON.stringify(await (await p).json(), null, 2); };
show(fetch(host + '/session', { credentials: 'include' }));
document.getElementById('call').onclick = () => show(fetch(host + '/tools/github/users.getAuthenticated', {
  method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{"args":{}}' }));
</script>`;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(
    `<!doctype html><body style="font-family:sans-serif;margin:40px">${body}`,
  );
}).listen(port + 1, 'localhost');
console.log(`Account page: ${origin}/account\nCatalog: ${site}`);
