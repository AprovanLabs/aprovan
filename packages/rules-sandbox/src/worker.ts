// Hosts an executor in a worker, so runs stay off the calling thread and a
// wall clock backs up the sandbox's own budget.
import {
  checkCounts,
  checkLimits,
  checkProgram,
  checkSizes,
  decodeFold,
  type Executor,
  encodeArgs,
  encodeFold,
  type FailureKind,
  isSandboxError,
  type Limits,
  MAX_MESSAGE,
  SandboxError,
  sandboxLimits,
} from './contract.js';

type Listener = (event: any) => void;

/** A Node `Worker` or `MessagePort`, or a browser `Worker`, `MessagePort`, or worker scope. */
export interface Port {
  postMessage(message: any): void;
  on?(event: string, listener: Listener): unknown;
  addEventListener?(event: string, listener: Listener): void;
  start?(): void;
  terminate?(): unknown;
  close?(): void;
  ref?(): void;
  unref?(): void;
}

interface Request {
  id: number;
  fold: boolean;
  program: string;
  input: string;
  limits?: Partial<Limits>;
}
type Reply =
  | { ready: true; limits?: Limits }
  // Results travel as JSON text, which every host's structured clone accepts.
  | { id: number; output: string }
  | {
      id: number;
      error: { kind: FailureKind; message: string; moveIndex?: number };
    };

function listen(port: Port, event: string, fn: Listener) {
  if (typeof port.on === 'function') port.on(event, fn);
  else port.addEventListener?.(event, fn);
}
function receive(port: Port, fn: (message: any) => void) {
  if (typeof port.on === 'function') port.on('message', fn);
  else {
    port.addEventListener?.('message', (e) => fn(e.data));
    port.start?.();
  }
}

const text = (e: unknown, fallback: string) =>
  String((e as Error | undefined)?.message || fallback).slice(0, MAX_MESSAGE);

/** Worker side. Answers the calls `connectWorker` sends over `port`. */
export function serveWorker(
  port: Port,
  executor: Executor | PromiseLike<Executor>,
): void {
  const ready = Promise.resolve(executor);
  // A worker that failed to load is ready too: its calls fail at once.
  const announce = (limits?: Limits) =>
    port.postMessage({ ready: true, limits } satisfies Reply);
  ready.then(
    (ex) => announce(sandboxLimits.get(ex)),
    () => announce(),
  );
  receive(port, async ({ id, fold, program, input, limits }: Request) => {
    let reply: Reply;
    try {
      const ex = await ready;
      const value = fold
        ? await ex.fold(program, decodeFold(input), limits)
        : await ex.run(program, JSON.parse(input), limits);
      reply = { id, output: JSON.stringify(value) ?? 'null' };
      port.postMessage(reply);
    } catch (e) {
      const message = text(e, 'The engine failed');
      reply = {
        id,
        error: isSandboxError(e)
          ? { kind: e.kind, message, moveIndex: e.moveIndex }
          : { kind: 'engine', message },
      };
      port.postMessage(reply);
    }
  });
}

/** A running worker as `createWorker` sees it. */
export interface WorkerHandle extends Executor {
  /** Settles once the worker has loaded. */
  readonly ready?: Promise<void>;
  /** Settles if the worker dies on its own. */
  readonly gone?: Promise<void>;
  kill(): void;
}

