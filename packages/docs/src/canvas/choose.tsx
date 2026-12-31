// Choose controls on a whiteboard's cards and shapes.
import { showValue } from '../answer.js';
import { boxOf, embedIn } from '../board/model.js';
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { Mark, Recommended } from '../view/answers.js';
import { FileLink } from '../view/parts.js';
import { answersOn, usePick, type Choices, type Pick } from './edits.js';
import { parse } from './scene.js';

function Choose({
  pick,
  choices,
  name = pick.label,
}: {
  pick: Pick;
  choices: Choices;
  name?: string;
}): ReactNode {
  const open = choices.writable;
  return (
    <span className={`answer-option board-choose${open ? '' : ' fixed'}`}>
      <button
        type="button"
        aria-pressed={pick.on}
        aria-label={`Choose ${name}`}
        title={
          pick.on && open
            ? 'Clear this answer'
            : pick.titled
              ? pick.title
              : undefined
        }
        disabled={!open}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
        onClick={() => choices.choose(pick.id)}
      >
        <Mark many={pick.many} />
        {pick.on ? 'Chosen' : 'Choose'}
      </button>
      {pick.recommended && <Recommended />}
    </span>
  );
}

/** The control on one card, if the card is an option. */
export function CardChoice({
  id,
  choices,
  name,
}: {
  id: string;
  choices?: Choices;
  name: string;
}): ReactNode {
  const pick = usePick(choices, id);
  if (!pick || !choices) return null;
  const own = pick.element.customData?.choice?.label;
  return (
    <Choose
      pick={pick}
      choices={choices}
      name={own ? pick.label : name}
    />
  );
}

/** Controls under shapes, and each question above its options. */
export function BoardChoices({ choices }: { choices: Choices }): ReactNode {
  const s = useSyncExternalStore(choices.subscribe, choices.get);
  if (!s.picks.length) return null;
  const scale = Math.max(0.6, Math.min(1.1, s.zoom));
  const at = (x: number, y: number) => ({
    left: (x + s.x) * s.zoom,
    top: (y + s.y) * s.zoom,
  });
  const near = (l: number, t: number): boolean =>
    l > -400 && t > -100 && l < s.width + 100 && t < s.height + 100;

  const heads = new Map<string, { pick: Pick; x: number; y: number }>();
  for (const p of s.picks) {
    if (!p.titled) continue;
    const b = boxOf(p.element);
    const h = heads.get(p.group);
    heads.set(p.group, {
      pick: h?.pick ?? p,
      x: Math.min(h?.x ?? b.x, b.x),
      y: Math.min(
        h?.y ?? Infinity,
        b.y - (p.element.type === 'frame' ? 28 : 0),
      ),
    });
  }
  return (
    <div className={`board-choices${s.usable ? '' : ' idle'}`}>
      {[...heads.values()].map(({ pick, x, y }) => {
        const { left, top } = at(x, y);
        const any = s.picks.some((p) => p.group === pick.group && p.on);
        return (
          near(left, top) && (
            <div
              key={`q:${pick.group}`}
              className="board-question"
              style={{
                left,
                top,
                transform: `scale(${scale}) translateY(-100%)`,
              }}
            >
              {pick.title}
              {!any && <span className="answer-state">Unanswered</span>}
            </div>
          )
        );
      })}
      {s.picks.map((p) => {
        if (embedIn(p.element)) return null;
        const b = boxOf(p.element);
        const { left, top } = at(b.x, b.y + b.height);
        return (
          near(left, top) && (
            <div
              key={p.id}
              className="board-spot"
              style={{ left, top, scale: String(scale) }}
            >
              <Choose
                pick={p}
                choices={choices}
              />
            </div>
          )
        );
      })}
    </div>
  );
}

/** A whiteboard's answers under its still preview. */
export function BoardAnswers({
  path,
  text,
}: {
  path: string;
  text: string;
}): ReactNode {
  const list = useMemo(() => {
    if (!text.includes('"choice"')) return [];
    try {
      return answersOn(parse(text).elements);
    } catch {
      return [];
    }
  }, [text]);
  if (!list.length) return null;
  return (
    <ul
      className="board-answers"
      aria-label="Answers on this whiteboard"
    >
      {list.map((a) => (
        <li key={a.name}>
          <FileLink
            path={path}
            hash={a.at}
          >
            <span>{a.label}</span>
            <b className={a.value === null ? 'docs-mut' : ''}>{showValue(a)}</b>
          </FileLink>
        </li>
      ))}
    </ul>
  );
}
