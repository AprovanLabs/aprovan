import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import {
  connectWorker,
  createRules,
  createSandbox,
  createWorker,
  type Executor,
  SandboxError,
  serveWorker,
  type WorkerHandle,
  type WorkerOptions,
} from '../src/index.js';

const never = new Promise<never>(() => {});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fake = (run: Executor['run']): Executor => ({
  run,
  fold: (p, f, l) => run(p, [f.state, ...f.moves], l),
});

function pair(executor: Executor | Promise<Executor>): WorkerHandle {
  const { port1, port2 } = new MessageChannel();
  serveWorker(port2, executor);
  port2.unref();
  return connectWorker(port1);
}

/** Workers that echo their program, hang on 'hang', and never load when told. */
function setup(o: Partial<WorkerOptions> = {}, loads = true) {
  const workers: { killed: boolean; fail: () => void }[] = [];
  const exec = createWorker(
    () => {
      const { port1, port2 } = new MessageChannel();
      serveWorker(
        port2,
        loads ? fake(async (p) => (p === 'hang' ? never : p)) : never,
      );
      port2.unref();
      const h = connectWorker(port1);
      const w = {
        killed: false,
        fail: () => void port1.emit('error', new Error('failed')),
      };
      workers.push(w);
      return {
        ...h,
        kill() {
          w.killed = true;
          h.kill();
          port2.close();
        },
      };
    },
    { timeoutMs: 40, startMs: 80, ...o },
  );
  return { exec, workers };
}

describe('worker transport', () => {
  it('carries calls and failures across a port', async () => {
    const h = pair(
      fake(async (p, args, limits) => {
        if (p === 'bad') throw new SandboxError('budget', 'slow');
        if (p === 'odd') throw new Error('odd');
        return [args, limits ?? null];
      }),
    );
    await h.ready;
    expect(await h.run('ok', [5, undefined])).toEqual([[5, null], null]);
    expect(await h.run('ok', [], { ticks: 3 })).toEqual([[], { ticks: 3 }]);
    expect(await h.fold('ok', { state: 1, moves: [2] })).toEqual([
      [1, 2],
      null,
    ]);
    await expect(h.run('bad', [])).rejects.toMatchObject({ kind: 'budget' });
    await expect(h.run('odd', [])).rejects.toMatchObject({ kind: 'engine' });
    await expect(h.run('ok', [1n])).rejects.toThrow(TypeError);
    h.kill();
    await expect(h.run('ok', [])).rejects.toMatchObject({ kind: 'engine' });
  });

  it('sends results as JSON text', async () => {
    const { port1, port2 } = new MessageChannel();
    serveWorker(port2, createSandbox());
    const sent: any[] = [];
    port1.on('message', (m) => sent.push(m));
    const h = connectWorker(port1);
    const deep = await h.run(
      '() => { let v = 0; for (let i = 0; i < 256; i++) v = [v]; return v; }',
      [],
    );
    expect(sent[1].output).toBe(JSON.stringify(deep));
    expect(sent[1].output).toHaveLength(513);
    await expect(
      h.fold('(s, m, seed) => { if (m === seed) throw new Error("x"); }', {
        state: 0,
        moves: [1, 2],
        seed: 2,
      }),
    ).rejects.toMatchObject({ kind: 'thrown', moveIndex: 1 });
    h.kill();
  });

  it('speaks to browser-style ports', async () => {
    const { port1, port2 } = new globalThis.MessageChannel();
    const web = (p: MessagePort) => ({
      postMessage: (m: unknown) => p.postMessage(m),
      addEventListener: (e: string, f: any) => p.addEventListener(e, f),
      start: () => p.start(),
      close: () => p.close(),
    });
    serveWorker(
      web(port2),
      fake(async (_, a) => a[0]),
    );
    const h = connectWorker(web(port1));
    expect(await h.run('x', ['hi'])).toBe('hi');
    h.kill();
    port2.close();
  });

  it('fails calls when the executor could not load', async () => {
    const exec = createWorker(() =>
      pair(Promise.reject(new Error('no engine'))),
    );
    await expect(exec.run('x', [])).rejects.toMatchObject({
      kind: 'engine',
      message: 'no engine',
    });
    expect(exec.stats().alive).toBe(false);
  });
});

