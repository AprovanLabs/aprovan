// Unpacks the tarball into an empty project and runs it with no Node APIs,
// no DOM, and no network.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { pack, pkg, root, scratch, sh } from './pack.mjs';

const tarball = pack();
const app = scratch();
try {
  const files = sh('tar', ['-tzf', tarball]).split('\n');
  for (const f of [
    'README.md',
    'LICENSE',
    'dist/index.js',
    'dist/board-model.js',
    'dist/data.js',
    'dist/view.js',
    'dist/edit.js',
    'dist/board.js',
    'dist/vite.js',
    'dist/styles.css',
    'dist/ironcalc.wasm',
    'dist/extensions.js',
    'dist/THIRD-PARTY-NOTICES.md',
    'dist/types/index.d.ts',
    'spec/README.md',
    'spec/fixtures/parse.json',
  ])
    assert.ok(files.includes(`package/${f}`), `missing ${f}`);
  assert.ok(
    !files.some((f) => /^package\/(src|test|scripts)\//.test(f)),
    'stray files',
  );

  const home = join(app, 'node_modules', pkg.name);
  mkdirSync(home, { recursive: true });
  sh('tar', ['-xzf', tarball, '--strip-components=1', '-C', home]);

  const entry = join(home, 'dist/index.js');
  const docs = await import(pathToFileURL(entry).href);
  assert.equal(docs.kindOf('a.slides.md'), 'deck');
  const boards = await import(
    pathToFileURL(join(home, 'dist/board-model.js')).href
  );
  assert.throws(() => boards.parseBoard('x'), docs.DocError);
  const data = await import(pathToFileURL(join(home, 'dist/data.js')).href);
  assert.throws(() => data.readData('a.json', '{'), docs.DocError);
  assert.equal(
    data.query({ match: '^b' }, 'a.md', data.snapshot({ 'b.md': 'x' })).refs[0],
    'b.md',
  );
  const calc = await import(pathToFileURL(join(home, 'dist/sheet-calc.js')).href);
  await calc.initCalc(readFileSync(join(home, 'dist/ironcalc.wasm')));
  assert.equal(calc.calculate({ tabs: [{ id: 't', title: 'T', rows: [['=1+2']] }] }).grids[0].values[0][0], 3);
  assert.ok(
    createRequire(join(app, 'x.js')).resolve(`${pkg.name}/spec/README.md`),
  );

  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    globalName: 'docs',
    write: false,
    logLevel: 'error',
  });
  const box = vm.createContext({});
  vm.runInContext(outputFiles[0].text, box);
  const result = vm.runInContext(
    `(() => {
      const src = '---\\ntitle: T\\nstate:\\n  n: { default: 1200 }\\n---\\n\\n:var{name="n" format="integer"} &amp; [a](b.md)\\n';
      const doc = docs.parse(src);
      return JSON.stringify([
        docs.describe(doc).title,
        docs.toPlain(doc),
        docs.followMoves(doc, 'a.md', { 'b.md': 'c/b.md' }).includes('(c/b.md)'),
        docs.setMeta(doc, { id: 'x' }).includes('id: x'),
        docs.merge('a\\n\\nb\\n', 'A\\n\\nb\\n', 'a\\n\\nB\\n').text,
        docs.validate(doc).length,
        docs.revOf('abc'),
      ]);
    })()`,
    box,
  );
  assert.deepEqual(JSON.parse(result), [
    'T',
    '# T\n\n1,200 &amp; [a](b.md)\n',
    true,
    true,
    'A\n\nB\n',
    0,
    'ba7816bf8f01',
  ]);

  // The published types stand alone.
  writeFileSync(
    join(app, 'use.mts'),
    `import { parse, merge, type Block } from '${pkg.name}';
import { expandBoard } from '${pkg.name}/board-model';
export const board: string = expandBoard({ elements: [] });
const b: Block = { name: 'Embed', props: { of: 'a.md' } };
export const n: number = parse(merge('', 'a', '').text).children.length + b.name.length;
`,
  );
  sh(
    process.execPath,
    [
      join(root, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--lib',
      'es2022',
      join(app, 'use.mts'),
    ],
    { cwd: app, stdio: 'inherit' },
  );
  console.log(`Smoke test passed for ${pkg.name}@${pkg.version}`);
} finally {
  rmSync(app, { recursive: true, force: true });
  rmSync(dirname(tarball), { recursive: true, force: true });
}
