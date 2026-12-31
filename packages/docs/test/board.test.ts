import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  boardRefs,
  cardSize,
  describeBoard,
  embedIn,
  expandBoard,
  followBoardMoves,
  framesOf,
  mergeBoards,
  parseBoard,
  patchBoard,
  shortenBoard,
} from '../src/board/index.js';
import { merge, settle } from '../src/index.js';

const sketch = [
  { id: 'a', type: 'rectangle', x: 0, y: 0, label: 'Client' },
  { id: 'b', type: 'ellipse', x: 400, y: 0, label: { text: 'Server' } },
  { id: 'c', type: 'arrow', start: 'a', end: { id: 'b' }, label: 'asks' },
  { id: 'd', type: 'text', x: 0, y: 200, text: 'Notes' },
];
const elements = (text: string): Record<string, any>[] =>
  JSON.parse(text).elements;
const byId = (text: string, id: string) =>
  elements(text).find((e) => e.id === id)!;

test('short drawings become native Excalidraw files', () => {
  const out = expandBoard(JSON.stringify({ elements: sketch }));
  const d = JSON.parse(out);
  assert.equal(d.type, 'excalidraw');
  assert.equal(d.version, 2);
  assert.equal(d.elements.length, 7);
  const a = byId(out, 'a');
  const c = byId(out, 'c');
  assert.equal(a.label, undefined);
  assert.equal(c.start, undefined);
  assert.equal(c.startBinding.elementId, 'a');
  assert.equal(c.endBinding.elementId, 'b');
  assert.ok(c.x > a.x + a.width);
  assert.deepEqual(
    a.boundElements.map((x: { type: string }) => x.type).sort(),
    ['arrow', 'text'],
  );
  assert.equal(describeBoard(out), 'Client · Server · asks · Notes');
  // A native file is stored as written.
  assert.equal(expandBoard(out), out);

  for (const [bad, why] of [
    ['nope', /not valid JSON/u],
    ['{}', /elements/u],
    ['[{"type":"star"}]', /unknown element type/u],
    ['[{"type":"iframe"}]', /embedded HTML/u],
    ['[{"type":"arrow","start":"zz"}]', /"zz"/u],
    ['[{"type":"rectangle","x":"1"}]', /x must be/u],
    [
      '{"elements":[],"files":{"f":{"dataURL":"https://example.com/a.png"}}}',
      /data:image/u,
    ],
  ] as const)
    assert.throws(() => expandBoard(bad), why);
});

