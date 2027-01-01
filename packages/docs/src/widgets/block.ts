// The host side of `block.update`: a widget saving its declared inputs in
// the file that embeds it.
import { isProps } from '../json.js';
import type { Editable } from '../editable.js';
import type { Update } from '../view/context.js';

const WINDOW = 10_000;
const MOST = 40;

export type BlockErrorCode = 'unavailable' | 'denied' | 'invalid' | 'conflict' | 'too-large' | 'read-only';
const CODES: string[] = ['unavailable', 'denied', 'invalid', 'conflict', 'too-large', 'read-only'];

export class BlockError extends Error {
  constructor(
    readonly code: BlockErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BlockError';
  }
}

/** The code a widget sees for a failed update. */
export function codeOf(e: unknown): BlockErrorCode {
  const { code, message = '' } = (e ?? {}) as { code?: string; message?: string };
  if (code && CODES.includes(code)) return code as BlockErrorCode;
  if (code === 'not-found') return 'conflict';
  if (/too large/u.test(message)) return 'too-large';
  return 'invalid';
}

/**
 * Answers `block` calls from one frame. Only a person using that frame
 * can cause a save, and never from a frame that reads connections.
 * With `coded`, failures resolve to `{ error: { code, message } }`, since
 * frames carry only the message of a thrown error.
 */
export function blockCalls(o: {
  editable: unknown;
  connected: boolean;
  frame: () => HTMLIFrameElement | undefined;
  update: () => Update | undefined;
}): (operation: string, args: Record<string, unknown>) => Promise<unknown> {
  // The host read this from the source. Whoever saves checks it again.
  const editable = o.editable as Editable | undefined;
  let recent: number[] = [];
  const run = async (operation: string, args: Record<string, unknown>): Promise<unknown> => {
    if (operation !== 'update')
      throw new BlockError('unavailable', `Widgets can't call block.${operation}`);
    if (o.connected)
      throw new BlockError('denied', "Widgets with access to connections can't save their inputs");
    if (!editable)
      throw new BlockError('unavailable', 'Declare the inputs to save in export const editable = {...}');
    const update = o.update();
    if (!update)
      throw new BlockError('read-only', 'Inputs can be saved only where this widget is embedded in a file you can edit');
    const frame = o.frame();
    const now = Date.now();
    if (
      !frame ||
      document.activeElement !== frame ||
      navigator.userActivation?.isActive === false
    )
      throw new BlockError('denied', 'Save inputs after the person uses the widget');
    recent = recent.filter((t) => now - t < WINDOW);
    if (recent.length >= MOST)
      throw new BlockError('denied', 'Too many updates. Save less often.');
    recent.push(now);
    const props = args.props;
    if (!isProps(props))
      throw new BlockError('invalid', 'block.update takes { props }');
    try {
      await update(props, editable);
    } catch (e) {
      throw new BlockError(codeOf(e), e instanceof Error ? e.message : String(e));
    }
    return { saved: true };
  };
  return async (operation, args) => {
    if (args?.['coded'] !== true) return run(operation, args);
    try {
      return await run(operation, args);
    } catch (e) {
      return { error: { code: codeOf(e), message: (e as Error).message } };
    }
  };
}
