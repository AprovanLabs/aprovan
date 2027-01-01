// Hosts Registry's QuickJS sandbox off the main thread.
import { parentPort, workerData } from 'node:worker_threads';
import type { ToWorker, FromWorker } from './sandbox.js';
import type * as Quick from '@aprovan/registry-server';

// Only the sandbox is loaded, which keeps this thread small.
const { configureSandbox, runScriptInSandbox } = (await import(
  new URL(
    './sandbox/quickjs.js',
    import.meta.resolve('@aprovan/registry-server'),
  ).href
)) as typeof Quick;
configureSandbox({ concurrency: workerData.slots });

const port = parentPort!;
const send = (m: FromWorker): void => port.postMessage(m);
const stops = new Map<number, AbortController>();
const calls = new Map<number, (m: ToWorker & { t: 'answer' }) => void>();
let next = 0;

port.on('message', (m: ToWorker) => {
  if (m.t === 'stop') return stops.get(m.id)?.abort();
  if (m.t === 'answer') {
    calls.get(m.call)?.(m);
    return void calls.delete(m.call);
  }
  const { id } = m;
  const stop = new AbortController();
  stops.set(id, stop);
  runScriptInSandbox({
    source: m.source,
    filename: `${m.name}.js`,
    input: m.input,
    namespaces: m.namespaces,
    signal: stop.signal,
    timeoutMs: m.timeoutMs,
    log: (level, parts) => send({ t: 'log', id, level, text: parts.join(' ') }),
    dispatch: (ns, op, args, profile) =>
      new Promise((done, no) => {
        const call = next++;
        calls.set(call, (a) =>
          a.error ? no({ error: a.error }) : done(a.data),
        );
        send({
          t: 'call',
          id,
          call,
          ns,
          op,
          args,
          ...(profile ? { profile } : {}),
        });
      }),
  })
    .then(
      (data) => send({ t: 'done', id, data }),
      (e: Error & { status?: number }) =>
        send({
          t: 'done',
          id,
          error: {
            message: e.message,
            ...(e.status ? { status: e.status } : {}),
          },
        }),
    )
    .finally(() => stops.delete(id));
});
