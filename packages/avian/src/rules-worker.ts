import { parentPort } from 'node:worker_threads';
import { createSandbox, serveWorker } from '@aprovan/rules-sandbox';

serveWorker(parentPort!, createSandbox());
