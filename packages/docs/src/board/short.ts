// Whiteboards are stored as native Excalidraw files. People and agents can
// write a shorter form of the same JSON, which is expanded here.
import { DocError } from '../types.js';
import { checkChoice, choiceIn, settleChoices, withChoice } from './choice.js';
import {
  blockIn,
  CARD,
  cardSize,
  embedFields,
  embedIn,
  freeSpot,
  isFileRef,
  isObj,
  live,
  MAX_EMBED_PROPS,
  MAX_EMBEDS,
  num,
  writeBoard,
  type Board as Drawing,
  type BoardElement as Args,
} from './model.js';

const SOURCE = 'https://excalidraw.com';

const SHAPES = new Set(['rectangle', 'ellipse', 'diamond']);
const LINES = new Set(['arrow', 'line']);
const TYPES = new Set([
  ...SHAPES,
  ...LINES,
  'text',
  'freedraw',
  'image',
  'frame',
  'magicframe',
  'embeddable',
]);
const FONTS: Record<string, number> = {
  hand: 5,
  excalifont: 5,
  normal: 6,
  nunito: 6,
  code: 8,
  'comic shanns': 8,
  'lilita one': 7,
};
const LEADING: Record<number, number> = {
  2: 1.15,
  3: 1.2,
  6: 1.35,
  7: 1.15,
  9: 1.15,
};
const STYLE: Args = {
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  angle: 0,
};
const SHORT = [
  'label',
  'start',
  'end',
  'from',
  'to',
  'of',
  'props',
  'frame',
  'choice',
];
const GAP = 6;
const FRAMES = new Set(['frame', 'magicframe']);

const round = (n: number): number => Math.round(n * 100) / 100;
const fail = (why: string): never => {
  throw new DocError('invalid', `Whiteboard: ${why}`);
};
const holds = (type: string): boolean => SHAPES.has(type) || type === 'arrow';

function parse(text: string | object): Drawing {
  let data: unknown;
  try {
    data = typeof text === 'string' ? JSON.parse(text) : clone(text);
  } catch (e) {
    return fail(`not valid JSON (${(e as Error).message})`);
  }
  if (Array.isArray(data)) data = { elements: data };
  if (!isObj(data) || !Array.isArray(data.elements))
    return fail('expected JSON like {"type":"excalidraw","elements":[...]}');
  if (data.type !== undefined && data.type !== 'excalidraw')
    return fail('type must be "excalidraw"');
  return data as Drawing;
}

function attempt(text: string | undefined): Drawing | undefined {
  try {
    return text === undefined ? undefined : parse(text);
  } catch {
    return undefined;
  }
}

const words = (e: Args): string => String(e.originalText || e.text || '');

/** Whether an element is in the full form Excalidraw writes. */
const native = (e: Args): boolean =>
  typeof e.id === 'string' &&
  num(e.version) &&
  num(e.seed) &&
  num(e.x) &&
  num(e.y) &&
  !SHORT.some((k) => k in e) &&
  (e.type !== 'text' || (num(e.fontSize) && num(e.fontFamily))) &&
  (!(LINES.has(e.type) || e.type === 'freedraw') || Array.isArray(e.points));

const points = (v: unknown): v is [number, number][] =>
  Array.isArray(v) &&
  v.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]));

const EMBED_SHAPE = 'an embed needs "of", the path of a file in the tree';

function checkProps(props: unknown): Args {
  if (props === undefined || props === null) return {};
  if (!isObj(props)) return fail("an embed's props must be an object");
  if (JSON.stringify(props).length > MAX_EMBED_PROPS)
    fail("an embed's props are too large");
  const { of: _, ...rest } = props;
  return rest;
}

/** Turns the short `embed`, `frame`, and `choice` forms into stored fields. */
function lift(e: Args, was: Args | undefined): Args {
  if (!('choice' in e)) return liftEmbed(e, was);
  const { choice, ...rest } = e;
  const out = liftEmbed(rest, was);
  return {
    ...out,
    customData: withChoice(
      out.customData ?? was?.customData,
      choice === null || choice === undefined ? undefined : checkChoice(choice),
    ),
  };
}

function liftEmbed(e: Args, was: Args | undefined): Args {
  let out = e;
  if ('frame' in out) {
    const { frame, ...rest } = out;
    out = { ...rest, frameId: endOf(frame) ?? null };
  }
  const prior = embedIn(was);
  const short =
    out.type === 'embed' ||
    (out.type === 'embeddable' && ('of' in out || 'props' in out)) ||
    (out.type === undefined && ('of' in out || (prior && 'props' in out)));
  if (!short) return out;
  const { of = prior?.of, props, label: _l, ...rest } = out;
  if (!isFileRef(of)) return fail(EMBED_SHAPE);
  return {
    ...(prior ? {} : CARD),
    ...rest,
    type: 'embeddable',
    angle: 0,
    ...embedFields(
      of.trim(),
      props === undefined ? prior?.props : checkProps(props),
      was?.customData,
    ),
  };
}

