import { optionOf } from './answers.js';
import {
  check,
  CONTROLS,
  defOf,
  formatOf,
  isCore,
  propsOf,
  readsVariable,
  type BlockDefs,
} from './blocks.js';
import { deckSettings, readDeck } from './deck/model.js';
import { asDoc } from './edit.js';
import { kindOf } from './files.js';
import { isProps, own, type Json, type Props } from './json.js';
import { refsOf } from './links.js';
import type { Span } from './markdown.js';
import {
  isBlock,
  type BlockNode,
  type Doc,
  type Node,
  type Problem,
  type ProblemCode,
} from './parse.js';
import { resolveRef } from './refs.js';
import { refBinding, sourceProblems, sourcesOf } from './sources.js';
import type { Tree } from './tree.js';
import {
  bindingOf,
  defaults,
  fit,
  isKnown,
  isVariableName,
  namedBy,
  placeholders,
  rootOf,
  toList,
} from './values.js';

export interface ValidateOptions {
  /** Blocks the host adds to the core ones. */
  blocks?: BlockDefs;
  /** Variables the host supplies, besides the document's `state`. */
  values?: Props;
  /** The document's path in its tree. Defaults to the root. */
  path?: string;
  /** When given, references to files that aren't in it are reported. */
  tree?: Tree;
}

const isText = (v: Json): boolean =>
  typeof v === 'string' || typeof v === 'number';