/** Host side. Talks to a worker that called `serveWorker`. */
export function connectWorker(port: Port): WorkerHandle {
  let next = 0;
  let dead: SandboxError | undefined;
  const pending = new Map<
    number,
    { ok: (v: unknown) => void; no: (e: Error) => void }
  >();
  let loaded!: () => void;
  let died!: () => void;
  const ready = new Promise<void>((ok) => (loaded = ok));
  const gone = new Promise<void>((ok) => (died = ok));

  const fail = (message: string) => {
    dead ??= new SandboxError('engine', message);
    loaded();
    died();
    for (const p of pending.values()) p.no(dead);
    pending.clear();
    port.unref?.();
  };

  receive(port, (reply: Reply) => {
    if ('ready' in reply) {
      if (reply.limits) sandboxLimits.set(handle, reply.limits);
      loaded();
      return;
    }
    loaded();
    const p = pending.get(reply.id);
    if (!p) return;
    pending.delete(reply.id);
    if (!pending.size) port.unref?.();
    if ('error' in reply) {
      const { kind, message, moveIndex } = reply.error;
      p.no(new SandboxError(kind, message, moveIndex));
      return;
    }
    try {
      p.ok(JSON.parse(reply.output));
    } catch {
      p.no(new SandboxError('engine', 'The worker sent an unreadable reply'));
    }
  });
  listen(port, 'error', (e) => fail(text(e, "The worker couldn't start")));
  listen(port, 'messageerror', () =>
    fail('The worker sent an unreadable reply'),
  );
  listen(port, 'exit', () => fail('The worker stopped'));
  // An idle worker doesn't keep a Node process alive.
  port.unref?.();

  const send: Send = (request) =>
    new Promise((ok, no) => {
      if (dead) return no(dead);
      const id = next++;
      pending.set(id, { ok, no });
      port.ref?.();
      try {
        port.postMessage({ id, ...request });
      } catch (e) {
        pending.delete(id);
        if (!pending.size) port.unref?.();
        no(e);
      }
    });

  const handle: WorkerHandle = {
    ready,
    gone,
    ...executorOf(send),
    kill() {
      fail('The worker stopped');
      if (port.terminate) void port.terminate();
      else port.close?.();
    },
  };
  senders.set(handle, send);
  return handle;
}

type Call = Omit<Request, 'id'>;
type Send = (call: Call) => Promise<unknown>;
// Lets a supervisor hand its encoded input straight to a connected worker.
const senders = new WeakMap<WorkerHandle, Send>();

const deliver = (w: WorkerHandle, c: Call): Promise<unknown> => {
  const send = senders.get(w);
  if (send) return send(c);
  return c.fold
    ? w.fold(c.program, decodeFold(c.input), c.limits)
    : w.run(c.program, JSON.parse(c.input), c.limits);
};

function executorOf(send: Send): Executor {
  const call = async (
    fold: boolean,
    program: string,
    encode: () => string,
    limits?: Partial<Limits>,
  ) => {
    checkProgram(program);
    const own = limits === undefined ? undefined : checkLimits(limits);
    if (own) checkSizes(own, program);
    const input = encode();
    if (own) checkSizes(own, program, input);
    return send({ fold, program, input, limits: own });
  };
  return {
    run: (program, args, limits) =>
      call(false, program, () => encodeArgs(args), limits),
    fold: (program, fold, limits) =>
      call(true, program, () => encodeFold(fold), limits),
  };
}

export interface WorkerOptions {
  /**
   * Wall-clock limit on one run. The worker is killed when it passes. Keep it
   * well above the time a full budget takes on the slowest host, or runs that
   * should end in `budget` end in `engine`.
   */
  timeoutMs: number;
  /** Wall-clock limit on starting a worker. */
  startMs: number;
  /** Most calls waiting for the worker. More are refused as `busy`. */
  queue: number;
  /** Longest a call waits in the queue before it is refused as `busy`. */
  waitMs: number;
  /** An unused worker is stopped after this long. */
  idleMs: number;
}

export const DEFAULT_WORKER: Readonly<WorkerOptions> = Object.freeze({
  timeoutMs: 5_000,
  startMs: 10_000,
  queue: 64,
  waitMs: 5_000,
  idleMs: 60_000,
});

const MAX_TIMER = 2 ** 31 - 1;

export interface SupervisedWorker extends Executor {
  /** Calls waiting, and whether one is running. */
  stats(): { waiting: number; busy: boolean; alive: boolean };
  /** Refuses waiting calls, stops the worker, and refuses later calls. */
  close(): void;
}

type Timer = ReturnType<typeof setTimeout>;
const later = (fn: () => void, ms: number, keepAlive = true): Timer => {
  const t = setTimeout(fn, ms);
  if (!keepAlive) (t as { unref?: () => void }).unref?.();
  return t;
};

interface Job {
  call: (w: WorkerHandle) => Promise<unknown>;
  timer?: Timer;
  ok: (v: unknown) => void;
  no: (e: unknown) => void;
}

interface Live {
  handle: WorkerHandle;
  started: boolean;
  stop: (e: SandboxError) => void;
  stopped: Promise<never>;
}