function check(d: Drawing): void {
  let embeds = 0;
  for (const e of d.elements) {
    if (!isObj(e)) fail('every element must be an object');
    if (
      e.type === 'embeddable' &&
      isObj(e.customData) &&
      'block' in e.customData
    ) {
      const held = blockIn(e);
      // Blocks this version doesn't know are kept as they are.
      if (held && held.name !== 'Embed') checkProps(held.props);
      else {
        const shown = embedIn(e);
        if (!shown) fail(EMBED_SHAPE);
        checkProps(shown!.props);
      }
      if (++embeds > MAX_EMBEDS)
        fail(`a whiteboard can show at most ${MAX_EMBEDS} files`);
    }
    if (e.type === 'iframe') fail('embedded HTML is not supported');
    if (!TYPES.has(e.type))
      fail(
        `unknown element type "${String(e.type)}". Use rectangle, ellipse, diamond, text, arrow, or line`,
      );
    for (const k of ['x', 'y', 'width', 'height'])
      if (e[k] !== undefined && (!num(e[k]) || Math.abs(e[k]) > 1e7))
        fail(`${k} must be a number`);
    if (e.points !== undefined && !points(e.points))
      fail('points must be a list of [x, y] pairs');
    if (e.fontSize !== undefined && (!num(e.fontSize) || e.fontSize <= 0))
      fail('fontSize must be a positive number');
  }
  if (d.appState !== undefined && !isObj(d.appState))
    fail('appState must be an object');
  if (d.files !== undefined) {
    if (!isObj(d.files)) fail('files must be an object');
    for (const f of Object.values(d.files))
      if (
        !isObj(f) ||
        typeof f.dataURL !== 'string' ||
        !/^data:image\//iu.test(f.dataURL)
      )
        fail('images must be embedded as data:image URLs');
  }
}

// ---- Measuring text without a browser. A view measures again. ----

