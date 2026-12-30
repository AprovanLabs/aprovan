import { oauthAppsFromEnv } from '@aprovan/registry-server/connections';
import { anyone, group, subjects } from '@aprovan/session';
import { start } from './server.js';

const env = process.env;
const need = (k: string): string => {
  const v = env[k]?.trim();
  if (!v) throw new Error(`Set ${k}`);
  return v;
};

/** `group:<name>`, `subjects:<a>,<b>`, or `anyone`. */
function admission(rule: string) {
  if (rule === 'anyone') return anyone;
  if (rule.startsWith('group:')) return group(rule.slice(6));
  if (rule.startsWith('subjects:'))
    return subjects(
      rule
        .slice(9)
        .split(',')
        .map((s) => s.trim()),
    );
  throw new Error('ADMIT must be group:<name>, subjects:<list>, or anyone');
}

need('CREDENTIALS_CIPHER_SECRET');
const app = await start({
  dir: env.DATA_DIR ?? '/data',
  origin: need('ORIGIN'),
  site: need('SITE_URL'),
  issuer: need('OIDC_ISSUER'),
  clientId: need('OIDC_CLIENT_ID'),
  admit: admission(need('ADMIT')),
  oauthApps: oauthAppsFromEnv(env),
  ...(env.WORKSPACE_URL
    ? {
        workspace: {
          url: env.WORKSPACE_URL,
          group: env.WORKSPACE_GROUP || 'workspace',
        },
      }
    : {}),
});
const port = Number(env.PORT ?? 4000);
app.server.listen(port, env.HOST ?? '0.0.0.0', () =>
  console.log(`listening on ${port}`),
);
for (const s of ['SIGTERM', 'SIGINT'])
  process.once(s, () => void app.close().finally(() => process.exit(0)));
