import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';

// Cards on a whiteboard carry a link only because Excalidraw wants one.
// These keep its link icon off them.
const ICONS: [RegExp, string][] = [
  [
    /if\(([\w$]+)\.link&&!([\w$]+)\.selectedElementIds\[\1\.id\]\)/u,
    'if($1.link&&!$1.customData?.block&&!$2.selectedElementIds[$1.id])',
  ],
  [
    /,([\w$]+)\.link&&([\w$]+>=[\w$]+&&[\w$]+\(\1,this\.scene)/u,
    ',$1.link&&!$1.customData?.block&&$2',
  ],
];

export interface BoardAssetsOptions {
  /** Vite's `base`. Defaults to `/`. */
  base?: string;
  /** The folder inside the build output. Defaults to `assets/`. */
  folder?: string;
  /** A folder to resolve `@excalidraw/excalidraw` from. */
  from?: string;
  /** Leaves out the 13 MB Xiaolai family for Chinese, Japanese, and Korean. */
  skipXiaolai?: boolean;
}

interface Res {
  setHeader(name: string, value: string): void;
  end(body: Uint8Array): void;
}

/**
 * A Vite plugin that serves Excalidraw's fonts with the app, drops its CDN
 * fallback, and hides link icons on cards.
 */
export function boardAssets({
  base = '/',
  folder = 'assets/',
  from = process.cwd(),
  skipXiaolai = false,
}: BoardAssetsOptions = {}) {
  const pkg = createRequire(join(from, 'x.js')).resolve(
    '@excalidraw/excalidraw',
  );
  const root = dirname(dirname(dirname(pkg)));
  const { version } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as { version: string };
  const fonts = join(root, 'dist/prod/fonts');
  const dir = `${folder}excalidraw-${version}/`;
  const at = base + dir;
  const files = (readdirSync(fonts, { recursive: true }) as string[])
    .map((f) => f.split(sep).join('/'))
    .filter(
      (f) => f.endsWith('.woff2') && !(skipXiaolai && f.startsWith('Xiaolai')),
    );
  return {
    name: 'docs-board-assets',
    enforce: 'pre' as const,
    config: () => ({
      define: { __DOCS_BOARD_ASSETS__: JSON.stringify(at) },
    }),
    transform(code: string, id: string) {
      if (!id.includes('@excalidraw/excalidraw') || !id.endsWith('.js')) return;
      const cdn = /`https:\/\/esm\.sh\/.{0,200}?\/dist\/prod\/`/u;
      let out = code.replace(
        cdn,
        `(window.location.origin + ${JSON.stringify(at)})`,
      );
      for (const [find, put] of ICONS) out = out.replace(find, put);
      if (out === code) return;
      return { code: out, map: null };
    },
    configureServer(server: {
      middlewares: {
        use(
          path: string,
          fn: (req: { url?: string }, res: Res, next: () => void) => void,
        ): unknown;
      };
    }) {
      server.middlewares.use(`${at}fonts/`, (req, res, next) => {
        const f = decodeURIComponent((req.url ?? '').slice(1));
        if (!files.includes(f)) return next();
        res.setHeader('content-type', 'font/woff2');
        res.end(readFileSync(join(fonts, f)));
      });
    },
    generateBundle(this: {
      emitFile(f: {
        type: 'asset';
        fileName: string;
        source: Uint8Array;
      }): string;
    }) {
      for (const f of files)
        this.emitFile({
          type: 'asset',
          fileName: `${dir}fonts/${f}`,
          source: readFileSync(join(fonts, f)),
        });
    },
  };
}
