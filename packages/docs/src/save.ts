// Saves one open file's edits after a pause and takes in edits from
// elsewhere. Shared by every editor.
import type { Merged } from './conflict.js';
import { isMarkdown, kindOf } from './files.js';
import { suffixType } from './typed/names.js';
import type { HostFiles, Version } from './host.js';
import { merge } from './merge.js';
import { DocError } from './types.js';
import { Direct, type Rewrite } from './writer.js';

declare function setTimeout(fn: () => void, ms: number): unknown;
declare function clearTimeout(timer: unknown): void;

export interface SaveState {
  status: 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';
  /** Why saving failed. */
  problem: string;
  /** The other version, during a conflict. */
  theirs: Version | null;
}

export interface SaveOptions {
  /** Milliseconds of quiet before saving. */
  pause?: number;
  /**
   * Whether edits made elsewhere are merged in. Defaults to true for
   * documents and whiteboards and false otherwise.
   */
  merge?: boolean | ((base: string, mine: string, theirs: string) => Merged);
  /** Told when edits left behind by a closed file couldn't be saved. */
  onLost?: (path: string, why: string) => void;
  /** Told when a change made outside an editor was saved. */
  onSaved?: (path: string, version: Version) => void;
}

export const isConflict = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === 'conflict';

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** Saves one file's edits, one write at a time. */
export class Saver {
  state: SaveState = { status: 'saved', problem: '', theirs: null };
  rev: string;
  /** The text at `rev`. */
  saved: string;
  /** The text with edits made here. */
  text: string;
  /** Versions this saver has moved past. */
  past = new Set<string>();
  /** Shows a version that arrived from elsewhere or was merged. */
  onShow: (text: string, merged: boolean) => void = () => undefined;
  onSaved: (version: Version) => void = () => undefined;
  /** Hands over edits not yet given to `edit`. */
  collect: () => void = () => undefined;
  private timer: unknown;
  private running: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private synced = '';
  private pause: number;
  private merge?: (base: string, mine: string, theirs: string) => Merged;

  constructor(
    private files: HostFiles,
    /** Where the file is. Update it when the file moves. */
    public path: string,
    version: Version,
    options: SaveOptions = {},
  ) {
    this.rev = version.rev;
    this.saved = this.text = version.text;
    this.pause = options.pause ?? 1500;
    const kind = kindOf(path);
    const how =
      options.merge ??
      (kind === 'whiteboard' ||
        isMarkdown(kind) ||
        (kind === 'data' && Boolean(suffixType(path))));
    if (how)
      this.merge =
        how === true ? (b, m, t) => merge(b, m, t, { path: this.path }) : how;
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  get = (): SaveState => this.state;

  private set(
    status: SaveState['status'],
    problem = '',
    theirs: Version | null = null,
  ): void {
    this.state = { status, problem, theirs };
    for (const l of this.listeners) l();
  }

  private later(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.pause);
  }

  get dirty(): boolean {
    return this.text !== this.saved || Boolean(this.running);
  }

  edit(text: string): void {
    this.text = text;
    clearTimeout(this.timer);
    if (this.state.status === 'conflict') return;
    if (!this.running) this.set(text === this.saved ? 'saved' : 'dirty');
    if (text !== this.saved) this.later();
  }

  /** Rewrites the current text and shows the result. */
  change(edit: Rewrite): void {
    this.collect();
    const next = edit(this.text);
    if (next === this.text) return;
    this.edit(next);
    this.onShow(next, true);
  }

  /** Replaces everything here with another version. */
  adopt(v: Version): void {
    clearTimeout(this.timer);
    this.move(v.rev);
    this.saved = this.text = v.text;
    this.set('saved');
  }

  private move(rev: string): void {
    if (rev !== this.rev) this.past.add(this.rev);
    this.past.delete(rev);
    this.rev = rev;
  }

  private joined(base: string, mine: string, theirs: string) {
    try {
      const r = this.merge?.(base, mine, theirs);
      return r && !r.conflicts.length ? r.text : undefined;
    } catch {
      return undefined;
    }
  }

