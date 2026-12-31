// Draws an app's logo beside its title as one SVG. The title is outlined, so
// it looks the same on every device.
import { readFileSync } from "node:fs";

const fail = (message) => {
  throw new Error(message);
};

const font = JSON.parse(readFileSync(new URL("./glyphs.json", import.meta.url), "utf8"));
const kern = new Map();
for (const [by, pairs] of Object.entries(font.kern))
  for (let i = 0; i < pairs.length; i += 2) kern.set(pairs.slice(i, i + 2), Number(by));

// Cognito shows the form logo 60 pixels tall and at most 240 wide, and
// refuses logos wider than 4:1. A fixed canvas keeps every app the same size.
const WIDTH = 240;
const HEIGHT = 60;
const LOGO = 32;
const GAP = 10;
const SIZE = 21;
const TRACKING = -0.015; // em
const SMALLEST = 0.7;

const n = (v) => String(Math.round(v * 100) / 100);
const escape = (s) => s.replaceAll("&", "&amp;");

export const svg = (w, h, body, viewBox = `0 0 ${w} ${h}`) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${viewBox}">${body}</svg>\n`;

/** Splits an SVG file into its viewBox and its contents. */
function parse(text) {
  const clean = String(text)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?xml[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .trim();
  const m = /^<svg\b([^>]*)>([\s\S]*)<\/svg>$/.exec(clean) ?? fail("the logo must be an SVG file");
  const attrs = [...m[1].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1], a[2] ?? a[3]]);
  const get = (k) => attrs.find(([name]) => name === k)?.[1];
  const box = (get("viewBox") ?? `0 0 ${parseFloat(get("width"))} ${parseFloat(get("height"))}`)
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0)
    fail("the logo needs a viewBox");
  const own = ["xmlns", "viewBox", "width", "height", "x", "y", "version", "id", "role", "class", "preserveAspectRatio"];
  const kept = attrs
    .filter(([k]) => !own.includes(k) && !/^(aria|data)-/.test(k))
    .map(([k, v]) => ` ${k}="${v.replace(/"/g, "&quot;")}"`)
    .join("");
  const body = m[2].replace(/<title\b[\s\S]*?<\/title>/g, "").trim();
  return { box, kept, body };
}

/** Lays out the title in font units. */
function shape(title) {
  const chars = [...title];
  const missing = [...new Set(chars.filter((ch) => !Object.hasOwn(font.glyphs, ch)))];
  if (missing.length)
    fail(`the title can't use ${missing.map((ch) => JSON.stringify(ch)).join(" ")}; use Latin letters, digits, and common punctuation`);
  let x = 0;
  const placed = chars.map((ch, i) => {
    const [advance, d] = font.glyphs[ch];
    const at = x;
    x += advance + (kern.get(ch + (chars[i + 1] ?? "")) ?? 0) + (i < chars.length - 1 ? TRACKING * font.em : 0);
    return { at, d };
  });
  return { width: x, placed };
}

/** The logo and title side by side, centered and close to the form below. */
export function lockup(title, logo, theme) {
  title = String(title ?? "").normalize("NFC").trim().replace(/\s+/g, " ");
  if (!title) fail("the title is empty");
  const { box, kept, body } = parse(logo);
  const { width, placed } = shape(title);

  const ratio = box[2] / box[3];
  // Wide marks look heavier than square tiles, so they are drawn shorter.
  const logoH = ratio > 1 ? Math.min(LOGO * 0.9, (LOGO * 1.5) / ratio) : LOGO;
  const logoW = logoH * ratio;
  const natural = logoW + GAP + (width * SIZE) / font.em;
  const fit = Math.min(1, WIDTH / natural);
  if (fit < SMALLEST) fail(`"${title}" is too long to fit beside the logo; shorten it`);

  const left = (WIDTH - natural * fit) / 2;
  const mid = HEIGHT - 4 - (LOGO * fit) / 2;
  const scale = (SIZE * fit) / font.em;
  const baseline = mid + (font.cap * scale) / 2;
  const text = placed
    .filter((g) => g.d)
    .map((g) => `<path transform="translate(${n(g.at)} 0)" d="${g.d}"/>`)
    .join("");
  return svg(
    WIDTH,
    HEIGHT,
    `<title>${escape(title)}</title>` +
      `<svg x="${n(left)}" y="${n(mid - (logoH * fit) / 2)}" width="${n(logoW * fit)}" height="${n(logoH * fit)}" viewBox="${box.join(" ")}"${kept}>${body}</svg>` +
      `<g fill="#${theme.ink}" transform="translate(${n(left + (logoW + GAP) * fit)} ${n(baseline)}) scale(${scale.toFixed(5)})">${text}</g>`,
  );
}

/** The logo alone, centered in a square. */
export function favicon(icon) {
  const { box, kept, body } = parse(icon);
  const [x, y, w, h] = box;
  const side = Math.max(w, h);
  const square = [x - (side - w) / 2, y - (side - h) / 2, side, side].map(n).join(" ");
  return svg(32, 32, kept ? `<g${kept}>${body}</g>` : body, square);
}
