import { afterEach, expect, test, vi } from 'vitest';
import { focusSoon } from '../src/editor/autofocus.js';
import { holdFullscreen } from '../src/view/fullscreen.js';

/** A browser that grants and ends fullscreen only when told to. */
function browser() {
  const events = new EventTarget();
  const queue: (() => void)[] = [];
  const log: string[] = [];
  const screen = {
    fullscreenElement: null as Element | null,
    addEventListener: (t: string, l: () => void) =>
      events.addEventListener(t, l),
    removeEventListener: (t: string, l: () => void) =>
      events.removeEventListener(t, l),
    exitFullscreen: () => later('leave', null),
  };
  const set = (to: Element | null): void => {
    screen.fullscreenElement = to;
    events.dispatchEvent(new Event('fullscreenchange'));
  };
  const later = (what: string, to: Element | null): Promise<void> => {
    log.push(what);
    return new Promise((done) =>
      queue.push(() => {
        set(to);
        done();
      }),
    );
  };
  const el = {
    requestFullscreen: () => later('enter', el as unknown as Element),
  };
  const tick = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const step = async (): Promise<void> => {
    queue.shift()!();
    await tick();
  };
  let left = 0;
  const hold = () => holdFullscreen(el, () => left++, screen);
  return {
    hold,
    step,
    log,
    leave: () => set(null),
    on: () => screen.fullscreenElement !== null,
    left: () => left,
  };
}

afterEach(() => vi.useRealTimers());

test('leaves fullscreen that arrives after it was released', async () => {
  const b = browser();
  b.hold()();
  await b.step();
  await b.step();
  expect(b.on()).toBe(false);
  expect(b.log).toEqual(['enter', 'leave']);
  expect(b.left()).toBe(0);
});

test('tells when the person leaves fullscreen', async () => {
  const b = browser();
  const release = b.hold();
  await b.step();
  b.leave();
  release();
  expect(b.left()).toBe(1);
  expect(b.log).toEqual(['enter']);
});

test('holding again keeps or regains fullscreen', async () => {
  const b = browser();
  b.hold()();
  const release = b.hold();
  await b.step();
  expect(b.on()).toBe(true);
  expect(b.log).toEqual(['enter']);
  release();
  b.hold();
  await b.step();
  await b.step();
  expect(b.on()).toBe(true);
  expect(b.log).toEqual(['enter', 'leave', 'enter']);
  expect(b.left()).toBe(0);
});

test('carries on without fullscreen', async () => {
  const screen = {
    fullscreenElement: null,
    exitFullscreen: async () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const left = vi.fn();
  holdFullscreen({}, left, screen)();
  const ask = vi.fn(() => Promise.reject(new Error('no')));
  const release = holdFullscreen({ requestFullscreen: ask }, left, screen);
  await new Promise((r) => setTimeout(r));
  release();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(left).not.toHaveBeenCalled();
});

test('autofocus yields to the person', () => {
  vi.useFakeTimers();
  const focus = vi.fn();
  const root = new EventTarget();
  focusSoon(root, () => false, focus);
  vi.runAllTimers();
  expect(focus).toHaveBeenCalledTimes(1);

  focusSoon(root, () => false, focus);
  root.dispatchEvent(new Event('pointerdown'));
  vi.runAllTimers();
  focusSoon(root, () => true, focus);
  let taken = false;
  focusSoon(root, () => taken, focus);
  taken = true;
  focusSoon(root, () => false, focus)();
  vi.runAllTimers();
  expect(focus).toHaveBeenCalledTimes(1);
});
