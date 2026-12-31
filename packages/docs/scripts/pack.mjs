import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

export const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts })?.trim();

export const scratch = () => mkdtempSync(join(tmpdir(), 'docs-'));

/** Packs the built package and returns the tarball's path. */
export function pack() {
  const dir = scratch();
  // The file is found by listing, since npm's JSON output varies by version.
  sh('npm', [
    'pack',
    '--ignore-scripts',
    '--loglevel=error',
    '--pack-destination',
    dir,
  ]);
  const files = readdirSync(dir).filter((f) => f.endsWith('.tgz'));
  if (files.length !== 1)
    throw new Error(`npm pack made ${files.length} tarballs`);
  return join(dir, files[0]);
}