test('editing the short form keeps what it leaves out', () => {
  const d = JSON.parse(expandBoard(JSON.stringify(sketch)));
  const a = d.elements.find((e: { id: string }) => e.id === 'a');
  Object.assign(a, { x: 10.123456, groupIds: ['g'], seed: 7 });
  d.elements.push({
    ...a,
    id: 'img',
    type: 'image',
    fileId: 'f1',
    boundElements: [],
    status: 'saved',
    scale: [1, 1],
  });
  d.files = {
    f1: {
      id: 'f1',
      mimeType: 'image/png',
      dataURL: 'data:image/png;base64,AA==',
    },
  };
  const prior = JSON.stringify(d);
  const short = JSON.stringify({ elements: shortenBoard(prior) });
  assert.doesNotMatch(short, /base64|seed/u);
  assert.deepEqual(byId(short, 'c'), {
    id: 'c',
    type: 'arrow',
    start: 'a',
    end: 'b',
    label: 'asks',
  });

  // Unchanged, nothing moves.
  const again = expandBoard(short, { prior });
  assert.deepEqual(byId(again, 'a'), a);
  assert.deepEqual(byId(again, 'c'), byId(prior, 'c'));
  assert.deepEqual(JSON.parse(again).files, d.files);

  const edit = JSON.parse(short);
  edit.elements[1].y = 300;
  edit.elements[0].label = 'Browser';
  edit.elements = edit.elements.filter((e: { id: string }) => e.id !== 'd');
  const next = expandBoard(edit, { prior });
  assert.equal(byId(next, 'a').seed, 7);
  assert.deepEqual(byId(next, 'a').groupIds, ['g']);
  assert.ok(byId(next, 'c').height > 100);
  assert.equal(describeBoard(next), 'Browser · Server · asks');
});
test('whiteboards hold embeds of other files', () => {
  const out = expandBoard(
    JSON.stringify([
      {
        id: 'area',
        type: 'frame',
        name: 'Ideas',
        x: 0,
        y: 0,
        width: 1400,
        height: 800,
      },
      { id: 'w', type: 'embed', of: 'a.tsx', props: { n: 2 }, frame: 'area' },
      { id: 'd', type: 'embed', of: 'b.md#intro', frame: 'area' },
      { id: 'link', type: 'arrow', start: 'w', end: 'd' },
    ]),
  );
  const w = byId(out, 'w');
  assert.equal(w.type, 'embeddable');
  assert.equal(w.link, 'a.tsx');
  assert.deepEqual(w.customData, {
    block: { name: 'Embed', props: { of: 'a.tsx', n: 2 } },
  });
  assert.equal(w.frameId, 'area');
  assert.ok(byId(out, 'd').x > w.x + w.width);
  assert.equal(byId(out, 'link').endBinding.elementId, 'd');
  assert.deepEqual(
    boardRefs(out).map((r) => r.ref),
    ['a.tsx', 'b.md#intro'],
  );
  assert.equal(expandBoard(out), out);
  const short = JSON.stringify({ elements: shortenBoard(out) });
  assert.deepEqual(byId(short, 'w').props, { n: 2 });
  assert.deepEqual(byId(expandBoard(short, { prior: out }), 'w'), w);
  assert.deepEqual(framesOf(out), ['area']);
  assert.equal(shortenBoard(out, 'ideas').length, 4);
  assert.throws(() => shortenBoard(out, 'nope'), /no element/u);
  assert.match(describeBoard(out), /a\.tsx/u);
  for (const of of ['https://example.com', 'javascript:alert(1)', ''])
    assert.throws(
      () => expandBoard(JSON.stringify([{ type: 'embed', of }])),
      /needs "of"/u,
    );
  assert.throws(
    () =>
      expandBoard(
        JSON.stringify([{ type: 'embed', of: 'a.tsx', frame: 'zz' }]),
      ),
    /not the id of a frame/u,
  );
});

test('a patch changes single elements', () => {
  const out = expandBoard(JSON.stringify(sketch));
  const next = patchBoard(
    {
      set: [
        { id: 'a', y: 300 },
        { id: 'e', type: 'embed', of: 'w.tsx' },
      ],
      remove: ['d'],
    },
    { prior: out },
  );
  assert.equal(byId(next, 'a').y, 300);
  assert.equal(byId(next, 'a').x, 0);
  assert.ok(byId(next, 'c').height > 100);
  assert.ok(byId(next, 'e').x >= 0);
  assert.equal(describeBoard(next), 'Client · Server · asks · w.tsx');
  const fewer = patchBoard({ remove: ['b'] }, { prior: next });
  assert.equal(describeBoard(fewer), 'Client · w.tsx');
  assert.deepEqual(
    byId(fewer, 'a').boundElements.map((x: { type: string }) => x.type),
    ['text'],
  );
  assert.equal(elements(patchBoard({ set: [{ of: 'x.md' }] })).length, 1);
  assert.throws(
    () => patchBoard({ remove: ['zz'] }, { prior: out }),
    /no element/u,
  );
  assert.throws(() => patchBoard({}, { prior: out }), /changes nothing/u);
  assert.throws(
    () => patchBoard({ set: [{ id: 'q' }] }, { prior: out }),
    /needs a type/u,
  );
});

