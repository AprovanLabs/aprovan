// Themes for staged decks, built in or read from a design.md.
import { firstLine, isProps, own, put, readProps, type Json, type Props } from '../json.js';
import { parse, walk, type Doc } from '../parse.js';

export interface Theme {
  scheme: 'light' | 'dark';
  background: string;
  text: string;
  muted: string;
  accent: string;
  font: string;
  headingFont: string;
}

const SANS = "'Inter Variable', Inter, system-ui, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";
const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

export const THEMES: Record<'light' | 'dark', Theme> = {
  light: {
    scheme: 'light',
    background: '#ffffff',
    text: '#18181b',
    muted: '#71717a',
    accent: '#2563eb',
    font: SANS,
    headingFont: SANS,
  },
  dark: {
    scheme: 'dark',
    background: '#141417',
    text: '#f4f4f5',
    muted: '#a1a1aa',
    accent: '#7aa2ff',
    font: SANS,
    headingFont: SANS,
  },
};

// ---- design.md tokens ----

const GROUPS = ['colors', 'typography', 'rounded', 'spacing', 'motion', 'components'];
const REF = /^\{([\w.-]+)\}$/u;

export interface DesignTokens {
  /** Token groups with `{group.name}` references resolved. */
  tokens: Props;
  problems: string[];
}

/** Reads the tokens in a design.md's frontmatter and yaml blocks. */
export function designTokens(d: Doc | string): DesignTokens {
  const doc = typeof d === 'string' ? parse(d) : d;
  const problems: string[] = [];
  const raw: Props = {};
  const take = (from: Props): void => {
    for (const g of GROUPS) {
      const v = own(from, g);
      if (v === undefined) continue;
      if (Object.hasOwn(raw, g)) problems.push(`${g} is defined more than once`);
      else if (!isProps(v)) problems.push(`${g} should be a map of tokens`);
      else raw[g] = v;
    }
  };
  take(doc.meta);
  walk(doc.children, (n) => {
    if (n.type !== 'code' || !/^ya?ml$/u.test(n.lang ?? '')) return;
    try {
      take(readProps(n.value ?? ''));
    } catch (e) {
      problems.push(`Invalid YAML: ${firstLine(e)}`);
    }
  });
  const lookup = (ref: string): Json | undefined =>
    ref.split('.').reduce<Json | undefined>((at, k) => (isProps(at) ? own(at, k) : undefined), raw);
  const broken = new Set<string>();
  // References that fan out could otherwise grow without end.
  let left = 20_000;
  const resolve = (v: Json, trail: string[]): Json => {
    if (--left < 0 || trail.length > 16) return null;
    if (isProps(v)) {
      const out: Props = {};
      for (const [k, x] of Object.entries(v)) put(out, k, resolve(x, trail));
      return out;
    }
    const ref = typeof v === 'string' ? REF.exec(v.trim())?.[1] : undefined;
    if (!ref) return v;
    const target = lookup(ref);
    if (target === undefined || trail.includes(ref)) {
      broken.add(ref);
      return v;
    }
    return resolve(target, [...trail, ref]);
  };
  const tokens = resolve(raw, []) as Props;
  for (const ref of broken) problems.push(`{${ref}} can't be resolved`);
  if (left < 0) problems.push('Too many tokens');
  return { tokens, problems };
}

// ---- Colors ----

type Rgb = [number, number, number];

const hex = (c: Rgb): string =>
  `#${c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('')}`;

const rgbOf = (c: string): Rgb => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Rgb;

/** Mixes `share` of `b` into `a`. Both are #rrggbb. */
export function mix(a: string, b: string, share: number): string {
  const [x, y] = [rgbOf(a), rgbOf(b)];
  return hex(x.map((v, i) => v + (y[i]! - v) * share) as Rgb);
}