function widthOf(line: string, size: number): number {
  let em = 0;
  for (const ch of line)
    em += /[ilj.,:;'!| ]/u.test(ch)
      ? 0.3
      : /[mwMW]/u.test(ch)
        ? 0.85
        : /[A-Z]/u.test(ch)
          ? 0.68
          : ch.codePointAt(0)! > 0x2e80
            ? 1
            : 0.55;
  return Math.ceil(em * size);
}

function wrap(text: string, size: number, max: number): string {
  return text
    .split('\n')
    .map((para) => {
      const out: string[] = [];
      let line = '';
      for (const w of para.split(' ')) {
        const next = line ? `${line} ${w}` : w;
        if (line && widthOf(next, size) > max) {
          out.push(line);
          line = w;
        } else line = next;
      }
      out.push(line);
      return out.join('\n');
    })
    .join('\n');
}

function measure(
  text: string,
  size: number,
  leading: number,
): [number, number] {
  const lines = text.split('\n');
  return [
    Math.max(1, ...lines.map((l) => widthOf(l, size))),
    round(lines.length * size * leading),
  ];
}

const inner = (type: string, size: number): number =>
  (type === 'ellipse'
    ? (size / 2) * Math.SQRT2
    : type === 'diamond'
      ? size / 2
      : size) - 10;
const outer = (type: string, size: number): number =>
  Math.ceil(
    type === 'ellipse'
      ? ((size + 10) / Math.SQRT2) * 2
      : type === 'diamond'
        ? 2 * (size + 10)
        : size + 10,
  );

// ---- Expanding the short form. ----

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface Crypto {
  getRandomValues(a: Uint32Array): Uint32Array;
}
const random = (): number => {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  return c
    ? c.getRandomValues(new Uint32Array(1))[0]!
    : Math.floor(Math.random() * 2 ** 32);
};
const newId = (): string =>
  [random(), random()].map((n) => n.toString(36).padStart(7, '0')).join('');
const nonce = (): number => random() >>> 1 || 1;

function base(type: string, id: string, now: number): Args {
  return {
    id,
    type,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    ...STYLE,
    groupIds: [],
    frameId: null,
    index: null,
    roundness:
      type === 'rectangle'
        ? { type: 3 }
        : type === 'diamond' || type === 'ellipse' || LINES.has(type)
          ? { type: 2 }
          : null,
    seed: nonce(),
    version: 1,
    versionNonce: nonce(),
    isDeleted: false,
    boundElements: [],
    updated: now,
    link: null,
    locked: false,
  };
}

const font = (v: unknown, fallback = 5): number => {
  if (num(v)) return v;
  const k = String(v ?? '').toLowerCase();
  return Object.hasOwn(FONTS, k) ? FONTS[k]! : fallback;
};

function textProps(e: Args, bound: boolean): Args {
  const fontFamily = font(e.fontFamily);
  return {
    fontSize: num(e.fontSize) ? e.fontSize : 20,
    fontFamily,
    textAlign: e.textAlign ?? (bound ? 'center' : 'left'),
    verticalAlign: e.verticalAlign ?? (bound ? 'middle' : 'top'),
    containerId: null,
    autoResize: true,
    lineHeight: num(e.lineHeight)
      ? e.lineHeight
      : (LEADING[fontFamily] ?? 1.25),
  };
}

const center = (e: Args): [number, number] => [
  e.x + e.width / 2,
  e.y + e.height / 2,
];

/** Where a ray from a shape's center leaves it. */
function edge(e: Args, toward: [number, number]): [number, number] {
  const [cx, cy] = center(e);
  const dx = toward[0] - cx;
  const dy = toward[1] - cy;
  const len = Math.hypot(dx, dy);
  if (!len) return [cx, cy];
  const a = Math.max(e.width / 2, 1);
  const b = Math.max(e.height / 2, 1);
  const u = Math.abs(dx) / a;
  const v = Math.abs(dy) / b;
  const t =
    e.type === 'ellipse'
      ? 1 / Math.hypot(u, v)
      : e.type === 'diamond'
        ? 1 / (u + v)
        : 1 / Math.max(u, v);
  const k = t + GAP / len;
  return [round(cx + dx * k), round(cy + dy * k)];
}

function setPoints(e: Args, abs: [number, number][]): void {
  const [x, y] = abs[0]!;
  const pts = abs.map(([px, py]) => [round(px - x), round(py - y)]);
  const xs = pts.map((p) => p[0]!);
  const ys = pts.map((p) => p[1]!);
  Object.assign(e, {
    x: round(x),
    y: round(y),
    points: pts,
    width: round(Math.max(...xs) - Math.min(...xs)),
    height: round(Math.max(...ys) - Math.min(...ys)),
  });
}

const absolute = (e: Args): [number, number][] =>
  (e.points as [number, number][]).map(([x, y]) => [e.x + x, e.y + y]);

function middle(e: Args): [number, number] {
  if (e.type !== 'arrow') return center(e);
  const pts = absolute(e);
  const i = Math.floor(pts.length / 2);
  if (pts.length % 2) return pts[i]!;
  return [(pts[i - 1]![0] + pts[i]![0]) / 2, (pts[i - 1]![1] + pts[i]![1]) / 2];
}

function fitText(t: Args, text: string, box?: Args): void {
  const max = box
    ? box.type === 'arrow'
      ? Math.max(box.width * 0.7, t.fontSize * 11)
      : Math.max(inner(box.type, box.width), t.fontSize * 2)
    : t.autoResize === false
      ? t.width
      : Infinity;
  const shown = max < Infinity ? wrap(text, t.fontSize, max) : text;
  const [w, h] = measure(shown, t.fontSize, t.lineHeight);
  t.text = shown;
  t.originalText = text;
  if (t.autoResize !== false || box) t.width = w;
  t.height = h;
  // No index tells a view to measure this text again.
  t.index = null;
  if (!box) return;
  if (box.type !== 'arrow' && h > inner(box.type, box.height))
    box.height = outer(box.type, h);
  const [cx, cy] = middle(box);
  t.x = round(cx - w / 2);
  t.y = round(cy - h / 2);
}

const endOf = (v: unknown): string | undefined => {
  const id = isObj(v) ? v.id : v;
  return typeof id === 'string' && id ? id : undefined;
};

/** Labels held by each container. */
export function labels(all: Args[]): Map<string, Args> {
  const byId = new Map(all.map((e) => [e.id, e]));
  const out = new Map<string, Args>();
  for (const e of all)
    if (e.type === 'text' && e.containerId) {
      const box = byId.get(e.containerId);
      if (box && holds(box.type)) out.set(box.id, e);
    }
  return out;
}

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

function expand(d: Drawing, prior: Drawing | undefined): Drawing {
  const now = Date.now();
  const before = prior ? live(prior) : [];
  const old = new Map(before.map((e) => [e.id as string, e]));
  const oldLabels = labels(before);
  const given = live(d);
  const givenLabels = labels(given.filter(native));
  const taken = new Set<string>();
  const made: { e: Args; src: Args; was?: Args }[] = [];

  for (const src of given) {
    if (native(src)) {
      taken.add(src.id);
      made.push({ e: clone(src), src });
      continue;
    }
    const id =
      typeof src.id === 'string' && src.id && !taken.has(src.id)
        ? src.id
        : typeof src.id === 'number' && !taken.has(String(src.id))
          ? String(src.id)
          : newId();
    taken.add(id);
    const found = old.get(id);
    const was =
      found && found.type === src.type && native(found) ? found : undefined;
    const rest = { ...src };
    for (const k of [...SHORT, 'id', 'index', 'version', 'versionNonce'])
      delete rest[k];
    if (holds(src.type)) delete rest.text;
    if (src.type !== 'text') {
      delete rest.fontSize;
      delete rest.fontFamily;
    }
    // Numbers come back rounded from the short form.
    if (was)
      for (const [k, v] of Object.entries(rest))
        if (num(v) && num(was[k]) && round(was[k]) === v) delete rest[k];
    const e: Args = {
      ...(was ? clone(was) : base(src.type, id, now)),
      ...rest,
      id,
      type: src.type,
    };
    if (!Array.isArray(e.boundElements)) e.boundElements = [];
    if (!Array.isArray(e.groupIds)) e.groupIds = [];
    if (SHAPES.has(src.type) || src.type === 'frame') {
      if (!num(src.width) && !was) e.width = src.type === 'frame' ? 400 : 0;
      if (!num(src.height) && !was) e.height = src.type === 'frame' ? 300 : 0;
      if (src.type === 'frame') e.name ??= null;
    }
    if (src.type === 'text') {
      const text = String(src.text ?? src.label ?? (was ? words(was) : ''));
      if (!text.trim()) fail('a text element needs text');
      Object.assign(
        e,
        textProps(
          { ...e, fontFamily: src.fontFamily ?? was?.fontFamily },
          false,
        ),
      );
      if (src.fontFamily !== undefined && !num(src.lineHeight))
        e.lineHeight = LEADING[e.fontFamily] ?? 1.25;
      if (!was) e.autoResize = !num(src.width);
      if (
        !was ||
        text !== words(was) ||
        e.fontSize !== was.fontSize ||
        e.fontFamily !== was.fontFamily ||
        e.width !== was.width
      )
        fitText(e, text);
      else Object.assign(e, { text: was.text, originalText: was.originalText });
    }
    if (LINES.has(src.type)) {
      Object.assign(e, {
        lastCommittedPoint: null,
        startBinding: e.startBinding ?? null,
        endBinding: e.endBinding ?? null,
        startArrowhead: e.startArrowhead ?? null,
        endArrowhead:
          e.endArrowhead !== undefined
            ? e.endArrowhead
            : src.type === 'arrow'
              ? 'arrow'
              : null,
        ...(src.type === 'arrow' ? { elbowed: Boolean(e.elbowed) } : {}),
      });
      if (points(src.points) && src.points.length >= 2) {
        if (!was || !same(src.points, was.points.map(roundPair)))
          setPoints(
            e,
            src.points.map(([x, y]) => [e.x + x, e.y + y]),
          );
        else e.points = clone(was.points);
      } else if (
        !was ||
        rest.width !== undefined ||
        rest.height !== undefined
      ) {
        const w = num(src.width) ? src.width : num(src.height) ? 0 : 100;
        setPoints(e, [
          [e.x, e.y],
          [e.x + w, e.y + (num(src.height) ? src.height : 0)],
        ]);
      } else e.points = clone(was.points);
    }
    if (src.type === 'freedraw') {
      if (!points(e.points) || e.points.length < 2)
        fail('a freedraw element needs points');
      e.pressures ??= [];
      e.simulatePressure ??= true;
      e.lastCommittedPoint = null;
    }
    if (embedIn(e)) {
      const [w, h] = cardSize(embedIn(e)!.of);
      e.width ||= w;
      e.height ||= h;
    }
    if (src.type === 'image') {
      e.status ??= 'saved';
      e.scale ??= [1, 1];
      e.crop ??= null;
      e.width ||= 200;
      e.height ||= 200;
    }
    made.push({ e, src, was });
  }

  const byId = new Map(made.map((m) => [m.e.id as string, m]));
  const texts = new Map<string, { t: Args; text: string; fresh: boolean }>();
  for (const { e, src, was } of made) {
    if (native(src) || !holds(e.type) || givenLabels.has(e.id)) continue;
    const had = was ? oldLabels.get(e.id) : undefined;
    const raw = src.label ?? src.text;
    const opts = isObj(raw) ? raw : {};
    const text = String((isObj(raw) ? raw.text : raw) ?? '');
    if (!text.trim()) continue;
    const t: Args = had
      ? clone(had)
      : {
          ...base('text', newId(), now),
          strokeColor: e.strokeColor,
          frameId: e.frameId ?? null,
          groupIds: e.groupIds,
        };
    const props = textProps(
      {
        ...t,
        fontSize:
          opts.fontSize ??
          src.fontSize ??
          t.fontSize ??
          (e.type === 'arrow' ? 16 : 20),
        fontFamily: opts.fontFamily ?? src.fontFamily ?? t.fontFamily,
        textAlign: opts.textAlign ?? t.textAlign,
        verticalAlign: opts.verticalAlign ?? t.verticalAlign,
        lineHeight:
          opts.fontFamily || src.fontFamily ? undefined : t.lineHeight,
      },
      true,
    );
    const fresh =
      !had ||
      text !== words(had) ||
      props.fontSize !== had.fontSize ||
      props.fontFamily !== had.fontFamily;
    Object.assign(t, props, { containerId: e.id });
    if (opts.strokeColor) t.strokeColor = opts.strokeColor;
    texts.set(e.id, { t, text, fresh });
  }

  for (const { e, src, was } of made) {
    if (native(src) || !SHAPES.has(e.type)) continue;
    const l = texts.get(e.id);
    const [w, h] = l ? measure(l.text, l.t.fontSize, l.t.lineHeight) : [0, 0];
    if (!e.width)
      e.width = l ? Math.max(140, Math.min(outer(e.type, w + 40), 360)) : 100;
    if (!e.height) {
      const [, tall] = l
        ? measure(
            wrap(l.text, l.t.fontSize, inner(e.type, e.width)),
            l.t.fontSize,
            l.t.lineHeight,
          )
        : [0, h];
      e.height = l ? Math.max(70, outer(e.type, tall + 40)) : 100;
    }
    // Grow the box before arrows are placed against it.
    if (l && (l.fresh || e.width !== was?.width)) fitText(l.t, l.text, e);
  }

  const moved = (id: string): boolean => {
    const m = byId.get(id);
    return Boolean(
      m &&
      (!m.was ||
        ['x', 'y', 'width', 'height'].some((k) => m.e[k] !== m.was![k])),
    );
  };

  for (const { e, src, was } of made) {
    if (native(src) || e.type !== 'arrow') continue;
    const pick = (k: 'start' | 'end', alt: string): string | undefined => {
      const v = src[k] !== undefined ? src[k] : src[alt];
      if (v === undefined) return was?.[`${k}Binding`]?.elementId;
      const id = endOf(v) ?? (typeof v === 'number' ? String(v) : undefined);
      if (id && !byId.has(id))
        fail(`an arrow's ${k} names "${id}", which is not an element id`);
      return id;
    };
    const a = pick('start', 'from');
    const b = pick('end', 'to');
    const from = a ? byId.get(a)?.e : undefined;
    const to = b ? byId.get(b)?.e : undefined;
    const kept =
      was &&
      a === was.startBinding?.elementId &&
      b === was.endBinding?.elementId &&
      !(a && moved(a)) &&
      !(b && moved(b));
    if (kept) continue;
    if (!from && !to) {
      e.startBinding = null;
      e.endBinding = null;
      continue;
    }
    const pts = absolute(e);
    const drawn = points(src.points) && src.points.length >= 2 && !was;
    if (!drawn) {
      const s = from ? center(from) : pts[0]!;
      const f = to ? center(to) : pts.at(-1)!;
      setPoints(e, [from ? edge(from, f) : s, to ? edge(to, s) : f]);
      if (e.elbowed) {
        e.elbowed = false;
        delete e.fixedSegments;
        delete e.startIsSpecial;
        delete e.endIsSpecial;
      }
    }
    const bind = (x?: Args): Args | null =>
      x ? { elementId: x.id, focus: 0, gap: GAP } : null;
    e.startBinding = bind(from);
    e.endBinding = bind(to);
  }

  for (const { e, src } of made)
    if (!native(src) && e.frameId && !FRAMES.has(byId.get(e.frameId)?.e.type)) {
      // A frame removed in the same edit lets go of what it held.
      if (!FRAMES.has(old.get(e.frameId)?.type))
        fail(`frame "${String(e.frameId)}" is not the id of a frame`);
      e.frameId = null;
    }

  const out: Args[] = [];
  for (const { e, src, was } of made) {
    out.push(e);
    if (native(src)) continue;
    e.boundElements = (e.boundElements as Args[]).filter(
      (x) => isObj(x) && givenLabels.get(e.id)?.id === x.id,
    );
    const l = texts.get(e.id);
    if (l) {
      const shifted =
        !was ||
        moved(e.id) ||
        (e.type === 'arrow' && !same(e.points, was.points));
      if (l.fresh || shifted) fitText(l.t, l.text, e);
      if (l.fresh || shifted) {
        l.t.version = (l.t.version ?? 1) + 1;
        l.t.versionNonce = nonce();
        l.t.updated = now;
      }
      e.boundElements.push({ type: 'text', id: l.t.id });
      out.push(l.t);
    }
  }
  const all = new Map(out.map((e) => [e.id, e]));
  for (const e of out) {
    if (e.type !== 'arrow') continue;
    for (const k of ['startBinding', 'endBinding']) {
      const box = e[k] && all.get(e[k].elementId);
      if (!box) {
        if (e[k]) e[k] = null;
        continue;
      }
      box.boundElements = Array.isArray(box.boundElements)
        ? box.boundElements
        : [];
      if (!box.boundElements.some((x: Args) => x.id === e.id))
        box.boundElements.push({ type: 'arrow', id: e.id });
    }
  }
  for (const e of out) {
    if (e.frameId && !all.has(e.frameId)) e.frameId = null;
    if (
      Array.isArray(e.boundElements) &&
      e.boundElements.some((x: Args) => x?.type === 'arrow' && !all.has(x.id))
    )
      e.boundElements = e.boundElements.filter(
        (x: Args) => x?.type !== 'arrow' || all.has(x.id),
      );
  }
  settleChoices(out, before);
  for (const m of made) {
    if (!m.was) continue;
    const strip = (e: Args): Args => ({
      ...e,
      boundElements: (e.boundElements ?? []).map((x: Args) => x.id).sort(),
    });
    if (same(strip(m.e), strip(m.was))) {
      m.e.boundElements = m.was.boundElements;
      continue;
    }
    m.e.version = m.was.version + 1;
    m.e.versionNonce = nonce();
    m.e.updated = now;
  }
  // Indices must rise with the order, so a changed order drops them all.
  const idx = out.map((e) => e.index).filter((i) => i != null);
  if (idx.some((i, n) => n > 0 && !(idx[n - 1] < i)))
    for (const e of out) e.index = null;

  const files: Record<string, Args> = {};
  for (const e of out) {
    if (e.type !== 'image' || !e.fileId) continue;
    const f = d.files?.[e.fileId] ?? prior?.files?.[e.fileId];
    if (f) files[e.fileId] = f;
  }
  return {
    ...prior,
    ...d,
    type: 'excalidraw',
    version: 2,
    source: d.source ?? prior?.source ?? SOURCE,
    elements: out,
    appState: {
      gridSize: 20,
      gridStep: 5,
      gridModeEnabled: false,
      viewBackgroundColor: '#ffffff',
      ...prior?.appState,
      ...d.appState,
    },
    files,
  };
}

const roundPair = (p: number[]): number[] => p.map(round);

export interface BoardOptions {
  /** The whiteboard as it was. Elements with the same id keep their details. */
  prior?: string;
  /**
   * Checks each newly embedded file and may rewrite its reference or give
   * an image's size. Throw to refuse it.
   */
  embed?: (
    of: string,
  ) => { of?: string; width?: number; height?: number } | undefined | void;
}

const unplaced = (e: Args): boolean => !num(e.x) && !num(e.y);

/** Resolves new embeds and finds room for those given no position. */
function place(
  list: Args[],
  prior: Drawing | undefined,
  embeds?: BoardOptions['embed'],
  loose = false,
): Args[] {
  const old = new Map((prior ? live(prior) : []).map((e) => [String(e.id), e]));
  const known = new Set([...old.values()].flatMap((e) => embedIn(e)?.of ?? []));
  const lifted = list.map((e) => {
    if (!isObj(e)) return e;
    const was = old.get(String(e.id));
    const out = lift(e, was);
    const shown = embedIn(out);
    if (!shown || native(out)) return out;
    let media: { width: number; height: number } | undefined;
    if (embeds && !known.has(shown.of)) {
      const hit = embeds(shown.of) || {};
      if (num(hit.width) && num(hit.height))
        media = { width: hit.width, height: hit.height };
      if (hit.of !== undefined) {
        if (!isFileRef(hit.of)) fail(EMBED_SHAPE);
        Object.assign(out, embedFields(hit.of, shown.props, out.customData));
      }
    }
    if (!embedIn(was)) {
      const [w, h] = cardSize(embedIn(out)!.of, media);
      if (!num(out.width) && num(out.height))
        out.width = Math.round((out.height * w) / h);
      if (num(out.width) && !num(out.height))
        out.height = Math.round((out.width * h) / w);
      out.width ??= w;
      out.height ??= h;
    }
    return out;
  });
  const floats = (e: Args): boolean =>
    isObj(e) &&
    !native(e) &&
    unplaced(e) &&
    !old.has(String(e.id)) &&
    (Boolean(embedIn(e)) ||
      (loose &&
        (SHAPES.has(e.type) || FRAMES.has(e.type) || e.type === 'text')));
  if (!lifted.some(floats)) return lifted;
  const full = (e: Args): Args => ({ ...old.get(String(e.id)), ...e });
  const taken = lifted.filter((e) => isObj(e) && !floats(e)).map(full);
  for (const e of lifted) {
    if (!floats(e)) continue;
    const within = e.frameId
      ? taken.find((f) => f.id === e.frameId)
      : undefined;
    const w = num(e.width) ? e.width : FRAMES.has(e.type) ? 400 : 240;
    const h = num(e.height) ? e.height : FRAMES.has(e.type) ? 300 : 100;
    [e.x, e.y] = freeSpot(taken, w, h, within);
    taken.push(e);
  }
  return lifted;
}

function store(d: Drawing, prior: Drawing | undefined): string {
  check(d);
  return writeBoard(expand(d, prior));
}

/**
 * Checks a whiteboard and returns what to store. Native files pass through
 * unchanged. Short-form elements are expanded, keeping whatever an earlier
 * element with the same id had.
 */
export function expandBoard(
  input: string | object,
  { prior, embed }: BoardOptions = {},
): string {
  const d = parse(input);
  if (
    typeof input === 'string' &&
    d.type === 'excalidraw' &&
    d.elements.every((e) => isObj(e) && native(e))
  ) {
    check(d);
    return input;
  }
  const was = attempt(prior);
  return store({ ...d, elements: place(d.elements, was, embed) }, was);
}

export interface BoardPatch {
  set?: Args[];
  remove?: string[];
}

/**
 * Changes single elements by id and leaves the rest alone. `set` adds or
 * updates, `remove` deletes along with arrows attached to what it removes.
 */
export function patchBoard(
  patch: BoardPatch | string,
  { prior, embed: embeds }: BoardOptions = {},
): string {
  let p: unknown = patch;
  if (typeof p === 'string')
    try {
      p = JSON.parse(p);
    } catch {
      p = undefined;
    }
  const shape = 'patch is {set: [elements], remove: [ids]}';
  if (!isObj(p)) return fail(shape);
  const extra = Object.keys(p).find((k) => k !== 'set' && k !== 'remove');
  if (extra) fail(`patch has no "${extra}". ${shape}`);
  const { set = [], remove = [] } = p;
  if (!Array.isArray(set) || !Array.isArray(remove)) return fail(shape);
  if (!set.length && !remove.length) fail(`patch changes nothing. ${shape}`);

  const was = prior === undefined ? { elements: [] } : parse(prior);
  const now = new Map(live(was).map((e) => [String(e.id), e]));
  const short = new Map(shorten(was).map((e) => [String(e.id), e]));
  const gone = new Set<string>();
  for (const r of remove) {
    const id = endOf(r) ?? (typeof r === 'number' ? String(r) : '');
    if (!short.has(id)) fail(`there is no element "${id}" to remove`);
    gone.add(id);
  }
  for (const [id, e] of now)
    if (
      e.type === 'arrow' &&
      [e.startBinding?.elementId, e.endBinding?.elementId].some((x) =>
        gone.has(x),
      )
    )
      gone.add(id);

  const edits = new Map<string, Args>();
  for (const given of set) {
    if (!isObj(given)) return fail('every element in set must be an object');
    const id =
      given.id === undefined || given.id === null || given.id === ''
        ? newId()
        : String(given.id);
    const had = short.get(id);
    const e: Args = { ...given, id };
    if (had) {
      const before = embedIn(now.get(id));
      e.type ??= had.type;
      if (before && e.type === 'embed') {
        e.of ??= before.of;
        e.props ??= before.props;
      }
      const held = choiceIn(now.get(id));
      if (
        held &&
        isObj(e.choice) &&
        (e.choice.group === undefined ||
          String(e.choice.group).trim() === held.group)
      )
        e.choice = { ...held, ...e.choice };
      if (e.type === had.type) {
        if ('label' in had && !('label' in e) && !('text' in e)) {
          e.label = had.label;
          if (had.fontSize !== undefined) e.fontSize ??= had.fontSize;
        }
        // A bound arrow given a position of its own lets go.
        if (e.type === 'arrow' && Array.isArray(e.points) && 'start' in had)
          if (!('start' in e) && !('end' in e)) {
            e.start = null;
            e.end = null;
          }
      }
      gone.delete(id);
    } else if (e.type === undefined && 'of' in e) e.type = 'embed';
    if (e.type === undefined) fail(`element "${id}" is new and needs a type`);
    edits.set(id, e);
  }
  const list: Args[] = [];
  const edited = new Set(edits.keys());
  for (const [id, e] of now) {
    if (gone.has(id) || (e.containerId && gone.has(e.containerId))) continue;
    const edit = edits.get(id);
    if (edit) {
      if (e.containerId) continue;
      list.push(edit);
      edits.delete(id);
    } else if (!e.containerId || !edited.has(e.containerId)) list.push(e);
  }
  list.push(...edits.values());
  // Arrows attached to something that moved are drawn again.
  const shifted = new Set(
    list
      .filter((e) => {
        const o = now.get(String(e.id));
        return (
          o &&
          !native(e) &&
          ['x', 'y', 'width', 'height'].some(
            (k) => num(e[k]) && round(e[k]) !== round(o[k]),
          )
        );
      })
      .map((e) => String(e.id)),
  );
  if (shifted.size)
    for (const e of [...list]) {
      if (e.type !== 'arrow' || !native(e)) continue;
      if (
        ![e.startBinding?.elementId, e.endBinding?.elementId].some((x) =>
          shifted.has(x),
        )
      )
        continue;
      list[list.indexOf(e)] = short.get(String(e.id))!;
      const label = list.findIndex((t) => t.containerId === e.id);
      if (label >= 0) list.splice(label, 1);
    }
  return store(
    { ...was, elements: place(list, was, embeds, true) },
    prior === undefined ? undefined : was,
  );
}

/** The words on a drawing, for search and previews. */
export function describeBoard(text: string): string {
  const d = attempt(text);
  if (!d) return '';
  return live(d)
    .map((e) =>
      e.type === 'text'
        ? words(e)
        : typeof e.name === 'string'
          ? e.name
          : (embedIn(e)?.of.split('/').pop() ?? ''),
    )
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/gu, ' ')
    .slice(0, 200);
}

