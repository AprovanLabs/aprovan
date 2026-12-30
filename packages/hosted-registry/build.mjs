// Compiles the server and assembles the account page's assets.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
rmSync(at('dist'), { recursive: true, force: true });
execFileSync('tsc', ['-p', at('tsconfig.json')], { stdio: 'inherit' });
cpSync(at('web'), at('dist/web'), { recursive: true });
// The design tokens shared with the other Aprovan sites.
const theme = readFileSync(at('../ui/src/theme.css'), 'utf8');
const tokens = theme.slice(0, theme.indexOf('@theme'));
const dark = /\.dark\s*\{([^}]*)\}/u.exec(tokens)[1];
writeFileSync(
  at('dist/web/app.css'),
  `${tokens}\n@media (prefers-color-scheme: dark) { :root {${dark}} }\n${readFileSync(at('web/app.css'), 'utf8')}`,
);
