import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

export const loadWasm = async (): Promise<Uint8Array> =>
  readFile(createRequire(import.meta.url).resolve('quickjs-wasi/quickjs.wasm'));

/** A short, collision-resistant name for exactly these UTF-16 code units. */
export const contentKey = async (text: string): Promise<string> =>
  createHash('sha256').update(text, 'utf16le').digest('base64');