export function shorten(d: Drawing): Args[] {
  const all = live(d);
  const held = labels(all);
  const folded = new Set([...held.values()].map((t) => t.id));
  const choices = new Map(all.map((e) => [e.id, choiceIn(e)]));
  return all
    .filter((e) => !folded.has(e.id))
    .map((e) => {
      const shown = embedIn(e);
      if (shown)
        return {
          id: e.id,
          type: 'embed',
          of: shown.of,
          ...(Object.keys(shown.props).length ? { props: shown.props } : {}),
          x: round(e.x ?? 0),
          y: round(e.y ?? 0),
          width: round(e.width ?? 0),
          height: round(e.height ?? 0),
          ...(e.frameId ? { frame: e.frameId } : {}),
        };
      const o: Args = { id: e.id, type: e.type };
      const a = e.startBinding?.elementId;
      const b = e.endBinding?.elementId;
      if (e.type === 'arrow' && (a || b)) {
        if (a) o.start = a;
        if (b) o.end = b;
      }
      if (!(a && b)) {
        o.x = round(e.x ?? 0);
        o.y = round(e.y ?? 0);
      }
      const l = held.get(e.id);
      if (l) {
        o.label = words(l);
        if (l.fontSize !== (e.type === 'arrow' ? 16 : 20))
          o.fontSize = l.fontSize;
      }
      if (e.type === 'text') {
        o.text = words(e);
        if (e.fontSize !== 20) o.fontSize = e.fontSize;
      } else if (LINES.has(e.type)) {
        if (!(a && b) && points(e.points)) o.points = e.points.map(roundPair);
      } else {
        o.width = round(e.width ?? 0);
        o.height = round(e.height ?? 0);
      }
      if (e.name) o.name = e.name;
      if (e.frameId) o.frame = e.frameId;
      for (const [k, v] of Object.entries(STYLE))
        if (e[k] !== undefined && e[k] !== v && !FRAMES.has(e.type))
          o[k] = num(e[k]) ? round(e[k]) : e[k];
      if (e.link) o.link = e.link;
      return o;
    })
    .map((o) => {
      const choice = choices.get(o.id);
      return choice ? { ...o, choice } : o;
    });
}

/** The ids of the frames on a whiteboard. */
export function framesOf(text: string): string[] {
  const d = attempt(text);
  return d
    ? live(d)
        .filter((e) => FRAMES.has(e.type))
        .map((e) => String(e.id))
    : [];
}

/**
 * A whiteboard in the short form. With `part`, only that element, or that
 * frame (by id or name) and what it holds.
 */
export function shortenBoard(text: string, part?: string): Args[] {
  let list = shorten(parse(text));
  if (!part) return list;
  const hit =
    list.find((e) => e.id === part) ??
    list.find(
      (e) =>
        FRAMES.has(e.type) &&
        String(e.name ?? '').toLowerCase() === part.toLowerCase(),
    );
  if (!hit)
    throw new DocError(
      'not-found',
      `Whiteboard: there is no element or frame "${part}"`,
    );
  const inside = new Set([
    hit.id,
    ...list.filter((e) => e.frame === hit.id).map((e) => e.id),
  ]);
  list = list.filter(
    (e) => inside.has(e.id) || (inside.has(e.start) && inside.has(e.end)),
  );
  return list;
}
