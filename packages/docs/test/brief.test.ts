import { describe, expect, it } from 'vitest';
import { expandBoard, patchBoard } from '../src/board/index.js';
import {
  anchorFor,
  answers,
  briefText,
  diff,
  locate,
  parse,
  setValues,
  summarize,
  undoHunks,
  type BriefInput,
  type Thread,
} from '../src/index.js';

const src = `---
id: d1
title: Proposals
state:
  lookup:
    type: enum
    saved: true
    label: Where should lookup run?
    values: [server, hybrid]
    labels: { server: Server only, hybrid: Hybrid shard }
    default: hybrid
  budget: { type: string, saved: true, label: Budget }
  offline: { type: string, saved: true, label: Offline needs }
---

## Lookup

One API answers every tap. Simple to run, weak offline.

::Option{bind="lookup" value="server"}

A **local index** answers most taps and works offline.

::Option{bind="lookup" value="hybrid"}

## Money

::Input{bind="budget"}

:::When{bind="lookup" is="hybrid"}
::Input{bind="offline"}
:::
`;
const by = { kind: 'person' as const, id: 'u', name: 'Sam' };
const thread = (text: string, more: Partial<Thread> = {}): Thread => ({
  id: text,
  comments: [{ id: 'c', by, text, at: 1 }],
  ...more,
});
const spanIn = (s: string, q: string, from = 0) => ({
  start: s.indexOf(q, from),
  end: s.indexOf(q, from) + q.length,
});
const found = (s: string, a: Parameters<typeof locate>[1], path?: string) => {
  const l = locate(s, a, path ? { path } : {});
  return l?.span ? s.slice(l.span.start, l.span.end) : l;
};

describe('answer changes', () => {
  it('come first and undo one at a time', () => {
    const next = setValues(src, { lookup: 'server', budget: '$500' }).replace(
      'every tap',
      'each tap',
    );
    const d = diff(src, next);
    expect(d.hunks.map((h) => [h.scope, h.at])).toEqual([
      ['answer', 'lookup'],
      ['answer', 'budget'],
      ['block', 'lookup'],
    ]);
    expect(d.hunks[0]).toMatchObject({
      before: 'Unanswered',
      after: 'Server only',
      section: 'Lookup',
      label: 'Answered “Where should lookup run?”',
    });
    expect(
      next.slice(d.hunks[0]!.span!.start, d.hunks[0]!.span!.end),
    ).toContain('::Option');
    expect(d.summary).toBe(
      'Answered “Where should lookup run?” and Budget, and edited Lookup',
    );
    const u = undoHunks(src, next, [d.hunks[1]!.id]);
    expect(u).toBe(setValues(next, { budget: null }));
    expect(
      undoHunks(
        src,
        next,
        d.hunks.map((h) => h.id),
      ),
    ).toBe(src);
  });

  it('stay apart from edits to the question', () => {
    const next = setValues(src, { budget: '$500' }).replace(
      'label: Budget',
      'label: Spend',
    );
    const d = diff(src, next);
    expect(d.hunks.map((h) => h.scope)).toEqual(['answer', 'meta']);
    const state = (i: number) =>
      (parse(undoHunks(src, next, [d.hunks[i]!.id])).meta['state'] as any)
        .budget;
    expect(state(0)).toEqual({ type: 'string', saved: true, label: 'Spend' });
    expect(state(1)).toEqual({
      type: 'string',
      saved: true,
      label: 'Budget',
      value: '$500',
    });
  });

  it('cover whiteboard choices', () => {
    const path = 'b.excalidraw';
    const board = expandBoard({
      elements: [
        {
          id: 'a',
          type: 'rectangle',
          x: 0,
          y: 0,
          label: 'Alpha',
          choice: { group: 'pick', title: 'Which first?' },
        },
        {
          id: 'b',
          type: 'rectangle',
          x: 300,
          y: 0,
          label: 'Beta',
          choice: { group: 'pick' },
        },
      ],
    });
    const next = patchBoard(
      { set: [{ id: 'a', x: 50 }] },
      { prior: setValues(board, { pick: 'a' }, { path }) },
    );
    const d = diff(board, next, { path });
    expect(d.hunks.map((h) => [h.scope, h.at])).toEqual([
      ['answer', 'pick'],
      ['element', 'a'],
    ]);
    expect(d.hunks[0]!.after).toBe('Alpha');
    expect(
      diff(board, undoHunks(board, next, [d.hunks[0]!.id], { path }), {
        path,
      }).hunks.map((h) => h.scope),
    ).toEqual(['element']);
    const kept = undoHunks(board, next, [d.hunks[1]!.id], { path });
    expect(answers(kept, { path })[0]!.value).toBe('a');
    expect(
      summarize({ files: [{ path, before: board, after: next }] }),
    ).toMatchObject({ answers: 1, edits: 1, open: 0 });
    expect(locate(next, anchorFor(board, 'a', { path }), { path })).toEqual({
      at: 'a',
    });
    expect(locate(next, { at: 'zz' }, { path })).toBe(null);
  });
});