  private absorb(theirs: Version): boolean {
    this.collect();
    const text = this.joined(this.saved, this.text, theirs.text);
    if (text === undefined) return false;
    this.move(theirs.rev);
    this.saved = theirs.text;
    this.state = { status: 'saved', problem: '', theirs: null };
    this.edit(text);
    this.onShow(text, true);
    return true;
  }

  private take(theirs: Version): void {
    if (this.absorb(theirs)) return;
    clearTimeout(this.timer);
    this.set('conflict', '', theirs);
  }

  /**
   * Takes in a version read elsewhere. `latest` is the newest revision the
   * host knows of, which tells a stale read from a return to old content.
   */
  receive(v: Version, latest = v.rev): void {
    if (latest === this.rev) this.synced = latest;
    if (this.state.status === 'saving' || v.rev === this.rev) return;
    // A copy fetched before the last save may arrive after it.
    if (this.past.has(v.rev) && (latest !== v.rev || this.synced !== this.rev))
      return;
    // The list already agrees, so a later return to an older version counts.
    if (latest === v.rev) this.synced = v.rev;
    this.collect();
    if (v.text === this.saved || v.text === this.text) return this.adopt(v);
    if (this.dirty) return this.take(v);
    this.adopt(v);
    this.onShow(v.text, false);
  }

  /** Settles a conflict by keeping the other version. */
  discard(): void {
    const theirs = this.state.theirs;
    if (!theirs) return;
    this.adopt(theirs);
    this.onShow(theirs.text, false);
  }

  /** Settles a conflict by keeping the edits made here. */
  overwrite(): Promise<void> {
    const theirs = this.state.theirs;
    if (theirs) {
      this.move(theirs.rev);
      this.saved = theirs.text;
      this.set('dirty');
    }
    return this.flush();
  }

  async flush(): Promise<void> {
    this.collect();
    clearTimeout(this.timer);
    while (this.running) await this.running;
    if (this.state.status === 'conflict') return;
    if (this.text === this.saved) {
      if (this.state.status !== 'saved') this.set('saved');
      return;
    }
    this.running = this.send(this.text).finally(() => (this.running = null));
    await this.running;
  }

  private async send(text: string): Promise<void> {
    this.set('saving');
    try {
      if (!this.files.write)
        throw new DocError('unavailable', 'Files are read-only here');
      const out = await this.files.write(this.path, text, this.rev);
      const stored = out.text ?? text;
      if (stored !== text) {
        this.collect();
        const next =
          this.text === text ? stored : this.joined(text, this.text, stored);
        if (next === undefined) {
          clearTimeout(this.timer);
          return this.set('conflict', '', { rev: out.rev, text: stored });
        }
        this.text = next;
      }
      this.move(out.rev);
      this.saved = stored;
      this.onSaved({ rev: out.rev, text: stored });
      if (stored !== text) this.onShow(this.text, true);
      if (this.text === stored) this.set('saved');
      else {
        this.set('dirty');
        this.later();
      }
    } catch (e) {
      if (isConflict(e)) {
        const latest = await this.files.read(this.path).catch(() => null);
        if (latest) return this.take(latest);
      }
      this.set('error', messageOf(e));
    }
  }
}

/**
 * The savers of every open file, keyed by file id. Edits keep saving after
 * their view closes, and ones that couldn't be saved return on reopening.
 */
export class Saves {
  private open = new Map<string, Saver>();
  private leaving = new Map<string, Promise<void>>();
  private drafts = new Map<string, Saver>();

  constructor(
    private files: HostFiles,
    private options: SaveOptions = {},
  ) {}

  /** The saver for a file, resuming any edits left unsaved. */
  saver(id: string, path: string, version: Version): Saver {
    const draft = this.drafts.get(id);
    this.drafts.delete(id);
    if (draft) draft.path = path;
    return draft ?? new Saver(this.files, path, version, this.options);
  }

  /** The saver of a file that is open now. */
  get(id: string): Saver | undefined {
    return this.open.get(id);
  }