describe('supervised worker', () => {
  it('kills a stuck worker and carries on with another', async () => {
    const { exec, workers } = setup();
    const all = await Promise.allSettled(
      ['a', 'hang', 'b'].map((p) => exec.run(p, [])),
    );
    expect(all).toMatchObject([
      { value: 'a' },
      { reason: { kind: 'engine', message: 'The program took too long' } },
      { value: 'b' },
    ]);
    expect(workers.map((w) => w.killed)).toEqual([true, false]);
    exec.close();
  });

  it('replaces a worker that failed', async () => {
    const { exec, workers } = setup();
    const stuck = exec.run('hang', []);
    await sleep(5);
    workers[0].fail();
    await expect(stuck).rejects.toMatchObject({ kind: 'engine' });
    expect(await exec.run('a', [])).toBe('a');
    // A worker that dies while idle is replaced before the next call.
    workers[1].fail();
    await sleep(5);
    expect(await exec.run('b', [])).toBe('b');
    expect(workers.map((w) => w.killed)).toEqual([true, true, false]);
    exec.close();
  });

  it('gives up on a worker that never loads', async () => {
    const { exec, workers } = setup({}, false);
    await expect(exec.run('a', [])).rejects.toThrow('too long');
    expect(workers[0].killed).toBe(true);
    expect(exec.stats().alive).toBe(false);
  });

  it('reports a worker that cannot be spawned', async () => {
    const exec = createWorker(() => {
      throw new Error('nope');
    });
    await expect(exec.run('a', [])).rejects.toMatchObject({
      kind: 'engine',
      message: 'nope',
    });
  });

  it('runs one call at a time and sheds load', async () => {
    let active = 0;
    let peak = 0;
    let spawned = 0;
    const exec = createWorker(
      () => {
        spawned++;
        return {
          ...fake(async (p) => {
            if (p === 'hang') return never;
            peak = Math.max(peak, ++active);
            await sleep(5);
            active--;
            return p;
          }),
          kill() {},
        };
      },
      { queue: 2, waitMs: 1000, timeoutMs: 50 },
    );
    const all = await Promise.allSettled(
      ['a', 'b', 'c', 'd'].map((p) => exec.run(p, [])),
    );
    expect(peak).toBe(1);
    expect(all.map((r) => r.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'rejected',
    ]);
    expect(all[3]).toMatchObject({ reason: { kind: 'busy' } });
    await expect(exec.run('hang', [])).rejects.toThrow();
    expect(await exec.run('ok', [])).toBe('ok');
    expect(spawned).toBe(2);
    exec.close();
  });

  it('refuses calls that waited too long', async () => {
    const { exec } = setup({ timeoutMs: 200, waitMs: 20 });
    const stuck = exec.run('hang', []).catch((e) => e.kind);
    await expect(exec.run('a', [])).rejects.toMatchObject({ kind: 'busy' });
    expect(exec.stats()).toEqual({ waiting: 0, busy: true, alive: true });
    exec.close();
    expect(await stuck).toBe('engine');
  });

  it('stops an idle worker and starts again', async () => {
    const { exec, workers } = setup({ idleMs: 20 });
    await exec.run('a', []);
    await sleep(60);
    expect(workers[0].killed).toBe(true);
    expect(await exec.run('b', [])).toBe('b');
    exec.close();
  });

  it('refuses everything once closed', async () => {
    const { exec } = setup();
    const all = Promise.allSettled([exec.run('hang', []), exec.run('a', [])]);
    await sleep(5);
    exec.close();
    expect((await all).map((r: any) => r.reason.kind)).toEqual([
      'engine',
      'busy',
    ]);
    await expect(exec.run('a', [])).rejects.toMatchObject({ kind: 'busy' });
  });

  it('checks its options', () => {
    expect(() => createWorker(() => pair(never), { timeoutMs: 0 })).toThrow(
      RangeError,
    );
  });

  it('refuses oversized calls before queueing them', async () => {
    let spawned = 0;
    const exec = createWorker(
      () => {
        spawned++;
        return pair(createSandbox({ limits: { inputChars: 100 } }));
      },
      { queue: 0 },
    );
    const size = { kind: 'size' };
    await expect(
      exec.run('() => 1', [], { programChars: 3 }),
    ).rejects.toMatchObject(size);
    expect(spawned).toBe(0);
    await exec.run('() => 1', []);
    const running = exec.run('() => 2', []);
    await expect(exec.run('() => 1', ['x'.repeat(200)])).rejects.toMatchObject(
      size,
    );
    expect(await running).toBe(2);
    expect(
      await exec.run('(s) => s.length', ['x'.repeat(200)], {
        inputChars: 500,
      }),
    ).toBe(200);
    exec.close();
  });

  it('runs rules on a real sandbox', async () => {
    const exec = createWorker(() => pair(createSandbox()), {
      timeoutMs: 5000,
      startMs: 5000,
    });
    const rules = createRules<number, number>(exec, '(s, m) => s + m');
    expect(await rules.replay(0, [1, 2, 3], null, { chunk: 2 })).toEqual({
      state: 6,
      applied: 3,
    });
    exec.close();
  });
});
