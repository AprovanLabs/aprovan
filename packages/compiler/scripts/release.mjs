// Builds an installable tarball in release/ and checks it the way a consumer
// would. Publishes nothing.
//
//   pnpm --filter @aprovan/patchwork release
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const out = join(root, 'release');
const run = (cwd, cmd, args, quiet) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: quiet ? ['ignore', 'pipe', 'inherit'] : 'inherit' });

run(root, 'pnpm', ['run', 'check']);
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
const [packed] = JSON.parse(run(root, 'npm', ['pack', '--json', '--pack-destination', out], true));
const files = packed.files.map((f) => f.path);
for (const f of ['LICENSE', 'README.md', 'dist/index.js', 'dist/frame.js', 'dist/host.js', 'dist/compile.js'])
  assert.ok(files.includes(f), `${f} is missing from the tarball`);
assert.ok(!files.some((f) => f.includes('fixtures')), 'fixtures leaked into the tarball');

const tarball = join(out, packed.filename);
const app = mkdtempSync(join(tmpdir(), 'patchwork-release-'));
try {
  writeFileSync(join(app, 'package.json'), '{"private":true,"type":"module"}');
  run(app, 'npm', ['install', '--no-audit', '--no-fund', tarball]);
  writeFileSync(
    join(app, 'check.mjs'),
    `import { createRequire } from 'node:module';
import { frameDocument, frameHeaders, manifestFor } from '${name}/frame';
import { mountFrame } from '${name}/host';
import { createFrameCompiler, reactRuntime } from '${name}/compile';
await import('${name}');
createRequire(import.meta.url)('${name}/frame');
const c = createFrameCompiler();
const { code } = await c.compile('export default () => <p>hi</p>');
await c.stop();
const d = frameDocument({ code, runtime: reactRuntime(), manifest: manifestFor('t'), cache: true });
frameHeaders(d.headers);
if (typeof mountFrame !== 'function') throw new Error('no mountFrame');`,
  );
  run(app, process.execPath, ['check.mjs']);
} finally {
  rmSync(app, { recursive: true, force: true });
}
const sum = createHash('sha256').update(readFileSync(tarball)).digest('hex');
writeFileSync(`${tarball}.sha256`, `${sum}  ${packed.filename}\n`);
console.log(`${tarball}\nsha256 ${sum}`);
