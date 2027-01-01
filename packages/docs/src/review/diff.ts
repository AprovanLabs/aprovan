// Describes what changed between two versions of a file.
import { kindFor } from '../answers.js';
import {
  isMarkdown,
  isMedia,
  nameOf,
  type FileKind,
} from '../files.js';
import { DocError } from '../json.js';
import { describe } from '../outline.js';
import { parse } from '../parse.js';
import { revOf } from '../rev.js';
import { handled, typedData, adapterFor } from '../typed/index.js';
import { encodingOf } from '../typed/names.js';
import { boardPlan } from './board.js';
import { dataPlan, type Lang } from './data.js';
import { docPlan } from './doc.js';
import { MAX_HUNKS } from './sequence.js';
import { draft, textPlan } from './text.js';
import type { Diff, Draft, Hunk, Plan, ReviewOptions } from './types.js';
import { clip, summaryOf } from './words.js';

/** Past these sizes a file is compared more coarsely. */
const MAX_DOC = 400_000;
const MAX_TEXT = 2_000_000;
const MAX_BOARD = 20_000_000;

export { kindFor };

export const langOf = (path: string): Lang =>
  encodingOf(path) === 'json' ? 'json' : 'yaml';

const FILE_NOUNS: Partial<Record<FileKind, string>> = {
  document: 'document',
  deck: 'deck',
  whiteboard: 'whiteboard',
  widget: 'widget',
  html: 'page',
  image: 'image',
  video: 'video',
};

function fileName(text: string, o: ReviewOptions): string {
  const kind = kindFor(o);
  if (isMarkdown(kind) && text.length <= MAX_DOC) {
    const title = describe(parse(text)).title;
    if (title) return clip(title, 60);
  }
  const typed = text.length <= MAX_TEXT ? typedData(o.path, text) : undefined;
  const named = typed && adapterFor(typed).describe(typed).title;
  if (named) return clip(named, 60);
  if (o.path && nameOf(o.path)) return nameOf(o.path);
  return `the ${FILE_NOUNS[kind ?? 'data'] ?? 'file'}`;
}

function wholePlan(before: string, after: string, o: ReviewOptions): Plan {
  const media = isMedia(kindFor(o));
  const d = draft(
    { verb: media ? 'Replaced' : 'Edited', name: fileName(after, o) },
    {
      kind: 'edit',
      scope: 'file',
      before,
      after,
      ...(media
        ? {}
        : {
            span: { start: 0, end: after.length },
            was: { start: 0, end: before.length },
          }),
    },
  );
  return { drafts: [d], undo: () => before };
}

function planFor(before: string, after: string, o: ReviewOptions): Plan {
  if (before === after) return { drafts: [], undo: () => after };
  const kind = kindFor(o);
  const size = Math.max(before.length, after.length);
  if (isMedia(kind)) return wholePlan(before, after, o);
  let plan: Plan | undefined;
  const a = size <= MAX_TEXT ? handled(o.path, before) : undefined;
  const b = a && handled(o.path, after);
  if (a && b && ![a, b].some((x) => x.f.problems.some((p) => p.code === 'syntax')))
    plan = b.a.diff(a.f, b.f);
  else if (isMarkdown(kind) && size <= MAX_DOC) plan = docPlan(before, after);
  else if (kind === 'whiteboard')
    plan =
      (size <= MAX_BOARD ? boardPlan(before, after) : undefined) ??
      wholePlan(before, after, o);
  else if (kind === 'data') plan = dataPlan(before, after, langOf(o.path!));
  if (plan && plan.drafts.length <= MAX_HUNKS * 2) return plan;
  return size <= MAX_TEXT
    ? textPlan(before, after)
    : wholePlan(before, after, o);
}

function identify(drafts: Draft[]): Map<string, Draft> {
  return new Map(
    drafts.map((d, i) => [
      revOf(
        JSON.stringify([
          i,
          d.kind,
          d.scope,
          d.at ?? '',
          d.before.slice(0, 2000),
          d.after.slice(0, 2000),
        ]),
      ),
      d,
    ]),
  );
}

const strip = (id: string, { say: _, ...h }: Draft): Hunk => ({ id, ...h });

/** The changes from `before` to `after`. `null` is a file that doesn't exist. */
export function diff(
  before: string | null,
  after: string | null,
  o: ReviewOptions = {},
): Diff {
  let drafts: Draft[];
  if (before === null || after === null) {
    if (before === after) return { hunks: [], summary: summaryOf([]) };
    const made = before === null;
    drafts = [
      draft(
        {
          verb: made ? 'Created' : 'Deleted',
          name: fileName((after ?? before)!, o),
        },
        {
          kind: made ? 'add' : 'del',
          scope: 'file',
          before: before ?? '',
          after: after ?? '',
          ...(made
            ? { span: { start: 0, end: after!.length } }
            : { was: { start: 0, end: before.length } }),
        },
      ),
    ];
  } else drafts = planFor(before, after, o).drafts;
  return {
    hunks: [...identify(drafts)].map(([id, d]) => strip(id, d)),
    summary: summaryOf(drafts),
  };
}

/**
 * `after` with the chosen changes of `diff(before, after)` taken back.
 * Taking all of them back gives exactly `before`.
 */
export function undoHunks(
  before: string,
  after: string,
  ids: string[],
  o: ReviewOptions = {},
): string {
  if (!ids.length) return after;
  const plan = planFor(before, after, o);
  const known = identify(plan.drafts);
  const chosen = new Set<Draft>();
  for (const id of ids) {
    const d = known.get(id);
    if (!d)
      throw new DocError(
        'not-found',
        `There is no change ${id} between these versions`,
      );
    chosen.add(d);
  }
  return chosen.size === known.size ? before : plan.undo(chosen);
}