/**
 * Runs calls one at a time on a single worker behind a bounded queue. The
 * worker starts when needed and stops when idle. One that overruns
 * `timeoutMs` or fails as an engine is killed, and the next call starts another.
 */
export function createWorker(
  spawn: () => WorkerHandle,
  options: Partial<WorkerOptions> = {},
): SupervisedWorker {
  const o: WorkerOptions = {
    ...DEFAULT_WORKER,
    ...checkCounts<WorkerOptions>(
      DEFAULT_WORKER,
      options,
      'worker',
      {
        timeoutMs: MAX_TIMER,
        startMs: MAX_TIMER,
        waitMs: MAX_TIMER,
        idleMs: MAX_TIMER,
      },
      { queue: 0 },
    ),
  };
  const jobs: Job[] = [];
  let live: Live | null = null;
  let busy = false;
  let closed = false;
  let idle: Timer | undefined;
  // What the last worker enforced, so oversized calls never take a place.
  let known: Partial<Limits> = {};

  const drop = (
    w: Live,
    e = new SandboxError('engine', 'The worker stopped'),
  ) => {
    if (live === w) live = null;
    w.stop(e);
    w.handle.kill();
  };

  const start = (): Live => {
    let handle: WorkerHandle;
    try {
      handle = spawn();
    } catch (e) {
      throw new SandboxError('engine', text(e, "The worker couldn't start"));
    }
    let stop!: (e: SandboxError) => void;
    const stopped = new Promise<never>((_, no) => (stop = no));
    stopped.catch(() => undefined);
    const w: Live = { handle, started: !handle.ready, stop, stopped };
    handle.gone?.then(() => {
      if (live === w) drop(w);
    });
    return w;
  };

  const within = async <T>(
    w: Live,
    ms: number,
    work: Promise<T>,
  ): Promise<T> => {
    const timer = later(
      () => drop(w, new SandboxError('engine', 'The program took too long')),
      ms,
    );
    try {
      return await Promise.race([w.stopped, work]);
    } finally {
      clearTimeout(timer);
    }
  };

  const runOne = async (job: Job) => {
    live ??= start();
    const w = live;
    try {
      if (!w.started) {
        await within(w, o.startMs, w.handle.ready!);
        w.started = true;
        known = sandboxLimits.get(w.handle) ?? {};
      }
      return await within(w, o.timeoutMs, job.call(w.handle));
    } catch (e) {
      if (isSandboxError(e) && e.kind === 'engine' && live === w) drop(w);
      throw e;
    }
  };

  const pump = async () => {
    if (busy || closed) return;
    clearTimeout(idle);
    const job = jobs.shift();
    if (!job) {
      const w = live;
      if (w) idle = later(() => live === w && drop(w), o.idleMs, false);
      return;
    }
    clearTimeout(job.timer);
    busy = true;
    try {
      job.ok(await runOne(job));
    } catch (e) {
      job.no(e);
    } finally {
      busy = false;
      void pump();
    }
  };

  const enqueue = (call: Job['call']) =>
    new Promise<unknown>((ok, no) => {
      if (closed) return no(new SandboxError('busy', 'The worker is closed'));
      if (busy && jobs.length >= o.queue)
        return no(new SandboxError('busy', 'The worker is busy'));
      const job: Job = { call, ok, no };
      jobs.push(job);
      if (busy) {
        job.timer = later(() => {
          jobs.splice(jobs.indexOf(job), 1);
          no(new SandboxError('busy', 'The worker is busy'));
        }, o.waitMs);
      }
      void pump();
    });

  return {
    ...executorOf(async (c) => {
      if (!closed) checkSizes({ ...known, ...c.limits }, c.program, c.input);
      return enqueue((w) => deliver(w, c));
    }),
    stats: () => ({ waiting: jobs.length, busy, alive: live !== null }),
    close() {
      closed = true;
      clearTimeout(idle);
      for (const j of jobs.splice(0)) {
        clearTimeout(j.timer);
        j.no(new SandboxError('busy', 'The worker is closed'));
      }
      if (live) drop(live, new SandboxError('engine', 'The worker is closed'));
    },
  };
}
