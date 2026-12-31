// Chooses which widgets on a whiteboard run.

export interface Spot {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  /** The visible part of the scene. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  zoom: number;
}

/** Below this many screen pixels a widget is too small to use. */
const SMALLEST = 110;
const LINGER = 15_000;

export const limitFor = (width: number): number => (width < 700 ? 3 : 6);

/**
 * Widgets in view run, the chosen one and those nearest the middle first.
 * Ones that left the view keep running for a while if there is room.
 */
export class Scheduler {
  private on = new Map<string, number>();
  private chosen = '';
  private listeners = new Set<() => void>();

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  runs = (id: string): boolean => this.on.has(id);

  choose(id: string): void {
    this.chosen = id;
  }

  plan(
    spots: Spot[],
    v: Viewport,
    limit: number,
    busy = '',
    now = Date.now(),
  ): void {
    const cx = (v.left + v.right) / 2;
    const cy = (v.top + v.bottom) / 2;
    const ranked: { id: string; rank: number }[] = [];
    const seen = new Set<string>();
    for (const s of spots) {
      const w = Math.min(s.x + s.width, v.right) - Math.max(s.x, v.left);
      const h = Math.min(s.y + s.height, v.bottom) - Math.max(s.y, v.top);
      if (w <= 0 || h <= 0) continue;
      seen.add(s.id);
      const first = s.id === busy || s.id === this.chosen;
      const running = this.on.has(s.id);
      const size = Math.min(s.width, s.height) * v.zoom;
      if (!first && size < SMALLEST * (running ? 0.8 : 1)) continue;
      const share = (w * h) / Math.max(1, s.width * s.height);
      const away = Math.hypot(s.x + s.width / 2 - cx, s.y + s.height / 2 - cy);
      const span = Math.hypot(v.right - v.left, v.bottom - v.top) || 1;
      // Running widgets are favored a little, so panning doesn't churn.
      ranked.push({
        id: s.id,
        rank: first
          ? -10 + (s.id === busy ? -1 : 0)
          : away / span - share * 0.5 - (running ? 0.15 : 0),
      });
    }
    ranked.sort((a, b) => a.rank - b.rank);
    const next = new Map<string, number>();
    for (const r of ranked.slice(0, limit)) next.set(r.id, now);
    const ids = new Set(spots.map((s) => s.id));
    for (const [id, at] of [...this.on].sort((a, b) => b[1] - a[1])) {
      if (next.size >= limit) break;
      if (next.has(id) || !ids.has(id)) continue;
      if (id === busy || (!seen.has(id) && now - at < LINGER)) next.set(id, at);
    }
    const changed =
      next.size !== this.on.size ||
      [...next.keys()].some((id) => !this.on.has(id));
    this.on = next;
    if (changed) this.listeners.forEach((l) => l());
  }
}

/** Lets a fixed number of widgets run, in the order they asked. */
export class Slots {
  private live = new Set<object>();
  private waiting = new Set<() => void>();
  constructor(public limit = 4) {}

  /** Takes a slot, or calls `retry` once one frees up. */
  claim(me: object, retry: () => void): boolean {
    if (this.live.has(me)) return true;
    if (this.live.size >= this.limit) {
      this.waiting.add(retry);
      return false;
    }
    this.waiting.delete(retry);
    this.live.add(me);
    return true;
  }

  release(me: object, retry: () => void): void {
    this.waiting.delete(retry);
    if (this.live.delete(me)) [...this.waiting][0]?.();
  }
}

/** Whether widgets are paused everywhere in this page. */
export class Pause {
  private listeners = new Set<() => void>();
  constructor(
    private off = false,
    private keep: (off: boolean) => void = () => undefined,
  ) {}
  get = (): boolean => this.off;
  set = (off: boolean): void => {
    this.off = off;
    this.keep(off);
    this.listeners.forEach((l) => l());
  };
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}
