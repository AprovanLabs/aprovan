import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

export const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts })?.trim();

/** Packs the built package and returns the tarball's path. */
export function pack() {
  const dir = mkdtempSync(join(tmpdir(), 'rules-sandbox-'));
  const [out] = JSON.parse(
    sh('npm', [
      'pack',
      '--json',
      '--ignore-scripts',
      '--pack-destination',
      dir,
    ]),
  );
  return join(dir, out.filename);
}
