import type { Props } from '@aprovan/docs';
import type { ViewInput } from '@aprovan/docs/extensions';
import * as docs from 'docs';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  chapterAt,
  checkBook,
  imagePath,
  picturesOf,
  toEpub,
  toMarkdown,
  type Picture,
} from './epub.js';
import {
  bodyOf,
  change,
  including,
  isBook,
  isMap,
  locate,
  moved,
  newChapter,
  readBook,
  records,
  refTo,
  settingsOf,
  str,
  titleOf,
  without,
  type Book,
  type Chapter,
  type Settings,
} from './model.js';
import { render } from './render.js';

const num = (n: number): string => n.toLocaleString('en-US');
const words = (n: number): string => `${num(n)} ${n === 1 ? 'word' : 'words'}`;
const why = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

const images = new Map<string, Promise<string>>();
function useImage(ref: string | undefined): string {
  const [url, setUrl] = useState('');
  useEffect(() => {
    setUrl('');
    if (!ref) return;
    let live = true;
    let p = images.get(ref);
    if (!p) images.set(ref, (p = docs.image(ref).catch(() => '')));
    void p.then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [ref]);
  return url;
}

const HUES = [18, 152, 212, 268, 38, 340];
function Cover({
  src,
  title,
  author,
}: {
  src?: string;
  title: string;
  author?: string;
}): ReactNode {
  const url = useImage(src);
  const hue =
    HUES[[...title].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length];
  return (
    <span
      className="cover"
      style={{ background: `hsl(${hue} 28% 32%)` }}
    >
      {url ? (
        <img
          src={url}
          alt=""
        />
      ) : (
        <span className="cover-text">
          <b>{title}</b>
          {author && <i>{author}</i>}
        </span>
      )}
    </span>
  );
}

// ---- Shelf ----

function Shelf({ path, meta, values }: ViewInput): ReactNode {
  const books = records(values['books']).filter((r) => isBook(r.meta));
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [open, setOpen] = useState('');
  const bare = books
    .filter((b) => !settingsOf(b.meta).cover)
    .map((b) => b.ref)
    .join('\n');
  useEffect(() => {
    if (!bare) return;
    let live = true;
    void (async () => {
      // Books without a named cover may keep one on a title page.
      const found: Record<string, string> = {};
      const all = records(values['books']);
      const leads = books
        .filter((b) => !settingsOf(b.meta).cover)
        .flatMap((b) => {
          const dir = b.path.slice(0, b.path.lastIndexOf('/') + 1);
          const t = all.find(
            (r) => r.path.startsWith(dir) && /title\s*page$/iu.test(r.name),
          );
          return t ? [{ b, t }] : [];
        });
      if (!leads.length) return;
      const texts = await docs.read(leads.map((l) => l.t.ref));
      for (const { b, t } of leads) {
        const u = /!\[[^\]]*\]\(<?([^)>\s]+)/u.exec(texts[t.ref] ?? '')?.[1];
        const p = u && imagePath(t.path, u);
        if (p) found[b.ref] = refTo(path, p);
      }
      if (live) setCovers(found);
    })().catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bare, path]);
  const intro = isMap(meta['shelf']) ? str(meta['shelf']['intro']) : '';
  if (!books.length)
    return <p className="muted">No books in this folder yet.</p>;
  return (
    <div className="books">
      {intro && <p className="intro">{intro}</p>}
      {open && (
        <p
          className="problem"
          role="alert"
        >
          {open}
        </p>
      )}
      <ul className="shelf">
        {books.map((b) => {
          const s = settingsOf(b.meta);
          const title = titleOf(b.path, b.meta);
          const at = s.cover ? locate(b.path, s.cover) : undefined;
          return (
            <li key={b.ref}>
              <button
                onClick={() => docs.open(b.ref).catch((e) => setOpen(why(e)))}
              >
                <Cover
                  src={at ? refTo(path, at) : covers[b.ref]}
                  title={title}
                  author={s.author}
                />
                <b>{title}</b>
                {s.author && <span className="muted">{s.author}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---- Reader ----

function Reader({
  book,
  at,
  go,
  size,
  resize,
}: {
  book: Book;
  at: number;
  go: (i: number | null) => void;
  size: number;
  resize: (n: number) => void;
}): ReactNode {
  const c = book.chapters[at]!;
  const [pics, setPics] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    for (const ref of picturesOf({
      ...book,
      cover: undefined,
      chapters: [c],
    })) {
      let p = images.get(ref);
      if (!p) images.set(ref, (p = docs.image(ref).catch(() => '')));
      void p.then(
        (u) =>
          live && u && setPics((x) => (x[ref] === u ? x : { ...x, [ref]: u })),
      );
    }
    return () => {
      live = false;
    };
  }, [c.body]);
  const html = useMemo(
    () =>
      render(c.body ?? '', {
        verse: book.settings.style === 'verse',
        title: c.title,
        image: (u) => {
          const p = imagePath(c.rec.path, u);
          return p ? pics[refTo(book.path, p)] : undefined;
        },
        link: (u) => {
          if (u.startsWith('#')) return u;
          const to = chapterAt(book, c, u);
          return to ? `#go-${book.chapters.indexOf(to)}` : undefined;
        },
      }),
    [book, c, pics],
  );
  const turn = (i: number | null): void => {
    setMenu(false);
    go(i);
    docs.scroll(0);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowRight' && at < book.chapters.length - 1) turn(at + 1);
      if (e.key === 'ArrowLeft' && at > 0) turn(at - 1);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });
  const prev = book.chapters[at - 1];
  const next = book.chapters[at + 1];
  return (
    <div
      className="reader"
      ref={top}
    >
      <div className="bar">
        <button
          className="quiet"
          onClick={() => turn(null)}
        >
          ← Overview
        </button>
        <button
          className="quiet grow"
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
        >
          {at + 1} of {book.chapters.length} ▾
        </button>
        <button
          className="quiet"
          aria-label="Smaller text"
          onClick={() => resize(Math.max(14, size - 1))}
        >
          A−
        </button>
        <button
          className="quiet"
          aria-label="Larger text"
          onClick={() => resize(Math.min(28, size + 1))}
        >
          A+
        </button>
        <button
          className="quiet"
          onClick={() => void docs.open(c.rec.ref, { edit: true })}
        >
          Edit
        </button>
      </div>
      {menu && (
        <ol className="toc">
          {book.chapters.map((x, i) => (
            <li key={x.rec.ref}>
              <button
                aria-current={i === at}
                onClick={() => turn(i)}
              >
                {x.title}
              </button>
            </li>
          ))}
        </ol>
      )}
      <article
        className={`prose${book.settings.style === 'verse' ? ' verse' : ''}`}
        style={{ fontSize: size }}
        onClick={(e) => {
          const a = (e.target as Element).closest('a');
          const h = a?.getAttribute('href') ?? '';
          if (!h.startsWith('#')) return;
          e.preventDefault();
          if (h.startsWith('#go-')) turn(Number(h.slice(4)));
          else {
            const el = document.getElementById(h.slice(1));
            if (el) docs.scroll(el.getBoundingClientRect().top);
          }
        }}
      >
        {c.part && <p className="kicker">{c.part}</p>}
        <h1>{c.title}</h1>
        {c.body === undefined ? (
          <p className="muted">Loading…</p>
        ) : (
          <div dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </article>
      <nav className="turn">
        {prev ? (
          <button
            className="btn"
            onClick={() => turn(at - 1)}
          >
            ← {prev.title}
          </button>
        ) : (
          <span />
        )}
        {next ? (
          <button
            className="btn"
            onClick={() => turn(at + 1)}
          >
            {next.title} →
          </button>
        ) : (
          <button
            className="btn"
            onClick={() => turn(null)}
          >
            Back to overview
          </button>
        )}
      </nav>
    </div>
  );
}

// ---- Settings ----

function Details({
  book,
  covers,
  save,
  close,
}: {
  book: Book;
  covers: string[];
  save: (s: Settings, summary: string) => void;
  close: () => void;
}): ReactNode {
  const [s, set] = useState<Settings>({
    ...book.settings,
    cover: book.cover ?? '',
  });
  const [summary, setSummary] = useState(book.summary);
  const field = (k: keyof Settings, label: string, hint = ''): ReactNode => (
    <label>
      {label}
      <input
        value={s[k] ?? ''}
        placeholder={hint}
        onChange={(e) => set({ ...s, [k]: e.target.value })}
      />
    </label>
  );
  return (
    <form
      className="panel form"
      onSubmit={(e) => {
        e.preventDefault();
        save(s, summary);
      }}
    >
      {field('author', 'Author')}
      {field('subtitle', 'Subtitle')}
      <label className="wide">
        Description
        <textarea
          rows={3}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>
      <label>
        Cover
        <select
          value={s.cover ?? ''}
          onChange={(e) => set({ ...s, cover: e.target.value })}
        >
          <option value="">None</option>
          {[...new Set([...(s.cover ? [s.cover] : []), ...covers])].map((c) => (
            <option
              key={c}
              value={c}
            >
              {c}
            </option>
          ))}
        </select>
      </label>
      <label>
        Layout
        <select
          value={s.style ?? 'prose'}
          onChange={(e) =>
            set({
              ...s,
              style: e.target.value === 'verse' ? 'verse' : undefined,
            })
          }
        >
          <option value="prose">Prose</option>
          <option value="verse">Verse, keeping line breaks</option>
        </select>
      </label>
      {field('language', 'Language', 'en')}
      {field('series', 'Series')}
      {field('publisher', 'Publisher')}
      {field('date', 'Published', '2026-01-31')}
      {field('identifier', 'ISBN or identifier')}
      {field('rights', 'Rights')}
      <div className="row wide">
        <button
          className="btn dark"
          type="submit"
        >
          Save
        </button>
        <button
          className="btn"
          type="button"
          onClick={close}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---- Book ----

function BookView(input: ViewInput): ReactNode {
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const [last, setLast] = useState('');
  const [size, setSize] = useState(18);
  const [panel, setPanel] = useState<'' | 'details' | 'export' | 'add'>('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [pending, setPending] = useState<Props | null>(null);
  const [name, setName] = useState('');
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);

  const book = useMemo(() => readBook(input, bodies), [input, bodies]);
  const key = `place:${str(input.meta['id']) || input.path}`.slice(0, 100);
  const wanted = useMemo(() => {
    const b = readBook(input);
    const lead = records(input.values['folder']).filter((r) =>
      /title\s*page$/iu.test(r.name),
    );
    return [
      ...new Set([
        ...b.chapters.map((c) => c.rec.ref),
        ...lead.map((r) => r.ref),
      ]),
    ];
  }, [input]);
  const stamp = JSON.stringify([wanted, input.values]);

  useEffect(() => {
    let live = true;
    docs.read(wanted).then(
      (t) => {
        if (!live) return;
        setBodies(
          Object.fromEntries(Object.entries(t).map(([k, v]) => [k, bodyOf(v)])),
        );
        setLoaded(true);
      },
      (e) => live && setError(why(e)),
    );
    return () => {
      live = false;
    };
  }, [stamp]);
  useEffect(() => {
    docs.get<string>(key).then(
      (v) => v && setLast(v),
      () => undefined,
    );
    docs.get<number>('size').then(
      (v) => typeof v === 'number' && setSize(v),
      () => undefined,
    );
  }, [key]);

  const run = (what: string, f: () => Promise<unknown>): void => {
    setError('');
    setBusy(what);
    f()
      .catch((e) => setError(why(e)))
      .finally(() => setBusy(''));
  };
  const commit = (meta: Props): void =>
    run('save', async () => {
      await docs.write(meta);
      setPending(null);
      setPanel('');
    });
  const apply = (o: Parameters<typeof change>[2]): void => {
    const meta = change(book, input.meta, o);
    if (book.longform) setPending(meta);
    else commit(meta);
  };
  const go = (i: number | null): void => {
    setAt(i);
    const c = i === null ? undefined : book.chapters[i];
    if (c) {
      setLast(c.rec.ref);
      docs.set(key, c.rec.ref).catch(() => undefined);
    }
  };
  const resize = (n: number): void => {
    setSize(n);
    docs.set('size', n).catch(() => undefined);
  };
  const download = (id: 'epub' | 'markdown'): void =>
    run(id, () =>
      docs.export(id, book.title, async () => {
        if (id === 'markdown') return toMarkdown(book);
        const pictures: Record<string, Picture> = {};
        const lost: string[] = [];
        await Promise.all(
          picturesOf(book).map(async (r) => {
            try {
              pictures[r] = await docs.media(r);
            } catch {
              lost.push(r);
            }
          }),
        );
        if (lost.length)
          setError(`Left out images that couldn't be read: ${lost.join(', ')}`);
        return toEpub(book, {
          pictures,
          seed: str(input.meta['id']) || undefined,
        });
      }),
    );
  const add = (): void => {
    const ref = newChapter(book, name);
    run('add', async () => {
      await docs.create(ref, '');
      setName('');
      setPanel('');
      const order = [...book.chapters.map((c) => c.rec.ref), ref];
      const fixedList =
        Array.isArray(book.query.files) &&
        !book.query.files.some((f) => /[*{]|\/$/u.test(f));
      if (!book.longform && (fixedList || book.query.order))
        await docs.write(
          change(book, input.meta, {
            order,
            ...(fixedList ? { query: { ...book.query, files: order } } : {}),
          }),
        );
    });
  };

  if (at !== null && book.chapters[at])
    return (
      <div className="books">
        <Reader
          book={book}
          at={at}
          go={go}
          size={size}
          resize={resize}
        />
      </div>
    );

  const resume = book.chapters.findIndex((c) => c.rec.ref === last);
  const can = input.writable;
  const toggle = (p: typeof panel): void => setPanel(panel === p ? '' : p);
  const checks = panel === 'export' && loaded ? checkBook(book) : [];
  const minutes = Math.round(book.words / 250);
  const row = (c: Chapter, i: number): ReactNode => (
    <li key={c.rec.ref}>
      {c.part && c.part !== book.chapters[i - 1]?.part && (
        <h3 className="part">{c.part}</h3>
      )}
      <div
        className={`chapter${over === i && drag !== i ? ' over' : ''}${drag === i ? ' held' : ''}`}
        draggable={can}
        onDragStart={(e) => {
          setDrag(i);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', c.title);
        }}
        onDragOver={(e) => {
          if (drag !== null) {
            e.preventDefault();
            setOver(i);
          }
        }}
        onDragEnd={() => {
          setDrag(null);
          setOver(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (drag !== null && drag !== i)
            apply({ order: moved(book, drag, i) });
          setDrag(null);
          setOver(null);
        }}
      >
        <span className="n">{i + 1}</span>
        <button
          className="title"
          onClick={() => go(i)}
        >
          {c.title}
        </button>
        <span className="count">{num(c.words)}</span>
        {can && (
          <span className="tools">
            <button
              aria-label={`Move ${c.title} up`}
              title="Move up"
              disabled={i === 0}
              onClick={() => apply({ order: moved(book, i, i - 1) })}
            >
              ↑
            </button>
            <button
              aria-label={`Move ${c.title} down`}
              title="Move down"
              disabled={i === book.chapters.length - 1}
              onClick={() => apply({ order: moved(book, i, i + 1) })}
            >
              ↓
            </button>
            <button
              aria-label={`Edit ${c.title}`}
              title="Edit"
              onClick={() =>
                run('', () => docs.open(c.rec.ref, { edit: true }))
              }
            >
              Edit
            </button>
            <button
              aria-label={`Leave out ${c.title}`}
              title="Leave out of the book"
              onClick={() => apply(without(book, c.rec.ref))}
            >
              ×
            </button>
          </span>
        )}
      </div>
    </li>
  );

  return (
    <div className="books">
      <header className="hero">
        <Cover
          src={book.cover}
          title={book.title}
          author={book.settings.author}
        />
        <div className="about">
          {book.settings.series && (
            <p className="kicker">{book.settings.series}</p>
          )}
          <h2>{book.title}</h2>
          {book.settings.subtitle && (
            <p className="sub">{book.settings.subtitle}</p>
          )}
          {book.settings.author && <p className="by">{book.settings.author}</p>}
          {book.summary && <p className="summary">{book.summary}</p>}
          <p className="muted">
            {book.chapters.length}{' '}
            {book.chapters.length === 1 ? 'chapter' : 'chapters'} ·{' '}
            {words(book.words)}
            {minutes > 0 &&
              ` · ${minutes < 90 ? `${minutes} min` : `${(minutes / 60).toFixed(1)} h`} read`}
          </p>
          <div className="row">
            <button
              className="btn dark"
              disabled={!book.chapters.length}
              onClick={() => go(Math.max(0, resume))}
            >
              {resume > 0 ? 'Continue reading' : 'Read'}
            </button>
            <button
              className="btn"
              aria-expanded={panel === 'export'}
              onClick={() => toggle('export')}
            >
              Export
            </button>
            {can && (
              <button
                className="btn"
                aria-expanded={panel === 'details'}
                onClick={() => toggle('details')}
              >
                Details
              </button>
            )}
          </div>
        </div>
      </header>
      {error && (
        <p
          className="problem"
          role="alert"
        >
          {error}
        </p>
      )}
      {book.problems.map((p) => (
        <p
          key={p}
          className="problem"
        >
          {p}
        </p>
      ))}
      {pending && (
        <div
          className="panel"
          role="alertdialog"
          aria-label="Convert this book"
        >
          <p>
            This book uses Longform's format. To save changes here, its order
            and details are copied into this extension's format. The Longform
            settings and your chapters stay untouched.
          </p>
          <div className="row">
            <button
              className="btn dark"
              disabled={Boolean(busy)}
              onClick={() => commit(pending)}
            >
              Convert and save
            </button>
            <button
              className="btn"
              onClick={() => setPending(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {panel === 'export' && (
        <div className="panel">
          {checks.length > 0 && (
            <ul className="checks">
              {checks.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          )}
          <div className="row">
            <button
              className="btn dark"
              disabled={!loaded || Boolean(busy) || !book.chapters.length}
              onClick={() => download('epub')}
            >
              {busy === 'epub' ? 'Building…' : 'EPUB'}
            </button>
            <button
              className="btn"
              disabled={!loaded || Boolean(busy) || !book.chapters.length}
              onClick={() => download('markdown')}
            >
              Markdown
            </button>
          </div>
        </div>
      )}
      {panel === 'details' && (
        <Details
          book={book}
          covers={records(input.values['images']).map((r) => r.ref)}
          close={() => setPanel('')}
          save={(settings, summary) => apply({ settings, summary })}
        />
      )}
      <section>
        <div className="head">
          <h3>Chapters</h3>
          {can && (
            <button
              className="quiet"
              onClick={() => toggle('add')}
            >
              + Add chapter
            </button>
          )}
        </div>
        {panel === 'add' && (
          <form
            className="row adding"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <input
              autoFocus
              aria-label="Chapter title"
              placeholder="Chapter title"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              className="btn dark"
              disabled={!name.trim() || Boolean(busy)}
            >
              Add
            </button>
          </form>
        )}
        {book.chapters.length ? (
          <ol className="chapters">{book.chapters.map(row)}</ol>
        ) : (
          <p className="muted">No chapters yet.</p>
        )}
      </section>
      {book.notes.length > 0 && (
        <details className="others">
          <summary>Other files in this folder ({book.notes.length})</summary>
          <ul>
            {book.notes.map((n) => (
              <li
                key={n.ref}
                className="chapter"
              >
                <button
                  className="title"
                  onClick={() => run('', () => docs.open(n.ref))}
                >
                  {n.ref}
                </button>
                {can && (
                  <span className="tools shown">
                    <button onClick={() => apply(including(book, n))}>
                      Add to book
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export default function Books(input: ViewInput): ReactNode {
  return input.view === 'shelf' ? (
    <Shelf {...input} />
  ) : (
    <BookView {...input} />
  );
}
