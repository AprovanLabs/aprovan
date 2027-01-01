export const loadWasm = async (): Promise<ArrayBuffer> => {
  const res = await fetch(
    new URL('quickjs-wasi/quickjs.wasm', import.meta.url),
  );
  if (!res.ok) throw new Error(`Could not load the engine (${res.status})`);
  return res.arrayBuffer();
};

/**
 * A short, collision-resistant name for exactly these UTF-16 code units.
 * Without `crypto.subtle`, as on pages served over plain HTTP, the text
 * itself is the name.
 */
export const contentKey = async (text: string): Promise<string> => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return text;
  const units = new Uint16Array(text.length);
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
  const digest = new Uint8Array(await subtle.digest('SHA-256', units));
  return String.fromCharCode(...digest);
};
