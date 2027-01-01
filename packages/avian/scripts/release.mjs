// Releases Avian as a GitHub release tarball and a container image.
// Dry run unless --yes.
//
//   pnpm --filter @aprovan/avian release [--no-image] [--yes]
import { basename } from 'node:path';
import { pack, pkg, sh } from './pack.mjs';

const args = process.argv.slice(2).filter((a) => a !== '--');
const unknown = args.filter((a) => !['--yes', '--no-image'].includes(a));
if (unknown.length) {
  console.error(
    `Unknown option ${unknown[0]}\nUsage: pnpm release [--no-image] [--yes]`,
  );
  process.exit(2);
}
const yes = args.includes('--yes');
const withImage = !args.includes('--no-image');

const repo = 'AprovanLabs/aprovan';
const tag = `avian-v${pkg.version}`;
const image = `ghcr.io/aprovanlabs/avian:${pkg.version}`;
const git = (...a) => sh('git', a);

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
const loud = { stdio: 'inherit' };

if (git('status', '--porcelain')) problem('the working tree has changes');
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main')
  problem('check out main');
const commit = git('rev-parse', 'HEAD');
const remote = attempt('cannot reach origin', () =>
  git('ls-remote', 'origin', 'refs/heads/main', `refs/tags/${tag}`),
);
const refs = new Map(
  (remote ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t').reverse()),
);
if (remote !== undefined && refs.get('refs/heads/main') !== commit)
  problem('HEAD differs from origin/main');
if (refs.has(`refs/tags/${tag}`))
  problem(`${tag} already exists; raise the version`);
attempt('gh is missing or not signed in', () =>
  sh('gh', ['auth', 'status'], quiet),
);
const docker =
  withImage &&
  attempt('docker is not running', () => sh('docker', ['version'], quiet));

sh('pnpm', ['test'], loud);
const tarball = pack();
const file = basename(tarball);
const top = git('rev-parse', '--show-toplevel');
if (docker)
  sh('docker', ['build', '-f', 'packages/avian/Dockerfile', '-t', image, '.'], {
    ...loud,
    cwd: top,
  });

const url = `https://github.com/${repo}/releases/download/${tag}/${file}`;
const notes = [
  '```bash',
  `curl -fsSL ${url} | tar -xz`,
  'node avian/bin/avian.mjs demo',
  '```',
  ...(withImage ? ['', `Container image: \`${image}\``] : []),
].join('\n');
const steps = [
  ...(withImage ? [['docker', 'push', image]] : []),
  [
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
    `Avian ${pkg.version}`,
    '--notes',
    notes,
    '--latest=false',
  ],
];

console.log(`\nAvian ${pkg.version} from ${commit.slice(0, 12)}: ${tarball}`);
if (yes) for (const [cmd, ...rest] of steps) sh(cmd, rest, loud);
else {
  console.log('Dry run. With --yes this would run:');
  for (const s of steps)
    console.log(`  ${s.map((a) => JSON.stringify(a)).join(' ')}`);
  if (problems.length)
    console.log(
      `It would refuse now:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
}
