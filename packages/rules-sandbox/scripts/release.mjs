// Releases this package as a GitHub release tarball, or to npm with --npm.
// Both carry the same tarball. Dry run unless --yes is given.
import { rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { pack, pkg, sh } from './pack.mjs';

const args = process.argv.slice(2).filter((a) => a !== '--');
const unknown = args.filter((a) => !['--yes', '--npm'].includes(a));
if (unknown.length) {
  console.error(
    `Unknown option ${unknown[0]}\nUsage: pnpm release [--npm] [--yes]`,
  );
  process.exit(2);
}
const yes = args.includes('--yes');
const npm = args.includes('--npm');

const repo = 'AprovanLabs/aprovan';
const tag = `rules-sandbox-v${pkg.version}`;
const git = (...a) => sh('git', a);

if (yes) {
  const stop = (why) => {
    console.error(`Not releasing: ${why}`);
    process.exit(1);
  };
  if (git('status', '--porcelain')) stop('the working tree has changes');
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main')
    stop('check out main');
  git('fetch', '--quiet', 'origin', 'main');
  if (git('rev-parse', 'HEAD') !== git('rev-parse', 'FETCH_HEAD'))
    stop('main differs from origin/main');
}

sh('pnpm', ['check'], { stdio: 'inherit' });
const tarball = pack();
const file = basename(tarball);
const commit = git('rev-parse', 'HEAD');

const [cmd, ...rest] = npm
  ? ['npm', 'publish', tarball, '--access', 'public']
  : [
      'gh',
      'release',
      'create',
      tag,
      tarball,
      '--repo',
      repo,
      '--target',
      commit,
      '--title',
      `${pkg.name} ${pkg.version}`,
      '--notes',
      `Install with \`npm install ${pkg.name}@https://github.com/${repo}/releases/download/${tag}/${file}\``,
      '--latest=false',
    ];
const spec = npm
  ? pkg.version
  : `https://github.com/${repo}/releases/download/${tag}/${file}`;

try {
  console.log(`\n${pkg.name}@${pkg.version} from ${commit.slice(0, 12)}`);
  console.log(`Consumers install: "${pkg.name}": "${spec}"`);
  if (yes) {
    sh(cmd, rest, { stdio: 'inherit' });
  } else {
    console.log(
      `Dry run. With --yes this would run:\n  ${cmd} ${rest.map((a) => JSON.stringify(a)).join(' ')}`,
    );
  }
} finally {
  rmSync(dirname(tarball), { recursive: true, force: true });
}