  /** Marks a saver open. The returned function closes it. */
  hold(id: string, s: Saver): () => void {
    this.open.set(id, s);
    return () => {
      if (this.open.get(id) === s) this.open.delete(id);
      s.collect();
      s.collect = () => undefined;
      if (!s.dirty) return;
      const done = (async () => {
        await s.flush();
        await s.flush();
        if (s.text !== s.saved) {
          s.onShow = () => undefined;
          this.drafts.set(id, s);
          this.options.onLost?.(
            s.path,
            s.state.problem || 'Someone else changed it at the same time.',
          );
        }
      })().finally(() => this.leaving.delete(id));
      this.leaving.set(id, done);
    };
  }

  /** Whether a closed file is still saving. */
  isLeaving(id: string): boolean {
    return this.leaving.has(id);
  }

  settled(id: string): Promise<void> {
    return this.leaving.get(id) ?? Promise.resolve();
  }

  /** Finishes pending saves of one file, or of all. */
  async flush(id?: string): Promise<void> {
    const ids = id === undefined ? [...this.open.keys()] : [id];
    for (const k of ids) {
      const s = this.open.get(k);
      if (!s) continue;
      await s.flush();
      await s.flush();
    }
    const direct = [...this.directs]
      .filter(([k]) => id === undefined || k === id)
      .map(([, d]) => d.flush());
    await Promise.all(direct);
    if (id === undefined)
      await Promise.all([...this.leaving.values(), ...this.queue.values()]);
    else await Promise.all([this.settled(id), this.queue.get(id)]);
  }

  /**
   * Rewrites any file. Goes through its open saver when it has one, and
   * otherwise reads and writes it, retrying on newer versions.
   */
  change(id: string, path: string, edit: Rewrite): Promise<Version> {
    const run = async (): Promise<Version> => {
      await this.leaving.get(id);
      const s = this.open.get(id) ?? this.drafts.get(id);
      if (s) {
        s.change(edit);
        await s.flush();
        await s.flush();
        if (s.state.status !== 'saved')
          throw new Error(s.state.problem || `${path} couldn't be saved`);
        return { rev: s.rev, text: s.saved };
      }
      if (!this.files.write)
        throw new DocError('unavailable', 'Files are read-only here');
      for (let tries = 0; ; tries++) {
        const now = await this.files.read(path);
        const next = edit(now.text);
        if (next === now.text) return now;
        try {
          const out = await this.files.write(path, next, now.rev);
          return { rev: out.rev, text: out.text ?? next };
        } catch (e) {
          if (!isConflict(e) || tries >= 3) throw e;
        }
      }
    };
    const done = (this.queue.get(id) ?? Promise.resolve()).then(run, run);
    const tail = done.then(
      () => undefined,
      () => undefined,
    );
    this.queue.set(id, tail);
    void tail.then(() => this.queue.get(id) === tail && this.queue.delete(id));
    return done;
  }
  private queue = new Map<string, Promise<void>>();
  private directs = new Map<string, Direct>();

  /** The shared writer for a file as a view read it. */
  direct(id: string, path: string, v: Version): Direct {
    let d = this.directs.get(id);
    if (!d) {
      d = new Direct(this.files, path, v, (this.options.pause ?? 1500) * 0.6, {
        open: () => this.open.get(id),
        settled: () => this.settled(id),
        saved: (p, out) => this.options.onSaved?.(p, out),
      });
      this.directs.set(id, d);
      if (this.directs.size > 40)
        for (const [k, x] of this.directs)
          if (x !== d && !x.listeners.size && !x.busy) {
            this.directs.delete(k);
            break;
          }
    }
    d.path = path;
    return d;
  }

  /** Whether any edit is still waiting to be saved. */
  get unsaved(): boolean {
    return (
      this.drafts.size > 0 ||
      [...this.directs.values()].some((d) => d.busy) ||
      [...this.open.values()].some((s) => s.dirty)
    );
  }
}
export type { Rewrite } from './writer.js';
