// Saves small changes, such as an answer, into a file's source. An open
// editor takes them through its own saver. Elsewhere they go straight to
// the file, and every view of that file shows them at once.
import type { HostFiles, Version } from './host.js';
import type { Saver } from './save.js';
import { DocError } from './types.js';

declare function setTimeout(fn: () => void, ms: number): unknown;
declare function clearTimeout(timer: unknown): void;

/** Rewrites a file's source. May throw to refuse, and may run again. */
export type Rewrite = (source: string) => string;

export interface WriteOptions {
  /** Waits for a pause before saving, as while typing. */
  soon?: boolean;
  /** A waiting change with the same key is replaced. */
  key?: string;
}

/** One way to change a file's source from any view of it. */
export interface Writer {
  /** Applies a change and saves it. Throws when the change refuses. */
  write(edit: Rewrite, o?: WriteOptions): Promise<void>;
  /** Saves what is waiting now. */
  flush(): void;
}

export const writerOf = (s: Saver): Writer => ({
  write: (edit, o) => {
    s.change(edit);
    if (!o?.soon) void s.flush();
    return Promise.resolve();
  },
  flush: () => void s.flush(),
});

interface Pending {
  edit: Rewrite;
  key?: string;
  done: () => void;
  fail: (e: unknown) => void;
}

const fold = (text: string, list: Pending[]): string =>
  list.reduce((t, p) => {
    try {
      return p.edit(t);
    } catch {
      return t;
    }
  }, text);

/** Direct saves of one file, shared by every view of it. */
export class Direct implements Writer {
  rev: string;
  path: string;
  text: string;
  shown: string;
  past = new Set<string>();
  sending: Pending[] = [];
  waiting: Pending[] = [];
  running: Promise<void> | null = null;
  touched = false;
  private timer: unknown;
  listeners = new Set<() => void>();

  constructor(
    private files: HostFiles,
    path: string,
    v: Version,
    private pause: number,
    private around: {
      open: () => Saver | undefined;
      settled: () => Promise<void>;
      saved: (path: string, v: Version) => void;
    },
  ) {
    this.path = path;
    this.rev = v.rev;
    this.shown = this.text = v.text;
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  get = (): string => (this.touched ? this.shown : '');

  get busy(): boolean {
    return Boolean(this.running) || this.waiting.length > 0;
  }

  private show(): void {
    this.shown = fold(this.text, [...this.sending, ...this.waiting]);
    for (const l of this.listeners) l();
  }

  private move(rev: string, text: string): void {
    if (rev !== this.rev) this.past.add(this.rev);
    this.past.delete(rev);
    this.rev = rev;
    this.text = text;
  }

  /** Takes in what a view read. `latest` is the newest known revision. */
  see(v: Version, latest = v.rev): void {
    if (v.rev === this.rev || this.running) return;
    if (this.past.has(v.rev) && latest !== v.rev) return;
    this.move(v.rev, v.text);
    this.show();
  }

  /** The text to show in place of what a view read. */
  over(v: Version, latest = v.rev): string {
    if (!this.touched) return v.text;
    return v.rev === this.rev ||
      this.running ||
      (this.past.has(v.rev) && latest !== v.rev)
      ? this.shown
      : v.text;
  }

  write = (edit: Rewrite, o: WriteOptions = {}): Promise<void> => {
    const s = this.around.open();
    if (s && !this.busy) return writerOf(s).write(edit, o);
    edit(this.shown);
    this.touched = true;
    const out = new Promise<void>((done, fail) => {
      const same = o.key ? this.waiting.findIndex((p) => p.key === o.key) : -1;
      if (same >= 0) this.waiting.splice(same, 1)[0]!.done();
      this.waiting.push({ edit, key: o.key, done, fail });
    });
    this.show();
    clearTimeout(this.timer);
    if (o.soon) this.timer = setTimeout(() => void this.flush(), this.pause);
    else void this.flush();
    return out;
  };

  flush = async (): Promise<void> => {
    clearTimeout(this.timer);
    while (this.running) await this.running;
    if (!this.waiting.length) return;
    this.sending = this.waiting;
    this.waiting = [];
    this.running = this.send().finally(() => {
      this.running = null;
      this.show();
    });
    await this.running;
  };

  private async send(): Promise<void> {
    const list = this.sending;
    try {
      await this.around.settled();
      if (!this.files.write)
        throw new DocError('unavailable', 'Files are read-only here');
      for (let tries = 0; ; tries++) {
        const text = list.reduce((t, p) => p.edit(t), this.text);
        if (text === this.text) break;
        try {
          const out = await this.files.write(this.path, text, this.rev);
          this.move(out.rev, out.text ?? text);
          break;
        } catch (e) {
          if (
            (e as { code?: unknown } | null)?.code !== 'conflict' ||
            tries > 2
          )
            throw e;
          const now = await this.files.read(this.path);
          this.move(now.rev, now.text);
        }
      }
      for (const p of list) p.done();
      this.around.saved(this.path, { rev: this.rev, text: this.text });
    } catch (e) {
      for (const p of list) p.fail(e);
    } finally {
      this.sending = [];
    }
  }
}
