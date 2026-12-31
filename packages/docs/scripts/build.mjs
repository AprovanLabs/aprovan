// Bundles the library with its dependencies into one file that needs
// nothing from its environment, and collects their licenses.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: {
    index: 'src/index.ts',
    'board-model': 'src/board/index.ts',
    data: 'src/data/index.ts',
  },
  outdir: 'dist',
  // One shared chunk keeps a single DocError class across entries.
  splitting: true,
  bundle: true,
  format: 'esm',
  // The worker condition avoids both Node built-ins and the DOM.
  platform: 'neutral',
  conditions: ['worker'],
  mainFields: ['module', 'main'],
  target: 'es2022',
  minifySyntax: true,
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

const outside = Object.values(metafile.outputs).flatMap((o) =>
  o.imports.filter((i) => i.external),
);
if (outside.length)
  throw new Error(
    `The bundle imports ${outside.map((i) => i.path).join(', ')}`,
  );

const dirs = new Set();
for (const file of Object.keys(metafile.inputs)) {
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(file);
  if (m) dirs.add(join(root, m[1]));
}
const notices = [...dirs]
  .map((dir) => {
    const { name, version, license } = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf8'),
    );
    const file = readdirSync(dir).find((f) => /^licen[sc]e/iu.test(f));
    const text =
      file && existsSync(join(dir, file))
        ? readFileSync(join(dir, file), 'utf8').trim()
        : `License: ${license}`;
    return `## ${name} ${version}\n\n${text}\n`;
  })
  .sort();
writeFileSync(
  join(root, 'dist/THIRD-PARTY-NOTICES.md'),
  `# Bundled dependencies\n\n${notices.join('\n')}`,
);
