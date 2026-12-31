import {
  anchorFor,
  briefText,
  locate,
  summarize,
  type BriefInput,
} from '../src/index.js';
import {
  diff,
  fold,
  merge,
  revert,
  settle,
  undoHunks,
  type Step,
} from '../src/index.js';

type Case = Record<string, any>;
const text = (t: any): string | null =>
  t === null
    ? null
    : typeof t === 'string'
      ? t
      : Array.isArray(t)
        ? t.map((l: string) => `${l}\n`).join('')
        : JSON.stringify(t);
const out = (t: string | null, like: any): any => {
  if (t === null) return null;
  if (like && typeof like === 'object' && !Array.isArray(like))
    return JSON.parse(t);
  const l = t.split('\n');
  return l.length > 1 && l.at(-1) === '' ? l.slice(0, -1) : t;
};

export function reviewCase(c: Case): unknown {
  const o = c['path'] ? { path: c['path'] as string } : {};
  if (c['base'] !== undefined) {
    const m = merge(text(c['base'])!, text(c['mine'])!, text(c['theirs'])!, o);
    return {
      text: out(m.text, c['base']),
      ...(m.conflicts.length
        ? {
            conflicts: m.conflicts.map(({ kind, key, mine, theirs }) => ({
              kind,
              key,
              mine,
              theirs,
            })),
            settledTheirs: out(settle(m, 'theirs'), c['base']),
          }
        : {}),
    };
  }
  if (c['steps']) {
    const steps: Step[] = c['steps'].map((s: Case) => ({
      before: text(s['before']),
      after: text(s['after']),
    }));
    if (!('current' in c)) {
      const f = fold(steps, o);
      return { before: out(f.before, ''), after: out(f.after, '') };
    }
    const r = revert(text(c['current']), steps, o);
    return {
      text: out(r.text, ''),
      ...(r.conflicts.length
        ? {
            conflicts: r.conflicts.map(({ kind, mine, theirs, absent }) => ({
              kind,
              mine,
              theirs,
              ...(absent ? { absent } : {}),
            })),
          }
        : {}),
    };
  }
  const [a, b] = [text(c['before']), text(c['after'])];
  const d = diff(a, b, o);
  const board = String(c['path']).endsWith('.excalidraw');
  return {
    summary: d.summary,
    hunks: d.hunks.map(({ id: _i, span: _s, was: _w, before, after, ...h }) =>
      board && h.scope === 'element' ? h : { ...h, before, after },
    ),
    ...(c['undo']
      ? {
          undone: out(
            undoHunks(
              a!,
              b!,
              (c['undo'] as number[]).map((i) => d.hunks[i]!.id),
              o,
            ),
            c['after'],
          ),
        }
      : {}),
  };
}

export function feedbackCase(c: Case): unknown {
  const o = c['path'] ? { path: c['path'] as string } : {};
  if (c['brief']) {
    const b: BriefInput = {
      ...c['brief'],
      files: c['brief'].files.map((f: Case) => ({
        ...f,
        before: text(f['before']),
        after: text(f['after']),
      })),
    };
    return { summary: summarize(b), text: briefText(b).split('\n') };
  }
  if (c['source']) {
    const anchor = anchorFor(text(c['source'])!, c['target'], o);
    const now = text(c['in'])!;
    const l = locate(now, anchor, o);
    return {
      anchor,
      located: l && {
        ...(l.at ? { at: l.at } : {}),
        ...(l.span ? { text: now.slice(l.span.start, l.span.end) } : {}),
      },
    };
  }
  return reviewCase(c);
}