test('concurrent whiteboard edits merge per element', () => {
  const base = expandBoard(JSON.stringify(sketch));
  const mine = patchBoard({ set: [{ id: 'a', y: 200 }] }, { prior: base });
  const theirs = patchBoard(
    {
      set: [
        { id: 'd', text: 'Changed' },
        { id: 'n', type: 'rectangle', x: 0, y: 600, label: 'New' },
      ],
    },
    { prior: base },
  );
  const both = mergeBoards(base, mine, theirs);
  assert.deepEqual(both.conflicts, []);
  assert.equal(byId(both.text, 'a').y, 200);
  assert.equal(byId(both.text, 'c').y, byId(mine, 'c').y);
  assert.equal(
    describeBoard(both.text),
    'Client · Server · asks · Changed · New',
  );

  // Different aspects of one element combine.
  const recolor = patchBoard(
    { set: [{ id: 'a', backgroundColor: '#fff' }] },
    { prior: base },
  );
  const mixed = byId(mergeBoards(base, mine, recolor).text, 'a');
  assert.equal(mixed.y, 200);
  assert.equal(mixed.backgroundColor, '#fff');

  // A deletion wins over a move and takes its label along.
  const cut = mergeBoards(
    base,
    mine,
    patchBoard({ remove: ['a'] }, { prior: base }),
  );
  assert.deepEqual(cut.conflicts, []);
  assert.equal(describeBoard(cut.text), 'Server · Notes');

  const clash = mergeBoards(
    base,
    patchBoard({ set: [{ id: 'd', text: 'Mine' }] }, { prior: base }),
    theirs,
  );
  assert.deepEqual(
    clash.conflicts.map((c) => c.key),
    ['d'],
  );
});
test('board merges are deterministic and settle per element', () => {
  const base = expandBoard(sketch);
  const mine = patchBoard(
    {
      set: [
        { id: 'd', text: 'Mine' },
        { id: 'a', y: 90 },
      ],
    },
    { prior: base },
  );
  const theirs = patchBoard(
    {
      set: [
        { id: 'd', text: 'Theirs' },
        { id: 'a', backgroundColor: '#fff' },
      ],
    },
    { prior: base },
  );
  const m = merge(base, mine, theirs, { path: 'x.excalidraw' });
  assert.deepEqual(merge(base, mine, theirs, { path: 'x.excalidraw' }), m);
  assert.equal(m.conflicts[0]!.kind, 'element');
  assert.equal(byId(m.text, 'd').text, 'Mine');
  assert.equal(settle(m, 'mine'), m.text);
  assert.equal(byId(settle(m, 'theirs'), 'd').text, 'Theirs');
  assert.equal(
    merge('nope', mine, theirs, { path: 'x.excalidraw' }).conflicts[0]!.kind,
    'file',
  );
});

test('a rewritten label disputes the deletion of its shape', () => {
  const base = expandBoard(sketch);
  const edited = patchBoard(
    { set: [{ id: 'a', label: 'Edited' }] },
    { prior: base },
  );
  const cut = patchBoard({ remove: ['a'] }, { prior: base });
  const m = mergeBoards(base, edited, cut);
  assert.deepEqual(
    m.conflicts.map((c) => c.key),
    ['a'],
  );
  assert.match(describeBoard(m.text), /Edited/u);
  assert.doesNotMatch(describeBoard(settle(m, 'theirs')), /Edited/u);
  const r = mergeBoards(base, cut, edited);
  assert.doesNotMatch(describeBoard(r.text), /Edited/u);
  assert.match(describeBoard(settle(r, 'theirs')), /Edited/u);
});

test('board references follow moves', () => {
  const out = expandBoard([
    { id: 'w', type: 'embed', of: 'w.tsx', props: { n: 1 } },
    { id: 'n', type: 'embed', of: '../notes.md#intro' },
  ]);
  const moved = followBoardMoves(out, 'p/art/board.excalidraw', {
    'p/notes.md': 'q/my notes.md',
    'p/art/w.tsx': 'p/w.tsx',
  });
  assert.deepEqual(boardRefs(moved), [
    { id: 'w', ref: '../w.tsx' },
    { id: 'n', ref: '../../q/my notes.md#intro' },
  ]);
  assert.equal(byId(moved, 'w').link, '../w.tsx');
  assert.deepEqual(embedIn(byId(moved, 'w'))!.props, { n: 1 });
  assert.equal(followBoardMoves(out, 'a.excalidraw', {}), out);
});

test('hosts can check embeds and unknown blocks survive', () => {
  const out = expandBoard([{ id: 'i', type: 'embed', of: 'pic' }], {
    embed: () => ({ of: 'pic.png', width: 100, height: 200 }),
  });
  assert.deepEqual(
    [byId(out, 'i').width, byId(out, 'i').height],
    cardSize('pic.png', { width: 100, height: 200 }),
  );
  const d = parseBoard(out);
  d.elements[0]!.customData = { block: { name: 'Chart', props: {} } };
  d.extra = true;
  const text = JSON.stringify(d);
  assert.equal(expandBoard(text), text);
  const next = parseBoard(
    patchBoard({ set: [{ type: 'rectangle' }] }, { prior: text }),
  );
  assert.equal(next.extra, true);
  assert.equal(next.elements[0]!.customData.block.name, 'Chart');
});
