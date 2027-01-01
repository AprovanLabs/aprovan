// Reads `export const name = {...}` from a widget's source without running
// it or needing a TypeScript parser.
import { put, type Json, type Props } from '../json.js';

const bad = (why: string): never => {
  throw new Error(why);
};

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0' };

/** Skips a string, template, or comment at `i`. Returns `i` when none. */
function skip(s: string, i: number): number {
  const c = s[i];
  if (c === '/' && s[i + 1] === '/') {
    const e = s.indexOf('\n', i);
    return e < 0 ? s.length : e;
  }
  if (c === '/' && s[i + 1] === '*') {
    const e = s.indexOf('*/', i + 2);
    return e < 0 ? s.length : e + 2;
  }
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === c) return j + 1;
      else if (s[j] === '\n') return i + 1;
    }
    return i + 1;
  }
  if (c === '`') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '`') return j + 1;
      else if (s[j] === '$' && s[j + 1] === '{') {
        let depth = 0;
        for (j++; j < s.length; j++) {
          const k = skip(s, j);
          if (k !== j) j = k - 1;
          else if (s[j] === '{') depth++;
          else if (s[j] === '}' && --depth === 0) break;
        }
      }
    }
    return s.length;
  }
  return i;
}

/** Where top-level `export` statements start. */
function exportsIn(s: string): number[] {
  const out: number[] = [];
  const re = /export\s/uy;
  for (let i = 0; i < s.length; ) {
    const k = skip(s, i);
    if (k !== i) {
      i = k;
      continue;
    }
    if (s[i] === 'e' && (i === 0 || !/[\w$.]/u.test(s[i - 1]!))) {
      re.lastIndex = i;
      if (re.test(s)) out.push(i);
    }
    i++;
  }
  return out;
}

/** Whether the source exports a function or constant of this name. */
export function exportsName(s: string, name: string): boolean {
  if (!s.includes(name)) return false;
  const re = new RegExp(`export\\s+(?:async\\s+)?(?:function\\s*\\*?\\s*|const\\s+|let\\s+|var\\s+)${name}\\b`, 'uy');
  return exportsIn(s).some((i) => ((re.lastIndex = i), re.test(s)));
}

export const exportsDefault = (s: string): boolean =>
  exportsIn(s).some((i) => /^export\s+(default\b|\{[^}]*\bdefault\b)/u.test(s.slice(i, i + 400))) ||
  exportsName(s, 'mount');

/**
 * The literal value of `export const name = ...`. Undefined when absent.
 * Throws when the value isn't plain data.
 */
export function literalExport(s: string, name: string): Json | undefined {
  if (!s.includes(name)) return undefined;
  const re = new RegExp(`export\\s+const\\s+${name}\\s*(?::[^=]*)?=`, 'uy');
  const at = exportsIn(s).find((i) => ((re.lastIndex = i), re.test(s)));
  if (at === undefined) return undefined;
  let i = re.lastIndex;
  const no = (): never => bad(`${name} must be written as plain values`);
  const space = (): void => {
    for (;;) {
      while (i < s.length && /\s/u.test(s[i]!)) i++;
      if (s[i] === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) i = skip(s, i);
      else return;
    }
  };
  const eat = (c: string): boolean => {
    space();
    if (s[i] !== c) return false;
    i++;
    return true;
  };
  const str = (): string => {
    const q = s[i++]!;
    let out = '';
    while (i < s.length) {
      const c = s[i++]!;
      if (c === q) return out;
      if (q === '`' && c === '$' && s[i] === '{') no();
      if (c !== '\\') {
        out += c;
        continue;
      }
      const e = s[i++] ?? '';
      if (e === 'u') {
        const m = /^(?:\{([0-9a-fA-F]{1,6})\}|([0-9a-fA-F]{4}))/u.exec(s.slice(i, i + 8)) ?? no();
        out += String.fromCodePoint(parseInt((m[1] ?? m[2])!, 16));
        i += m[0].length;
      } else if (e === 'x') {
        out += String.fromCharCode(parseInt(s.slice(i, i + 2), 16));
        i += 2;
      } else if (e !== '\n') out += ESCAPES[e] ?? e;
    }
    return no();
  };
  const match = (r: RegExp): string | undefined => {
    r.lastIndex = i;
    const m = r.exec(s);
    if (m) i = r.lastIndex;
    return m?.[0];
  };
  const value = (depth: number): Json => {
    if (depth > 24) no();
    space();
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') return str();
    if (c === '{') {
      i++;
      const o: Props = {};
      while (!eat('}')) {
        const q = s[i];
        const k = q === '"' || q === "'" ? str() : (match(/[A-Za-z_$][\w$]*|\d+/uy) ?? no());
        if (!eat(':')) no();
        put(o, k, value(depth + 1));
        if (!eat(',')) {
          if (!eat('}')) no();
          break;
        }
      }
      return o;
    }
    if (c === '[') {
      i++;
      const a: Json[] = [];
      while (!eat(']')) {
        a.push(value(depth + 1));
        if (!eat(',')) {
          if (!eat(']')) no();
          break;
        }
      }
      return a;
    }
    const n = match(/[-+]?\s*(?:0[xX][\da-fA-F_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][-+]?\d+)?)/uy);
    if (n) {
      const t = n.replace(/[\s_]/gu, '');
      const v = t.startsWith('-') ? -Number(t.slice(1)) : Number(t.replace(/^\+/u, ''));
      return Number.isFinite(v) ? v : no();
    }
    const w = match(/[A-Za-z_$][\w$]*/uy);
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    return no();
  };
  const v = value(0);
  space();
  if (/^[(.[?+*/|&]/u.test(s[i] ?? '')) no();
  return v;
}
