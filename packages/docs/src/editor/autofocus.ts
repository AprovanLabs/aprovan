/** What a person does that claims the caret for themselves. */
const CLAIMS = ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'focusin'];

/**
 * Focuses `root` after a moment, unless the person got there first.
 * Returns a function that calls it off.
 */
export function focusSoon(
  root: EventTarget,
  taken: () => boolean,
  focus: () => void,
  wait = 30,
): () => void {
  if (taken()) return () => undefined;
  const opts = { capture: true, passive: true };
  const off = (): void => {
    clearTimeout(timer);
    for (const t of CLAIMS) root.removeEventListener(t, off, opts);
  };
  const timer = setTimeout(() => {
    off();
    if (!taken()) focus();
  }, wait);
  for (const t of CLAIMS) root.addEventListener(t, off, opts);
  return off;
}
