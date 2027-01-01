// Installs the packed tarball into an empty project, offline, and uses it.
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pack, pkg, root, sh } from './pack.mjs';

const tarball = pack();
const app = mkdtempSync(join(tmpdir(), 'rules-sandbox-app-'));
try {
  const files = sh('tar', ['-tzf', tarball]).split('\n');
  for (const f of [
    'README.md',
    'LICENSE',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/host.js',
  ])
    assert.ok(files.includes(`package/${f}`), `missing ${f}`);
  assert.ok(!files.some((f) => /__tests__|scripts\//.test(f)), 'stray files');

  const home = join(app, 'node_modules', pkg.name);
  mkdirSync(home, { recursive: true });
  sh('tar', ['-xzf', tarball, '--strip-components=1', '-C', home]);
  for (const dep of Object.keys(pkg.dependencies))
    symlinkSync(
      realpathSync(join(root, 'node_modules', dep)),
      join(app, 'node_modules', dep),
    );

  writeFileSync(
    join(app, 'worker.mjs'),
    `import { parentPort } from 'node:worker_threads';
import { createSandbox, serveWorker } from '${pkg.name}';
serveWorker(parentPort, createSandbox());`,
  );
  writeFileSync(
    join(app, 'main.mjs'),
    `import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import * as main from '${pkg.name}';
import * as host from '${pkg.name}/host';
assert.equal(host.createSandbox, undefined);
assert.equal(host.createBytecodeCache, undefined);
assert.equal(host.SandboxError, main.SandboxError);
assert.equal(createRequire(import.meta.url)('${pkg.name}').ENGINE, main.ENGINE);

const program = '(s, m, seed) => s + m * seed';
const box = await main.createSandbox();
assert.equal(await main.createRules(box, program).apply(1, 2, 3), 7);
const bytecodeCache = main.createBytecodeCache({ maxBytes: 1 << 20 });
const cached = main.createRules(await main.createSandbox({ bytecodeCache }), program);
assert.equal(await cached.apply(1, 2, 3), 7);
assert.equal(await cached.apply(1, 2, 3), 7);
assert.equal(bytecodeCache.stats().hits, 1);

const worker = host.createWorker(() => host.connectWorker(new Worker(new URL('./worker.mjs', import.meta.url), { resourceLimits: { stackSizeMb: 1 } })));
const rules = host.createRules(worker, program);
assert.deepEqual(await rules.replay(0, [1, 2, 3], 2, { chunk: 2 }), { state: 12, applied: 3 });
await assert.rejects(worker.run('(function f() { return f() + 1; })', []), (e) => e.kind === 'memory');
await assert.rejects(worker.run('(', []), (e) => e instanceof main.SandboxError && e.kind === 'program');

const strict = host.createWorker(
  () => host.connectWorker(new Worker(new URL('./worker.mjs', import.meta.url))),
  { timeoutMs: 300 },
);
await strict.run('() => 1', []);
await assert.rejects(strict.run('() => { for (;;) {} }', [], { ticks: 1e9 }), /too long/);
assert.equal(await strict.run('() => 2', []), 2);
// Left open on purpose: idle workers must not hold the process.`,
  );
  sh(process.execPath, [join(app, 'main.mjs')], {
    cwd: app,
    stdio: 'inherit',
    timeout: 30_000,
  });
  console.log(`Smoke test passed for ${pkg.name}@${pkg.version}`);
} finally {
  rmSync(app, { recursive: true, force: true });
  rmSync(dirname(tarball), { recursive: true, force: true });
}
