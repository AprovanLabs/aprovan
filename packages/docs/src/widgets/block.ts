// The host side of `block.update`: a widget saving its declared inputs in
// the file that embeds it.
import { isProps } from '../json.js';
import type { Editable } from '../editable.js';
import type { Update } from '../view/context.js';


const WINDOW = 10_000;
const MOST = 40;

/**
 * Answers `block` calls from one frame. Only a person using that frame
 * can cause a save, and never from a frame that reads connections.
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
  return async (operation, args) => {
    if (operation !== 'update')
      throw new Error(`Widgets can't call block.${operation}`);
    if (o.connected)
      throw new Error(
        "Widgets with access to connections can't save their inputs",
      );
    if (!editable)
      throw new Error(
        'Declare the inputs to save in export const editable = {...}',
      );
    const update = o.update();
    if (!update)
      throw new Error(
        'Inputs can be saved only where this widget is embedded in a file you can edit',
      );
    const frame = o.frame();
    const now = Date.now();
    if (
      !frame ||
      document.activeElement !== frame ||
      navigator.userActivation?.isActive === false
    )
      throw new Error('Save inputs after the person uses the widget');
    recent = recent.filter((t) => now - t < WINDOW);
    if (recent.length >= MOST)
      throw new Error('Too many updates. Save less often.');
    recent.push(now);
    const props = args.props;
    if (!isProps(props))
      throw new Error('block.update takes { props }');
    await update(props, editable);
    return { saved: true };
  };
}
