// Reads two common slips in generated documents: unquoted lists such as
// `options=["a", "b"]`, and `::When{...}` ... `::` meant as a container.
// Offsets stay those of the original source.
import { readProps, type Json } from './json.js';
import { endOf, startOf, type Raw } from './markdown.js';

const OPENER = /^[ \t>]*:{2,}[A-Za-z][\w-]*(?:\[[^\]\n]*\])?\{.*\}[ \t]*\r?$/u;
const LIST = /([\w-]+)=(\[.*?\])/gu;
const WRAPPERS = ['When', 'Each', 'Callout', 'notes'];
const CLOSER = /(?:^|\r?\n)[ \t]*::[ \t]*$/u;
const MASK = '\uE000';

/** Hides unquoted lists, which the directive syntax refuses. */
export function mask(text: string): string {
  if (!text.includes('=[')) return text;
  let fence = '';
  return text
    .split('\n')
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
      if (f) {
        if (!fence) fence = f;
        else if (f[0] === fence[0] && f.length >= fence.length) fence = '';
        return line;
      }
      return fence
        ? line
        : line.replace(OPENER, (l) =>
            l.replace(
              LIST,
              (_, k: string, v: string) =>
                `${k}="${MASK.repeat(v.length - 2)}"`,
            ),
          );
    })
    .join('\n');
}

function listOf(raw: string): Json[] {
  try {
    const v = readProps(`v: ${raw}`)['v'];
    if (Array.isArray(v)) return v;
  } catch {
    // Read below as comma-separated text.
  }
  return raw
    .slice(1, -1)
    .split(',')
    .map((s) => s.trim());
}

/** The lists `mask` hid on the opening line at `at`. */
export function maskedLists(
  text: string,
  at: number,
  end: number,
  attributes: Record<string, string>,
): [string, Json[]][] {
  const hidden = Object.keys(attributes).filter((k) =>
    attributes[k]!.includes(MASK),
  );
  if (!hidden.length) return [];
  return [...text.slice(at, end).matchAll(LIST)]
    .filter((m) => hidden.includes(m[1]!))
    .map((m) => [m[1]!, listOf(m[2]!)]);
}

/** Containers read from `::Name` ... `::`, with where their body ends. */
export const regrouped = new WeakMap<Raw, number>();

function shift(n: Raw, by: number): Raw {
  if (n.position) {
    n.position.start.offset! += by;
    n.position.end.offset! += by;
  }
  n.children?.forEach((c) => shift(c, by));
  return n;
}

const wraps = (n: Raw): boolean =>
  n.type === 'leafDirective' && WRAPPERS.includes(n.name ?? '');

export function regroup(
  list: Raw[],
  text: string,
  read: (text: string) => Raw[],
): Raw[] {
  const out: Raw[] = [];
  for (let i = 0; i < list.length; i++) {
    const n = list[i]!;
    if (wraps(n)) {
      let j = i + 1;
      let close = -1;
      for (; j < list.length && j < i + 40; j++) {
        const x = list[j]!;
        if ((x.type === 'heading' && (x.depth ?? 6) <= 2) || wraps(x)) break;
        const hit =
          x.type === 'paragraph' &&
          CLOSER.exec(text.slice(startOf(x), endOf(x)));
        if (hit) {
          close = startOf(x) + hit.index;
          break;
        }
      }
      if (close >= 0) {
        const inner = list.slice(i + 1, j);
        const from = startOf(list[j]!);
        const rest = text.slice(from, close);
        if (rest.trim()) inner.push(...read(rest).map((c) => shift(c, from)));
        const label = n.children?.length
          ? [{ ...n, type: 'paragraph', data: { directiveLabel: true } }]
          : [];
        const whole: Raw = {
          ...n,
          type: 'containerDirective',
          children: [...label, ...inner],
          position: {
            start: { offset: startOf(n) },
            end: { offset: endOf(list[j]!) },
          },
        };
        regrouped.set(whole, close);
        out.push(whole);
        i = j;
        continue;
      }
    }
    if (n.type === 'containerDirective' && n.children)
      n.children = regroup(n.children, text, read);
    out.push(n);
  }
  return out;
}
