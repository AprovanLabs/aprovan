// Builds Registry from the commit pinned in pin.json, because the versions
// this app needs are not on npm. The result is a self-contained tree in
// node_modules here, linked into ../node_modules so that code imports
// `@aprovan/registry-server` and `@utdk/*` by their usual names.
//
//   node registry/build.mjs   build unless the pinned commit is built
//
// REGISTRY_SOURCE=<path or URL> fetches the same commit from elsewhere.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const pin = JSON.parse(readFileSync(join(here, 'pin.json'), 'utf8'));
const modules = join(here, 'node_modules');
const stamp = join(modules, '.commit');
const server = '@aprovan/registry-server';
const apiModules = join(here, '../node_modules');

if (!/^[0-9a-f]{40}$/u.test(pin.commit)) {
  throw new Error('registry/pin.json needs a full 40-character commit.');
}

// pnpm passes its own settings to child processes, and they belong to this repo.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !/^(npm_|pnpm_|NODE_ENV$|NODE_OPTIONS$|INIT_CWD$)/iu.test(k),
  ),
);
Object.assign(env, { CI: 'true', HUSKY: '0', GIT_TERMINAL_PROMPT: '0' });

const run = (cwd, cmd, ...args) =>
  execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });

function link(target, at) {
  mkdirSync(dirname(at), { recursive: true });
  rmSync(at, { recursive: true, force: true });
  symlinkSync(relative(dirname(at), target), at);
}

function build() {
  const source = process.env.REGISTRY_SOURCE || pin.repository;
  const from = existsSync(source) ? resolve(source) : source;
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'registry-'));
  const src = join(work, 'src');
  const tree = join(here, '.staging');
  try {
    mkdirSync(src);
    run(src, 'git', 'init', '-q');
    run(src, 'git', 'fetch', '-q', '--depth', '1', from, pin.commit);
    run(src, 'git', 'checkout', '-q', '--detach', 'FETCH_HEAD');
    const got = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: src,
      encoding: 'utf8',
    }).trim();
    if (got !== pin.commit)
      throw new Error(`Fetched ${got}, not ${pin.commit}`);

    run(
      src,
      'pnpm',
      'install',
      '--frozen-lockfile',
      '--filter',
      `${server}...`,
    );
    run(src, 'pnpm', '--filter', `${server}...`, 'run', 'build');

    rmSync(tree, { recursive: true, force: true });
    // `pnpm deploy` miscomputes paths to targets at another depth.
    const out = join(work, 'out');
    run(src, 'pnpm', '--filter', server, '--prod', 'deploy', out);
    mkdirSync(dirname(join(tree, server)), { recursive: true });
    try {
      renameSync(out, join(tree, server));
    } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      cpSync(out, join(tree, server), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
    const deps = join(tree, server, 'node_modules');
    // pnpm leaves a link back to the source checkout.
    rmSync(join(deps, '.pnpm/node_modules', server), { force: true });
    for (const name of readdirSync(join(deps, '@utdk'))) {
      link(realpathSync(join(deps, '@utdk', name)), join(tree, '@utdk', name));
    }
    writeFileSync(join(tree, '.commit'), `${pin.commit}\n`);
    rmSync(modules, { recursive: true, force: true });
    renameSync(tree, modules);
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(tree, { recursive: true, force: true });
  }
}

function linkIntoApi() {
  for (const scope of ['@aprovan', '@utdk']) {
    for (const name of readdirSync(join(modules, scope))) {
      const at = join(apiModules, scope, name);
      const taken = lstatSync(at, { throwIfNoEntry: false });
      if (taken && existsSync(at) && !realpathSync(at).startsWith(modules)) {
        throw new Error(`${scope}/${name} is already installed.`);
      }
      if (!taken || !existsSync(at)) link(join(modules, scope, name), at);
    }
  }
}

const ready = () =>
  existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === pin.commit;

// Turbo can start two of these at once. The second waits for the first.
function exclusively(work) {
  const lock = join(here, '.lock');
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const age =
        Date.now() -
        (lstatSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 15 * 60_000) rmSync(lock, { recursive: true, force: true });
      else spawnSync('sleep', ['1']);
    }
  }
  try {
    work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

if (!ready())
  exclusively(() => {
    if (ready()) return;
    build();
    console.log(`Registry ${pin.commit} is ready in ${modules}`);
  });
linkIntoApi();