/** Everything wrong with a document, in reading order. */
export function validate(
  d: Doc | string,
  options: ValidateOptions = {},
): Problem[] {
  const doc = asDoc(d);
  const out: Problem[] = [...doc.problems];
  const add = (
    code: ProblemCode,
    message: string,
    at: Span,
    severity: Problem['severity'] = 'error',
  ): void => {
    out.push({ code, severity, message, start: at.start, end: at.end });
  };

  if (doc.head) {
    const head = doc.head;
    for (const k of ['id', 'title', 'summary']) {
      const v = own(doc.meta, k);
      if (v !== undefined && v !== null && !isText(v))
        add('frontmatter', `${k} must be text`, head);
    }
    for (const k of ['tags', 'links']) {
      const v = own(doc.meta, k);
      if (
        v !== undefined &&
        v !== null &&
        !(Array.isArray(v) ? v.every(isText) : isText(v))
      )
        add('frontmatter', `${k} must be a list of text`, head);
    }
    const imports = own(doc.meta, 'import');
    if (imports !== undefined && imports !== null) {
      if (!isProps(imports))
        add('frontmatter', 'import must map block names to sources', head);
      else
        for (const [k, v] of Object.entries(imports)) {
          if (!/^[A-Za-z][\w-]*$/u.test(k))
            add('frontmatter', `import.${k} is not a block name`, head);
          else if (isCore(k))
            add('frontmatter', `import.${k} would replace a core block`, head);
          else if (typeof v !== 'string' || !v)
            add('frontmatter', `import.${k} must name a source`, head);
        }
    }
  }

  const state = own(doc.meta, 'state');
  if (doc.head && isProps(state))
    for (const [name, v] of Object.entries(doc.state)) {
      const raw = own(state, name);
      if (!isProps(raw)) continue;
      const saved = own(raw, 'saved');
      const value = own(raw, 'value');
      if (saved !== undefined && saved !== null && typeof saved !== 'boolean')
        add(
          'frontmatter',
          `state.${name}.saved must be true or false`,
          doc.head,
        );
      else if (value === undefined || value === null) continue;
      else if (!v.saved)
        add(
          'variable',
          `state.${name}.value is ignored without saved: true`,
          doc.head,
          'warning',
        );
      else {
        const f = fit(v, value);
        if ('why' in f)
          add(
            'variable',
            `state.${name}.value ${f.why}, so it reads as unanswered`,
            doc.head,
            'warning',
          );
      }
    }

  const sources = Object.keys(sourcesOf(doc));
  if (doc.head)
    for (const m of sourceProblems(doc)) add('frontmatter', m, doc.head);

  const base: Props = { ...options.values, ...defaults(doc.state) };
  for (const name of sources) if (!Object.hasOwn(base, name)) base[name] = null;
  // A control may bind a variable the document doesn't declare.
  const controls = new Set<string>();
  const scan = (nodes: Node[]): void => {
    for (const n of nodes) {
      if (isBlock(n) && own(CONTROLS, n.name)) {
        const name = namedBy(own(n.props, 'bind'));
        if (name && isVariableName(name)) controls.add(name);
      }
      if (n.children) scan(n.children);
    }
  };
  scan(doc.children);
  for (const c of controls) if (!Object.hasOwn(base, c)) base[c] = null;

  const need = (path: string, values: Props, at: Span): void => {
    if (!isKnown(values, path))
      add('variable', `There is no variable ${rootOf(path)}`, at, 'warning');
  };
  const reads = (v: Json, values: Props, at: Span): void => {
    if (typeof v === 'string') {
      if (v.startsWith('$$')) return;
      const p = bindingOf(v);
      if (p) need(p, values, at);
      else for (const x of placeholders(v)) need(x.path, values, at);
    } else if (Array.isArray(v)) v.forEach((x) => reads(x, values, at));
    else if (isProps(v)) Object.values(v).forEach((x) => reads(x, values, at));
  };

  const block = (b: BlockNode, values: Props, inEach: boolean): void => {
    if (b.broken) return visit(b.children, values, inEach);
    const def = defOf(b.name, options.blocks);
    if (!def) {
      const imports = own(doc.meta, 'import');
      if (!(isProps(imports) && Object.hasOwn(imports, b.name)))
        add(
          'unknown-block',
          `There is no block called ${b.name}`,
          b,
          'warning',
        );
      return visit(b.children, values, inEach);
    }
    const forms = def.forms ?? ['leaf', 'container'];
    if (!forms.includes(b.form))
      add(
        'form',
        forms.includes('container') && b.form === 'leaf'
          ? `${b.name} must wrap content with :::${b.name}`
          : `${b.name} can't be written this way`,
        b,
      );
    else if (def.body === 'none' && b.body)
      add('form', `${b.name} ignores the content inside it`, b, 'warning');

    for (const [k, v] of Object.entries(b.props)) {
      const f = formatOf(def, k);
      if (f === 'variable' && typeof v === 'string') {
        const p = namedBy(v);
        if (!p || (own(CONTROLS, b.name) && !isVariableName(p)))
          add('prop', `${b.name}: ${k} must name a variable`, b);
        else need(p, values, b);
      } else if (!f) reads(v, values, b);
      else if (refBinding(v)) need(refBinding(v)!, values, b);
    }
    const props = propsOf(b, values, options.blocks);
    if (def.props) {
      // Values that depend on variables are checked when they are known.
      const loose = new Set(
        Object.entries(b.props)
          .filter(([k, v]) => !formatOf(def, k) && readsVariable(v))
          .map(([k]) => k),
      );
      const schema = { ...def.props, properties: { ...def.props.properties } };
      for (const k of loose) schema.properties[k] = {};
      for (const m of check(props, schema))
        add(
          'prop',
          `${b.name}: ${m}`,
          b,
          m.endsWith('is not a known prop') ? 'warning' : 'error',
        );
    }

    const accepts = own(CONTROLS, b.name);
    const bound = namedBy(own(b.props, 'bind'));
    const v = bound === undefined ? undefined : own(doc.state, bound);
    if (accepts && v && !accepts.includes(v.type))
      add('variable', `${b.name} can't change ${bound}, which is ${v.type}`, b);
    if (
      b.name === 'Choice' &&
      bound &&
      !v?.values?.length &&
      !toList(own(props, 'options')).length &&
      !readsVariable(own(b.props, 'options') ?? null)
    )
      add('prop', 'Choice needs options or an enum variable', b);
    if (
      b.name === 'Option' &&
      v &&
      Object.hasOwn(b.props, 'value') &&
      !readsVariable(own(b.props, 'value')!)
    ) {
      const o = optionOf(b);
      const f = fit(v, v.type === 'list' ? [o] : o);
      if ('why' in f) add('prop', `Option: value ${f.why}`, b);
    }
    if (
      b.name === 'When' &&
      !Object.hasOwn(b.props, 'value') &&
      !Object.hasOwn(b.props, 'bind')
    )
      add('prop', 'When: value is required', b);
    if (
      b.name === 'Table' &&
      !Object.hasOwn(b.props, 'data') &&
      !Object.hasOwn(b.props, 'rows')
    )
      add('prop', 'Table: data or rows is required', b);
    if (b.name === 'Each') {
      if (inEach) add('form', "Each can't hold another Each", b);
      return visit(b.children, { ...values, item: null }, true);
    }
    visit(b.children, values, inEach);
  };

  const visit = (nodes: Node[], values: Props, inEach: boolean): void => {
    for (const n of nodes) {
      if (isBlock(n)) block(n, values, inEach);
      else if (n.children) visit(n.children, values, inEach);
    }
  };
  visit(doc.children, base, false);

  const from = options.path ?? '';
  if (options.path !== undefined && kindOf(from) === 'deck' && own(doc.meta, 'deck') !== undefined) {
    const deck = readDeck(doc);
    if (deck) out.push(...deck.problems);
    else deckSettings(doc, out);
  }
  for (const r of refsOf(doc, options)) {
    const t = resolveRef(from, r.ref);
    const hit = options.tree?.locate(from, r.ref);
    if (hit) continue;
    if (
      t.type === 'invalid' &&
      t.reason === 'outside' &&
      options.path === undefined
    )
      continue;
    if (t.type === 'invalid')
      add(
        'ref',
        t.reason === 'outside'
          ? `${r.ref} leads outside the tree`
          : `${r.ref} is not a usable reference`,
        r,
        r.kind === 'link' ? 'warning' : 'error',
      );
    else if (t.type === 'external') {
      if (
        r.kind === 'embed' ||
        r.kind === 'prop' ||
        r.kind === 'import' ||
        r.kind === 'data'
      )
        add('ref', `${r.ref} must be a file in the tree`, r);
    } else if (options.tree && !(r.kind === 'data' && r.ref.endsWith('/')))
      add('missing', `There is no file ${t.path || '/'}`, r, 'warning');
  }
  return out.sort((a, b) => a.start - b.start);
}
