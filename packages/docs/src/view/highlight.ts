/** A colored range of code. Kinds are the `hl-*` classes in the styles. */
export type Token = [from: number, to: number, kind: string];

/** Languages offered for a code block. */
export const LANGUAGES = [
  'ts',
  'tsx',
  'js',
  'jsx',
  'json',
  'yaml',
  'bash',
  'python',
  'go',
  'rust',
  'html',
  'css',
  'markdown',
];

const WORDS = new Set(
  'as async await break case catch class const continue def default defer do elif else enum export extends false fn for from func function go if impl import in interface is lambda let match mut new nil none None null package pass pub raise return self static struct switch this throw true True False try type typeof var while with yield'.split(
    ' ',
  ),
);
const HASH = /^(py|python|ya?ml|sh|bash|zsh|shell|toml|rb|ruby)$/u;
const CODE =
  /^(m?[jt]sx?|[cm]ts|[jt]avascript|typescript|jsonc?|json5|go|golang|rs|rust|s?css|c|cpp|java|swift|kotlin|sql)$/u;
const C_LIKE =
  /(\/\/.*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\])*`?)|(\b\d[\w.]*)|([A-Za-z_$][\w$]*)/gu;
const HASHED =
  /((?:^|(?<=\s))#.*)|("(?:\\.|[^"\\\n])*"?|'[^'\n]*'?)|(\b\d[\w.]*)|([A-Za-z_][\w-]*)/gmu;

/** A small highlighter for hosts that bring none. */
export function highlight(code: string, lang = ''): Token[] {
  const name = lang.toLowerCase();
  const hashed = HASH.test(name);
  if (!code || code.length > 60_000 || !(hashed || CODE.test(name))) return [];
  const out: Token[] = [];
  for (const m of code.matchAll(hashed ? HASHED : C_LIKE)) {
    const end = m.index + m[0].length;
    const kind = m[1]
      ? 'c'
      : m[2]
        ? code[end] === ':'
          ? 'p'
          : 's'
        : m[3]
          ? 'n'
          : code[end] === ':' && hashed
            ? 'p'
            : WORDS.has(m[0])
              ? 'k'
              : code[end] === '('
                ? 'f'
                : '';
    if (kind) out.push([m.index, end, kind]);
  }
  return out;
}
