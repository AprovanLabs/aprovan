// Releases this package as a GitHub release tarball. With --npm, publishes
// that same tarball from the GitHub release to npm. Dry run unless --yes.
import { readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pack, pkg, scratch, sh } from './pack.mjs';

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
const url = (file) =>
  `https://github.com/${repo}/releases/download/${tag}/${file}`;

// A real release stops at the first problem. A dry run lists them all.
const problems = [];
const problem = (why) => {
  if (yes) {
    console.error(`Not releasing: ${why}`);
    process.exit(1);
  }
  problems.push(why);
};
const attempt = (why, fn) => {
  try {
    return fn();
  } catch {
    problem(why);
    return undefined;
  }
};
const quiet = { stdio: ['ignore', 'pipe', 'ignore'] };

if (git('status', '--porcelain')) problem('the working tree has changes');
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main')
  problem('check out main');
const commit = git('rev-parse', 'HEAD');
const remote = attempt('cannot reach origin', () =>
  git('ls-remote', 'origin', 'refs/heads/main', `refs/tags/${tag}*`),
);
const refs = new Map(
  (remote ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t').reverse()),
);
if (remote !== undefined && refs.get('refs/heads/main') !== commit)
  problem('HEAD differs from origin/main');
// An annotated tag lists its commit as `^{}`.
const tagged = refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`);

attempt('gh is missing or not signed in', () =>
  sh('gh', ['auth', 'status'], quiet),
);
if (npm) {
  attempt('npm is not signed in', () => sh('npm', ['whoami'], quiet));
  if (!tagged) problem(`cut the GitHub release ${tag} first`);
} else if (tagged) {
  problem(`${tag} already exists; raise the version`);
}

/** Downloads the tarball attached to the existing GitHub release. */
function released() {
  const dir = scratch();
  sh('gh', [
    'release',
    'download',
    tag,
    '--repo',
    repo,
    '--dir',
    dir,
    '--pattern',
    '*.tgz',
  ]);
  const files = readdirSync(dir);
  if (files.length !== 1) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`${tag} has ${files.length} tarballs`);
  }
  const tarball = join(dir, files[0]);
  const inside = JSON.parse(
    sh('tar', ['-xzOf', tarball, 'package/package.json']),
  );
  if (inside.name !== pkg.name || inside.version !== pkg.version) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`${tag} holds ${inside.name}@${inside.version}`);
  }
  return tarball;
}

let tarball =
  npm && tagged ? attempt(`cannot download ${tag}`, released) : undefined;
const reused = tarball !== undefined;
if (!reused) {
  sh('pnpm', ['check'], { stdio: 'inherit' });
  tarball = pack();
}
const file = basename(tarball);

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
      `Install with \`npm install ${pkg.name}@${url(file)}\``,
      '--latest=false',
    ];

try {
  const from = reused ? `the tarball of ${tag}` : commit.slice(0, 12);
  console.log(`\n${pkg.name}@${pkg.version} from ${from}`);
  console.log(
    `Consumers install: "${pkg.name}": "${npm ? pkg.version : url(file)}"`,
  );
  if (yes) {
    sh(cmd, rest, { stdio: 'inherit' });
  } else {
    console.log(
      `Dry run. With --yes this would run:\n  ${cmd} ${rest.map((a) => JSON.stringify(a)).join(' ')}`,
    );
    if (problems.length)
      console.log(
        `It would refuse now:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
      );
  }
} finally {
  rmSync(dirname(tarball), { recursive: true, force: true });
}
