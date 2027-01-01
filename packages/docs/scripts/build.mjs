// Bundles the library with its dependencies and collects their licenses.
// The core needs nothing from its environment. The views need only the
// peer dependencies.
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const peers = Object.keys(pkg.peerDependencies ?? {});
const isPeer = (path) =>
  peers.some((p) => path === p || path.startsWith(`${p}/`));

const entries = { index: 'src/index.ts', 'board-model': 'src/board/index.ts' };
const tools = {};
for (const [name, target] of Object.entries(pkg.exports))
  if (target.import && name !== '.' && name !== './board-model')
  {
    const file = target.types
      .replace('./dist/types/', 'src/')
      .replace('.d.ts', '.ts');
    (name === './vite' ? tools : entries)[name.slice(2)] = existsSync(
      join(root, file),
    )
      ? file
      : `${file}x`;
  }

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: entries,
  outdir: 'dist',
  // Shared chunks keep one DocError class and one context across entries.
  splitting: true,
  bundle: true,
  format: 'esm',
  // The worker condition avoids both Node built-ins and the DOM.
  platform: 'neutral',
  conditions: ['worker'],
  mainFields: ['module', 'main'],
  target: 'es2022',
  jsx: 'automatic',
  external: peers.flatMap((p) => [p, `${p}/*`]),
  define: { 'process.env.NODE_ENV': '"production"' },
  minifySyntax: true,
  // These CommonJS shims require React, which an ES bundle can't.
  alias: {
    'use-sync-external-store/shim': './scripts/store-shim.mjs',
    'use-sync-external-store/shim/with-selector': './scripts/selector-shim.mjs',
    'use-sync-external-store/shim/index.js': './scripts/store-shim.mjs',
    'use-sync-external-store/shim/with-selector.js': './scripts/selector-shim.mjs',
  },
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

const outside = Object.values(metafile.outputs).flatMap((o) =>
  o.imports.filter((i) => i.external && !isPeer(i.path)),
);
if (outside.length)
  throw new Error(
    `The bundle imports ${outside.map((i) => i.path).join(', ')}`,
  );
for (const f of Object.keys(metafile.outputs))
  if (/__require\(["']react/.test(readFileSync(join(root, f), 'utf8')))
    throw new Error(`${f} requires React at run time`);

// The core must load without any peer.
const needs = (file, seen = new Set()) => {
  if (seen.has(file)) return [];
  seen.add(file);
  return metafile.outputs[file].imports.flatMap((i) =>
    i.external ? [i.path] : needs(i.path, seen),
  );
};
for (const core of ['dist/index.js', 'dist/board-model.js', 'dist/data.js', 'dist/extensions.js', 'dist/sheet-model.js', 'dist/sheet-calc.js', 'dist/widget-def.js', 'dist/pack.js'])
  if (needs(core).length) throw new Error(`${core} imports ${needs(core)}`);

// Build tools run in Node.
await build({
  absWorkingDir: root,
  entryPoints: tools,
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'warning',
});

const styles = [
  'src/view/view.css',
  'src/editor/editor.css',
  'src/canvas/canvas.css',
  'src/sheetview/sheet.css',
  'src/stage/stage.css',
  'src/widgets/widgets.css',
]
  .filter((f) => existsSync(join(root, f)))
  .map((f) => readFileSync(join(root, f), 'utf8'));
writeFileSync(join(root, 'dist/styles.css'), styles.join('\n'));

// The formula engine's wasm, which hosts hand to `initCalc`.
const engine = dirname(createRequire(import.meta.url).resolve('@ironcalc/wasm-xlsx'));
copyFileSync(join(engine, 'wasm_bg.wasm'), join(root, 'dist/ironcalc.wasm'));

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
    const more = join(dir, 'THIRD-PARTY-NOTICES.md');
    const extra = existsSync(more) ? `\n${readFileSync(more, 'utf8').trim()}\n` : '';
    return `## ${name} ${version}\n\n${text}\n${extra}`;
  })
  .sort();
writeFileSync(
  join(root, 'dist/THIRD-PARTY-NOTICES.md'),
  `# Bundled dependencies\n\n${notices.join('\n')}`,
);
