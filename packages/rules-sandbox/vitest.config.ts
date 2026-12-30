import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '#wasm': fileURLToPath(new URL('./src/wasm.node.ts', import.meta.url)),
    },
  },
  test: {
    include: ['__tests__/**/*.test.ts'],
    testTimeout: 30_000,
  },
});
