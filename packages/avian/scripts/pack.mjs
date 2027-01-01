// Assembles a self-contained Avian in out/avian and packs it as a tarball.
// The container image copies the same tree. Run after `pnpm build`.
//
//   node scripts/pack.mjs [--no-tarball]
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
export const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts })?.trim();

const out = join(root, 'out');
const tree = join(out, 'avian');
const server = '@aprovan/registry-server';

function link(target, at) {
  mkdirSync(dirname(at), { recursive: true });
  rmSync(at, { recursive: true, force: true });
  symlinkSync(relative(dirname(at), target), at);
}

/** Drops files nothing reads at run time. */
function slim(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) slim(p);
    else if (/\.(map|d\.[cm]?ts)$/u.test(e.name)) rmSync(p);
  }
}

export function assemble() {
  if (!existsSync(join(root, 'dist/cli.js')))
    throw new Error('Build Avian first');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  sh('pnpm', ['--filter', pkg.name, '--prod', 'deploy', tree], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const modules = join(tree, 'node_modules');
  // pnpm leaves a link back to the source checkout.
  rmSync(join(modules, '.pnpm/node_modules', pkg.name), { force: true });

  const built = join(root, 'registry/node_modules', server);
  const at = join(modules, '.registry');
  cpSync(built, at, { recursive: true, verbatimSymlinks: true });
  link(at, join(modules, server));
  const deps = join(at, 'node_modules/@utdk');
  for (const name of readdirSync(deps))
    link(realpathSync(join(deps, name)), join(modules, '@utdk', name));
  slim(tree);

  const { scripts: _s, devDependencies: _d, files: _f, ...rest } = pkg;
  writeFileSync(
    join(tree, 'package.json'),
    `${JSON.stringify({ ...rest, dependencies: {} }, null, 2)}\n`,
  );
  // Proves the tree stands alone.
  const said = sh(process.execPath, [join(tree, 'bin/avian.mjs'), 'demo'], {
    cwd: out,
    env: { PATH: process.env.PATH, HOME: out },
  });
  if (!said.startsWith('Saved notes/launch.md'))
    throw new Error(`The packed Avian failed its demo: ${said}`);
  return tree;
}

export function pack() {
  assemble();
  const file = join(
    out,
    `avian-${pkg.version}-${process.platform}-${process.arch}.tar.gz`,
  );
  sh('tar', ['-czf', file, '-C', out, 'avian']);
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(process.argv.includes('--no-tarball') ? assemble() : pack());
