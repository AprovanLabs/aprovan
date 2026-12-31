// Builds the library and the installable extension bundle.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { EXTENSION_IMPORTS, readExtension } from '@aprovan/docs/extensions';
import manifest from '../manifest.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const common = {
  absWorkingDir: root,
  bundle: true,
  target: 'es2020',
  legalComments: 'none',
  logLevel: 'warning',
};
await build({
  ...common,
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  external: ['@aprovan/docs', '@aprovan/docs/*'],
});
const out = await build({
  ...common,
  entryPoints: ['src/view.tsx'],
  write: false,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  minify: true,
  charset: 'utf8',
  external: EXTENSION_IMPORTS,
  define: { 'process.env.NODE_ENV': '"production"' },
});
const css = await build({
  ...common,
  entryPoints: ['src/style.css'],
  write: false,
  minify: true,
});
const { version } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
const bundle = JSON.stringify({
  manifest: { ...manifest, version },
  code: out.outputFiles[0].text,
  css: css.outputFiles[0].text,
});
readExtension(bundle);
writeFileSync(`${root}dist/books.extension.json`, bundle);
console.log(`books.extension.json: ${Math.round(bundle.length / 1024)} KB`);
