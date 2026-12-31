import { expect, test } from 'vitest';
import { boards } from '../src/canvas/index.js';
import { boardAssets } from '../src/vite/index.js';

test('shows whiteboards', () => {
  expect(boards.shows({ path: 'a.excalidraw' })).toBe(true);
});

test('serves fonts with the build', () => {
  const p = boardAssets({ base: '/app/', skipXiaolai: true });
  expect(p.config().define.__DOCS_BOARD_ASSETS__).toBe(
    '"/app/assets/excalidraw-0.18.1/"',
  );
  const out: string[] = [];
  p.generateBundle.call({ emitFile: (f) => (out.push(f.fileName), '') });
  expect(out.length).toBeGreaterThan(0);
  expect(out[0]!.startsWith('assets/excalidraw-0.18.1/fonts/')).toBe(true);
  expect(out.some((f) => f.includes('Xiaolai'))).toBe(false);
});
