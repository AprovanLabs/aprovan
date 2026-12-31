// Keeps an element in fullscreen for exactly as long as it is wanted.
// Browsers grant and end fullscreen later than asked, so one request runs
// at a time and its outcome is checked against what is wanted by then.

export interface Screen {
  readonly fullscreenElement: Element | null;
  exitFullscreen(): Promise<void>;
  addEventListener(type: 'fullscreenchange', l: () => void): void;
  removeEventListener(type: 'fullscreenchange', l: () => void): void;
}

export interface Fillable {
  requestFullscreen?: () => Promise<void> | undefined;
}

const attempt = (run: () => Promise<void> | undefined): Promise<boolean> => {
  try {
    return Promise.resolve(run()).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
};

class Fill {
  private session: { left: () => void; asked: boolean; seen: boolean } | null =
    null;
  private busy: 'enter' | 'leave' | null = null;
  private watching = false;

  constructor(
    private el: Fillable,
    private screen: Screen,
  ) {}

  private get on(): boolean {
    return (this.screen.fullscreenElement as unknown) === this.el;
  }

  private changed = (): void => {
    if (this.session && this.on && this.busy !== 'leave')
      this.session.seen = true;
    this.settle();
  };

  private watch(): void {
    const want = Boolean(this.session || this.busy);
    if (want === this.watching) return;
    this.watching = want;
    if (want) this.screen.addEventListener('fullscreenchange', this.changed);
    else this.screen.removeEventListener('fullscreenchange', this.changed);
  }

  private run(kind: 'enter' | 'leave', act: () => Promise<void> | undefined) {
    this.busy = kind;
    this.watch();
    void attempt(act).then((ok) => {
      this.busy = null;
      // Asking again after a refusal would only be refused again.
      if (kind === 'leave' && (!ok || this.on) && !this.session)
        return this.watch();
      this.settle();
    });
  }

  private settle(): void {
    if (this.busy) return;
    const s = this.session;
    if (s?.seen && !this.screen.fullscreenElement) {
      // The person left fullscreen themselves.
      this.session = null;
      this.watch();
      return s.left();
    }
    if (s && this.on) s.seen = true;
    else if (s && !s.asked && !s.seen) {
      s.asked = true;
      if (this.el.requestFullscreen)
        return this.run('enter', () => this.el.requestFullscreen!());
    } else if (!s && this.on)
      return this.run('leave', () => this.screen.exitFullscreen());
    this.watch();
  }

  hold(left: () => void): () => void {
    const s = { left, asked: false, seen: false };
    this.session = s;
    this.settle();
    return () => {
      if (this.session !== s) return;
      this.session = null;
      this.settle();
    };
  }
}

const fills = new WeakMap<Fillable, Fill>();

/**
 * Shows `el` in fullscreen until the returned function is called. `left`
 * runs when the person leaves fullscreen some other way. Where fullscreen
 * is unavailable or refused, nothing happens.
 */
export function holdFullscreen(
  el: Fillable,
  left: () => void,
  screen: Screen = document,
): () => void {
  let f = fills.get(el);
  if (!f) fills.set(el, (f = new Fill(el, screen)));
  return f.hold(left);
}
