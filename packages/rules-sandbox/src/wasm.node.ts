import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

export const loadWasm = async (): Promise<Uint8Array> =>
  readFile(createRequire(import.meta.url).resolve('quickjs-wasi/quickjs.wasm'));
