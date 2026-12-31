import { expect, test } from 'vitest';
import {
  parse,
  relink,
  Saves,
  updateBlock,
  type HostFiles,
} from '../src/index.js';
import { expandBoard, patchBoard, shortenBoard } from '../src/board/index.js';

function store(text: string) {
  let n = 1;
  const file = { text, rev: '1' };
  const files: HostFiles = {
    list: async () => [{ path: 'a.md' }],
    read: async () => ({ ...file }),
    write: async (_p, next, base) => {
      if (base !== file.rev)
        throw Object.assign(new Error('stale'), { code: 'conflict' });
      file.text = next;
      file.rev = String(++n);
      return { rev: file.rev };
    },
  };
  return { file, files };
}

test('saves edits and reports conflicts', async () => {
  const { file, files } = store('a\n\nb\n');
  const s = new Saves(files).saver('a', 'a.md', { ...file });
  s.edit('A\n\nb\n');
  expect(s.state.status).toBe('dirty');
  await s.flush();
  expect(file.text).toBe('A\n\nb\n');
  // A stale read is ignored.
  s.receive({ text: 'a\n\nb\n', rev: '1' }, '2');
  expect(s.text).toBe('A\n\nb\n');
  s.edit('mine\n');
  await files.write!('a.md', 'theirs\n', '2');
  await s.flush();
  expect(s.state.status).toBe('conflict');
  await s.overwrite();
  expect(file.text).toBe('mine\n');
  let shown = '';
  s.onShow = (t) => (shown = t);
  s.receive({ text: 'new\n', rev: '9' });
  expect(shown).toBe('new\n');
  // Going back to earlier content right away counts too.
  s.receive({ text: 'a\n\nb\n', rev: '1' });
  expect(shown).toBe('a\n\nb\n');
});

test('merges whiteboard edits', async () => {
  const base = expandBoard({
    elements: [
      { id: 'a', type: 'rectangle', x: 0, y: 0 },
      { id: 'b', type: 'rectangle', x: 300, y: 0 },
    ],
  });
  const { file, files } = store(base);
  const s = new Saves(files).saver('w', 'w.excalidraw', { ...file });
  s.edit(patchBoard({ set: [{ id: 'a', y: 50 }] }, { prior: base }));
  await files.write!(
    'w',
    patchBoard({ set: [{ id: 'b', y: 70 }] }, { prior: base }),
    '1',
  );
  await s.flush();
  await s.flush();
  expect(shortenBoard(file.text).map((e) => e.y)).toEqual([50, 70]);
});

test('keeps edits that could not be saved', async () => {
  const { file, files } = store('a');
  const lost: string[] = [];
  const saves = new Saves(files, { onLost: (p) => lost.push(p) });
  const s = saves.saver('a', 'a.md', { ...file });
  const close = saves.hold('a', s);
  s.edit('b');
  await files.write!('a.md', 'c', '1');
  close();
  expect(saves.isLeaving('a')).toBe(true);
  await saves.settled('a');
  expect(lost).toEqual(['a.md']);
  expect(saves.unsaved).toBe(true);
  expect(saves.saver('a', 'a.md', { ...file }).text).toBe('b');
});

test('lenient parsing reads common slips in place', () => {
  const src =
    '::Choice{bind="x" options=["One", "Two"]}\n\n::When{bind="x"}\n::Embed{of="a.md"}\nInside\n::\n\nAfter\n';
  expect(parse(src).problems.length).toBeGreaterThan(0);
  const doc = parse(src, { lenient: true });
  expect(doc.problems).toEqual([]);
  const [choice, when] = doc.children as any[];
  expect(choice.props.options).toEqual(['One', 'Two']);
  expect(when.form).toBe('container');
  expect(when.children).toHaveLength(2);
  expect(src.slice(when.start, when.end).endsWith('\n::')).toBe(true);
  expect(relink(doc, () => 'b.md')).toBe(src.replace('a.md', 'b.md'));
  expect(() => updateBlock(doc, when, { body: 'x' })).toThrow(/rewritten/);
});

test('changes files whether or not they are open', async () => {
  const { file, files } = store('a\n\nb\n');
  const saves = new Saves(files);
  await Promise.all([
    saves.change('a', 'a.md', (t) => t.replace('a', 'A')),
    saves.change('a', 'a.md', (t) => t.replace('b', 'B')),
  ]);
  expect(file.text).toBe('A\n\nB\n');
  const s = saves.saver('a', 'a.md', { ...file });
  saves.hold('a', s);
  let shown = '';
  s.onShow = (t) => (shown = t);
  await saves.change('a', 'a.md', (t) => `${t}\nc\n`);
  expect(shown).toBe('A\n\nB\n\nc\n');
  expect(file.text).toBe(shown);
  await expect(
    saves.change('a', 'a.md', () => {
      throw new Error('no');
    }),
  ).rejects.toThrow('no');
});

test('direct writes are shared and batched', async () => {
  const { file, files } = store('a b');
  const saves = new Saves(files);
  const d = saves.direct('a', 'a.md', { ...file });
  void d.write((t) => t.replace('a', 'x'), { soon: true, key: 'k' });
  const done = d.write((t) => t.replace('a', 'A'), { soon: true, key: 'k' });
  expect(d.over({ ...file })).toBe('A b');
  await files.write!('a.md', 'a B', '1');
  await saves.flush();
  await done;
  expect(file.text).toBe('A B');
  expect(d.over({ text: 'a b', rev: '1' }, '3')).toBe('A B');
});
