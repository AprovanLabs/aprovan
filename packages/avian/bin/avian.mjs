#!/usr/bin/env node
// node:sqlite announces itself as experimental on Node 22.
process.removeAllListeners('warning');
const { main } = await import('../dist/cli.js');
await main(process.argv.slice(2));
