import type { JSONContent } from '@tiptap/core';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { writeBlock } from '../edit.js';
import { isMedia } from '../files.js';
import type { FileEntry, Version } from '../host.js';
import { writerOf } from '../writer.js';
import { idOf, kindIn, titleOf, useDocs } from '../view/context.js';
import { goTo } from '../view/parts.js';
import { usePicker } from '../view/picker.js';
import { Opening, SaveNotice, SaveStatus, useSaver } from '../view/saving.js';
import { DataProblems } from '../view/data.js';
import { DocScope, ScopeContext } from '../view/scope.js';
import { Rich, type Embedding, type RichHandle } from './rich.js';
import { check } from './schema.js';
import { load, rehead, retitle, write, type Loaded } from './source.js';
import type { EditorProps } from './types.js';

export function Editing(props: EditorProps): ReactNode {
  return (
    <Opening
      path={props.path}
      version={props.version}
      wait={<div className="rich-wait" />}
    >
      {(id, opened, stale) => (
        <Open
          {...props}
          id={id}
          opened={opened}
          stale={stale}
        />
      )}
    </Opening>
  );
}

function Open(
  props: EditorProps & { id: string; opened: Version; stale: string },
): ReactNode {
  const { id, opened, stale, path, toolbar, titleSlot } = props;
  const docs = useDocs();
  const [how] = useState(() => ({ read: docs.read, hide: docs.views.hide }));
  const [hold] = useState(titleSlot !== undefined);
  const { saver, state } = useSaver(id, opened, stale, props);
  const [pick, picker] = usePicker();
  const [first] = useState(() => load(saver.text, check, hold, how));
  const loaded = useRef<Loaded>(first);
  const [title, setTitle] = useState(first.title);
  const doc = useRef<JSONContent>(first.doc);
  const rich = useRef<RichHandle>(null);
  const [touched, setTouched] = useState(false);
  const [source, setSource] = useState(first.original);
  const shown = useRef(first.original);

  saver.onShow = (text) => {
    const same = rehead(loaded.current, shown.current, text, how.read);
    shown.current = text;
    setSource(text);
    if (same) {
      loaded.current = same;
      return;
    }
    loaded.current = load(text, check, hold, how);
    doc.current = loaded.current.doc;
    setTitle(loaded.current.title);
    rich.current?.reset(doc.current);
  };

  const parsed = docs.read(source);
  const writable =
    !props.readOnly && !parsed.readOnly && Boolean(docs.host.files.write);

  const edit = (next: JSONContent): void => {
    doc.current = next;
    setTouched(true);
    shown.current = write(loaded.current, next).text;
    saver.edit(shown.current);
  };
  const writer = useMemo(() => {
    const w = writerOf(saver);
    return {
      ...w,
      write: (...a: Parameters<typeof w.write>) => {
        const out = w.write(...a);
        setTouched(true);
        return out;
      },
    };
  }, [saver]);
  const offsets = useCallback(() => write(loaded.current, doc.current).at, []);
  const rename = (): void => {
    const clean = title.trim();
    if (!clean) return setTitle(loaded.current.title);
    if (clean === loaded.current.title) return;
    loaded.current = retitle(loaded.current, clean);
    edit(doc.current);
    void saver.flush();
  };

  const files = useMemo(
    () =>
      docs.files
        .filter((f) => f.path !== path)
        .map((f) => ({
          id: idOf(f),
          url: docs.refTo(path, f.path, 'link'),
          name: f.path,
          title: f.title ?? '',
        })),
    [docs, path],
  );
  const sourceFor = (f: FileEntry): string =>
    props.embedSource?.(f) ??
    (isMedia(kindIn(f))
      ? `![${titleOf(f).replace(/[[\]\\]/gu, '')}](${docs.refTo(path, f.path, 'link')})`
      : writeBlock({
          name: 'Embed',
          props: { of: docs.refTo(path, f.path, 'embed') },
        }).trim());
  const via =
    (ask: (from: string, done: (f: FileEntry) => void) => void) =>
    (insert: (s: string) => void): void =>
      ask(path, (f) => insert(sourceFor(f)));
  const { create, upload } = props;
  const embed: Embedding | undefined =
    props.embeds === false
      ? undefined
      : {
          pick: via(pick),
          create: create && via(create),
          upload:
            upload &&
            ((insert, given) =>
              upload(path, (f) => insert(sourceFor(f)), given)),
        };

  const status = (
    <SaveStatus
      state={state}
      touched={touched}
    />
  );
  const foot = docs.views.footer?.(parsed, path);
  return (
    <div className="docs docs-col page-edit">
      {titleSlot &&
        loaded.current.title &&
        createPortal(
          writable ? (
            <input
              className="file-sub"
              aria-label="Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={rename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  rename();
                  rich.current?.focus();
                } else if (e.key === 'Escape') setTitle(loaded.current.title);
              }}
            />
          ) : (
            <p className="file-sub">{title}</p>
          ),
          titleSlot,
        )}
      {toolbar === undefined ? (
        <div className="docs-edit-bar">{status}</div>
      ) : (
        toolbar && createPortal(status, toolbar)
      )}
      <SaveNotice
        saver={saver}
        state={state}
        what="file"
        show
      />
      {props.before}
      <DocScope
        doc={parsed}
        path={path}
        editing
        values={props.values}
        onValue={props.onValue}
        writer={props.writer ?? (writable ? writer : false)}
      >
        <ScopeContext.Consumer>
          {(s) => <DataProblems data={s?.data} />}
        </ScopeContext.Consumer>
          <Rich
            ref={rich}
            embed={embed}
            doc={first.doc}
            editable={writable}
            autoFocus={props.autoFocus}
            onChange={edit}
            onSave={() => void saver.flush()}
            onBlur={() => void saver.flush()}
            reaches={(url) => Boolean(docs.locate(path, url, 'link'))}
            follow={(url) => {
              const to = docs.locate(path, url, 'link');
              if (to) goTo(docs, to.path, to.hash);
              return Boolean(to);
            }}
            files={files}
            views={docs.views}
            how={how}
            overlays={props.overlays}
            marks={props.marks}
            offsets={offsets}
            around={(i, j) => {
              const w = write(loaded.current, doc.current);
              const start = w.at[i] ?? -1;
              const next = w.at.slice(j + 1).find((x) => x >= 0);
              const end = w.text
                .slice(0, next ?? w.text.length)
                .trimEnd().length;
              return {
                source: w.text,
                ...(start >= 0 ? { span: { start, end } } : {}),
              };
            }}
            actions={props.actions}
            section={props.section}
          />
        {foot && <div className="doc-flow">{foot}</div>}
      </DocScope>
      {picker}
    </div>
  );
}