describe('anchors', () => {
  it('follow sections and blocks', () => {
    const a = anchorFor(src, 'money');
    expect(a).toEqual({ at: 'money', quote: 'Money' });
    expect(found(`x\n\n${src.slice(src.indexOf('## '))}`, a)).toContain(
      '## Money',
    );
    const b = '::Embed{#hero of="a.tsx"}\n\ntext\n';
    expect(found(`Intro\n\n${b}`, anchorFor(b, 'hero'))).toBe(
      '::Embed{#hero of="a.tsx"}',
    );
    expect(locate('## Other\n\nnothing\n', a)).toBe(null);
  });

  it('survive edits around and inside a passage', () => {
    const a = anchorFor(src, spanIn(src, 'Simple to run, weak offline.'));
    expect(a.at).toBe('lookup');
    const moved = src.replace(
      '## Lookup',
      '## New\n\nSimple to run, weak offline. Or not.\n\n## Lookup',
    );
    expect(locate(moved, a)).toEqual({
      at: 'lookup',
      span: spanIn(moved, a.quote!, moved.indexOf('## Lookup')),
    });
    const edited = src.replace('weak offline', 'poor offline');
    expect(found(edited, a)).toBe('Simple to run, poor offline.');
    const renamed = src.replace('## Lookup', '## Search');
    expect(locate(renamed, a)!.at).toBe('search');
    expect(
      locate(
        src.replace(
          'One API answers every tap. Simple to run, weak offline.',
          'Gone.',
        ),
        a,
      ),
    ).toBe(null);
  });

  it('accept rendered text and other files', () => {
    expect(found(src, { quote: 'A local index answers' })).toBe(
      'A **local index** answers',
    );
    expect(anchorFor(src, 'every tap').quote).toBe('every tap');
    const code =
      'function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n';
    const a = anchorFor(code, spanIn(code, 'return 1;', 20), { path: 'x.ts' });
    const later = `// hi\n${code}`;
    expect(locate(later, a, { path: 'x.ts' })!.span!.start).toBe(
      later.lastIndexOf('return 1;'),
    );
    expect(
      found(
        '{"a": {"b": 2}}',
        anchorFor('{"a": {"b": 1}}', 'a.b', { path: 'x.json' }),
        'x.json',
      ),
    ).toBe('"b": 2');
    expect(locate(src, {})).toBe(null);
  });
});

describe('briefs', () => {
  const after = setValues(src, { lookup: 'server' }).replace(
    'every tap',
    'each tap',
  );
  const input: BriefInput = {
    intent: 'revise',
    note: 'Be brief.',
    files: [{ path: 'docs/p.md', before: src, after }],
    threads: [
      thread('Why?', { file: 'd1', anchor: anchorFor(after, 'lookup') }),
      thread('Old', { resolved: true }),
      thread('Overall fine'),
    ],
  };

  it('summarize', () => {
    expect(summarize(input)).toEqual({
      answers: 1,
      open: 1,
      edits: 1,
      comments: 2,
      text: '1 answer, 1 edit and 2 comments',
    });
    expect(
      summarize({
        files: [
          {
            path: 'p.md',
            before: src,
            after: setValues(src, { lookup: 'hybrid' }),
          },
        ],
      }).open,
    ).toBe(2);
    expect(summarize({ files: [] }).text).toBe('No feedback yet');
  });

  it('read well', () => {
    const t = briefText(input);
    for (const s of [
      '# Please revise: Proposals',
      'Be brief.',
      '**Where should lookup run?** Server only (recommended: Hybrid shard)',
      'On Lookup. **Sam:** Why?',
      '[-every-]{+each+}',
      '- Budget',
      'Overall fine',
    ])
      expect(t).toContain(s);
    expect(t).not.toContain('Old');
    const impl = briefText({
      intent: 'implement',
      files: [
        { path: 'p.md', before: after, after },
        { path: 'gone.md', before: '# Gone\n', after: null },
      ],
    });
    expect(impl).toContain('Earlier answers');
    expect(impl).toContain('Deleted Gone');
  });

  it('stay within the limit', () => {
    const many = Array.from(
      { length: 150 },
      (_, i) => `Paragraph ${i} ${'words '.repeat(30)}`,
    ).join('\n\n');
    const b = {
      ...input,
      files: [
        ...input.files,
        { path: 'big.md', before: 'Start\n', after: `Start\n\n${many}\n` },
      ],
    };
    expect(briefText(b).length).toBeLessThanOrEqual(12000);
    for (const limit of [0, 50, 300, 800, 3000]) {
      const t = briefText({ ...b, limit });
      expect(t.length).toBeLessThanOrEqual(limit);
      if (limit >= 800) expect(t).toContain('Server only');
    }
  });
});