function hsl(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

function oklch(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const out = [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
  return out.map((v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)) as Rgb;
}

/** A color token as #rrggbb. Undefined when it can't be read. */
export function colorIn(v: Json | undefined): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (s === 'white') return '#ffffff';
  if (s === 'black') return '#000000';
  const h = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/u.exec(s)?.[1];
  if (h) return `#${h.length <= 4 ? [...h.slice(0, 3)].map((c) => c + c).join('') : h.slice(0, 6)}`;
  const f = /^(rgba?|hsla?|oklch)\(([^()]{1,80})\)$/u.exec(s);
  if (!f) return undefined;
  const parts = f[2]!.split(/[\s,/]+/u).filter(Boolean).slice(0, 3);
  if (parts.length < 3 || !parts.every((p) => /^[-+]?(\d+\.?\d*|\.\d+)(%|deg)?$/u.test(p))) return undefined;
  const n = (i: number, full: number): number => {
    const x = parseFloat(parts[i]!);
    return parts[i]!.endsWith('%') ? (x / 100) * full : x;
  };
  if (f[1]!.startsWith('rgb')) return hex([n(0, 255), n(1, 255), n(2, 255)]);
  if (f[1] === 'oklch') return hex(oklch(n(0, 1), n(1, 0.4), n(2, 360)));
  return hex(hsl(((n(0, 360) % 360) + 360) % 360, parseFloat(parts[1]!) / 100, parseFloat(parts[2]!) / 100));
}

/** Relative luminance, 0 to 1. */
export function luminance(c: string): number {
  const [r, g, b] = rgbOf(c).map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

const schemeOf = (bg: string): Theme['scheme'] =>
  contrast(bg, '#ffffff') > contrast(bg, '#18181b') ? 'dark' : 'light';

/** The theme over another background, keeping text readable. */
export function over(t: Theme, background: string): Theme {
  const scheme = schemeOf(background);
  if (scheme === t.scheme && contrast(background, t.text) >= 4.5) return { ...t, background };
  const base = THEMES[scheme];
  const text = contrast(background, base.text) >= 4.5 ? base.text : scheme === 'dark' ? '#ffffff' : '#000000';
  return {
    ...t,
    scheme,
    background,
    text,
    muted: mix(text, background, 0.28),
    accent: contrast(background, t.accent) >= 3 ? t.accent : text,
  };
}

// ---- Fonts ----

const SYSTEM: Record<string, string> = {
  inter: SANS,
  'inter variable': SANS,
  'system-ui': 'system-ui, sans-serif',
  'sans-serif': SANS,
  'ui-sans-serif': 'ui-sans-serif, system-ui, sans-serif',
  serif: SERIF,
  'ui-serif': `ui-serif, ${SERIF}`,
  'ui-rounded': 'ui-rounded, system-ui, sans-serif',
  monospace: MONO,
  'ui-monospace': MONO,
  'jetbrains mono': MONO,
  georgia: SERIF,
  'times new roman': "'Times New Roman', Times, serif",
  palatino: "Palatino, 'Palatino Linotype', serif",
  helvetica: 'Helvetica, Arial, sans-serif',
  'helvetica neue': "'Helvetica Neue', Helvetica, Arial, sans-serif",
  arial: 'Arial, Helvetica, sans-serif',
  verdana: 'Verdana, Geneva, sans-serif',
  'trebuchet ms': "'Trebuchet MS', sans-serif",
  menlo: `Menlo, ${MONO}`,
  'courier new': "'Courier New', monospace",
};

/** The bundled or system family closest to a font token. */
export function fontIn(v: Json | undefined): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const names = v.split(',').map((n) => n.trim().replace(/^['"]|['"]$/gu, '').toLowerCase());
  for (const [i, n] of names.entries()) {
    const known = own(SYSTEM, n);
    if (known) return known;
    if (i > 0) continue;
    if (/mono|code|consol|courier/u.test(n)) return MONO;
    if (!/sans/u.test(n) && /serif|garamond|playfair|merriweather|lora|fraunces|baskerville|caslon|libre|crimson|literata|newsreader|spectral/u.test(n))
      return SERIF;
  }
  return SANS;
}

function family(type: Props, want: RegExp): string | undefined {
  const of = (t: Json | undefined): string | undefined => (isProps(t) ? fontIn(own(t, 'fontFamily')) : undefined);
  for (const [k, t] of Object.entries(type)) {
    const f = want.test(k) ? of(t) : undefined;
    if (f) return f;
  }
  return undefined;
}

/** The theme a design.md describes. What it leaves out comes from `light`. */
export function designTheme(d: Doc | string): Theme {
  const { tokens } = designTokens(d);
  const colors = (own(tokens, 'colors') ?? {}) as Props;
  const type = (own(tokens, 'typography') ?? {}) as Props;
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const c = colorIn(own(colors, k));
      if (c) return c;
    }
    return undefined;
  };
  const light = THEMES.light;
  const background = pick('surface', 'background') ?? light.background;
  const heading = family(type, /head|display|title|^h\d/iu);
  const body = family(type, /body|text|paragraph|^p$/iu);
  const any = family(type, /./u);
  return {
    scheme: schemeOf(background),
    background,
    text: pick('on-surface') ?? light.text,
    muted: pick('muted', 'outline') ?? light.muted,
    accent: pick('primary') ?? light.accent,
    font: body ?? any ?? light.font,
    headingFont: heading ?? body ?? any ?? light.headingFont,
  };
}

/** A built-in theme, or the one read from `design`. */
export function themeOf(name: string, design?: Doc | string): Theme {
  if (name === 'dark') return THEMES.dark;
  return name !== 'light' && design !== undefined ? designTheme(design) : THEMES.light;
}
