const main = document.getElementById('main');
const site = new URL(document.body.dataset.site);
let state;
let catalog;

const present = (kids) =>
  kids
    .flat()
    .filter((k) => k !== null && k !== undefined && k !== false && k !== '');
const show = (...kids) => main.replaceChildren(...present(kids));

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...present(kids));
  return el;
}

async function api(path, body) {
  const res = await fetch(
    path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const out = await res.json().catch(() => null);
  if (res.status === 401 && out?.error?.code === 'unauthenticated') {
    location.href = `/auth/login?return=${encodeURIComponent(location.pathname + location.search)}`;
    throw new Error('Signing in…');
  }
  if (!res.ok)
    throw new Error(out?.error?.message ?? 'Something went wrong. Try again.');
  return out;
}

const errorLine = () => h('p', { class: 'error', role: 'alert' });
/** Runs an action, disabling its control and showing failures. */
async function act(control, err, work) {
  err.textContent = '';
  control.disabled = true;
  try {
    await work();
  } catch (e) {
    err.textContent = e.message;
  } finally {
    control.disabled = false;
  }
}
const button = (label, err, work, cls) =>
  h(
    'button',
    {
      type: 'button',
      class: cls,
      onclick: (e) => act(e.currentTarget, err, work),
    },
    label,
  );

const leave = async (path, body = {}) => {
  const { next } = await api(path, body);
  location.href = next || site.href;
};
const title = (c) =>
  catalog?.find((k) => k.id === c.provider)?.name ?? c.provider;
const label = (c) =>
  title(c) +
  (c.label ? ` · ${c.label}` : c.name !== 'default' ? ` · ${c.name}` : '');
const when = (t) =>
  new Date(t).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
const date = (t) =>
  new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' });

function returnTo() {
  try {
    const u = new URL(new URLSearchParams(location.search).get('return'));
    return u.origin === site.origin ? u.href : '';
  } catch {
    return '';
  }
}

async function load() {
  [state, catalog] = await Promise.all([
    api('/api/account'),
    catalog ?? api('/api/catalog'),
  ]);
  const err = errorLine();
  document.getElementById('who').replaceChildren(
    err,
    h('span', { class: 'email muted' }, state.email),
    button('Sign out', err, () => leave('/auth/logout'), 'quiet'),
  );
}
async function refresh() {
  await load();
  home();
}

function nav(path) {
  history.pushState(null, '', path);
  route();
}
function route() {
  if (location.pathname === '/account/connect') connect();
  else home();
  const target =
    location.hash && document.getElementById(location.hash.slice(1));
  if (target) target.scrollIntoView();
  else scrollTo(0, 0);
}

function home(fresh) {
  show(
    h(
      'div',
      { class: 'head' },
      h('h1', {}, 'Account'),
      h(
        'span',
        { class: 'muted' },
        `${state.usage.calls} of ${state.usage.perDay} calls today`,
      ),
    ),
    connections(),
    tokens(fresh),
    workspace(),
    removal(),
  );
}

function connections() {
  const full = state.connections.length >= state.usage.connections;
  return h(
    'section',
    {},
    h(
      'div',
      { class: 'head' },
      h(
        'div',
        {},
        h('h2', {}, 'Connections'),
        h(
          'p',
          { class: 'muted' },
          'Services you can call from the catalog and over MCP.',
        ),
      ),
      h(
        'button',
        {
          class: 'primary',
          disabled: full,
          onclick: () => nav('/account/connect'),
        },
        'Connect a service',
      ),
    ),
    full &&
      h(
        'p',
        { class: 'muted small' },
        `You have ${state.usage.connections} connections, the most allowed.`,
      ),
    h(
      'div',
      { class: 'card' },
      state.connections.length
        ? state.connections.map(connection)
        : h(
            'p',
            { class: 'empty' },
            'No connections yet. Connect a service to run its tools.',
          ),
    ),
  );
}

function connection(c) {
  const err = errorLine();
  const detail = h('div', { hidden: true });
  const access = h(
    'select',
    {
      class: 'auto',
      'aria-label': `Access for ${label(c)}`,
      onchange: (e) =>
        act(e.target, err, async () => {
          try {
            await api(`/api/connections/${c.id}/access`, {
              access: e.target.value,
            });
            await refresh();
          } catch (x) {
            e.target.value = c.access;
            throw x;
          }
        }),
    },
    h('option', { value: 'read', selected: c.access === 'read' }, 'Read only'),
    h(
      'option',
      { value: 'all', selected: c.access === 'all' },
      'Read and write',
    ),
  );
  const calls = button(
    'Recent calls',
    err,
    async () => {
      if (!detail.hidden) return void (detail.hidden = true);
      const list = await api(`/api/connections/${c.id}/calls`);
      detail.replaceChildren(
        list.length
          ? h(
              'ul',
              { class: 'calls small' },
              list.map((k) =>
                h(
                  'li',
                  {},
                  h('code', {}, k.operation),
                  h(
                    'span',
                    { class: k.status < 400 ? 'muted' : 'error' },
                    `${k.status < 400 ? 'OK' : `Failed (${k.status})`} · ${when(k.at)}`,
                  ),
                ),
              ),
            )
          : h('p', { class: 'muted small' }, 'No calls yet.'),
      );
      detail.hidden = false;
    },
    'quiet',
  );
  const remove = button(
    'Disconnect',
    err,
    async () => {
      if (!confirm(`Disconnect ${label(c)}? Its saved credential is deleted.`))
        return;
      await api(`/api/connections/${c.id}/remove`, {});
      await refresh();
    },
    'quiet danger',
  );
  return h(
    'div',
    { class: 'row' },
    h(
      'div',
      { class: 'line' },
      h(
        'div',
        { class: 'grow' },
        h('div', { class: 'name' }, label(c)),
        h('div', { class: 'muted small' }, `Connected ${date(c.createdAt)}`),
      ),
      (c.oauth?.expired || c.oauth?.narrow) &&
        button('Sign in again', err, async () => {
          location.href = (await api('/api/oauth', { id: c.id })).url;
        }),
      access,
      calls,
      remove,
    ),
    detail,
    err,
  );
}

function connect() {
  const q = new URLSearchParams(location.search);
  const back = returnTo();
  const wanted = q.get('provider');
  const chosen =
    wanted && catalog.find((k) => k.id === wanted || k.namespace === wanted);
  const cancel = h(
    'a',
    {
      class: 'button quiet',
      href: back || '/account',
      onclick: (e) => {
        if (!back) {
          e.preventDefault();
          nav('/account');
        }
      },
    },
    'Cancel',
  );
  if (chosen) return show(form(chosen, back, cancel));

  const list = h('div', { class: 'card list' });
  const filter = (term) => {
    const t = term.trim().toLowerCase();
    const found = catalog
      .filter(
        (k) => !t || `${k.name} ${k.id} ${k.summary}`.toLowerCase().includes(t),
      )
      .sort(
        (a, b) =>
          b.name.toLowerCase().startsWith(t) -
            a.name.toLowerCase().startsWith(t) || a.name.localeCompare(b.name),
      );
    list.replaceChildren(
      ...(found.length
        ? found.map((k) =>
            h(
              'button',
              {
                class: 'pick',
                onclick: () => {
                  q.set('provider', k.id);
                  nav(`/account/connect?${q}`);
                },
              },
              h('span', { class: 'name' }, k.name),
              h('span', { class: 'muted small' }, k.summary),
            ),
          )
        : [h('p', { class: 'empty' }, 'No services match.')]),
    );
  };
  const search = h('input', {
    type: 'search',
    placeholder: 'Search services',
    'aria-label': 'Search services',
    oninput: (e) => filter(e.target.value),
  });
  filter('');
  show(
    h(
      'section',
      {},
      h('div', { class: 'head' }, h('h1', {}, 'Connect a service'), cancel),
      q.get('provider') &&
        h(
          'p',
          { class: 'error' },
          `${q.get('provider')} can't be connected here yet.`,
        ),
      search,
      list,
    ),
  );
  search.focus();
}

function form(k, back, cancel) {
  const err = errorLine();
  const inputs = (spec, secret) =>
    spec.map((f) => ({
      f,
      el: h('input', {
        name: f.id,
        type: secret && !f.plain ? 'password' : 'text',
        required: !f.optional,
        placeholder: f.placeholder ?? '',
        autocomplete: secret && !f.plain ? 'new-password' : 'off',
        spellcheck: false,
      }),
    }));
  const fields = (list) =>
    list.map(({ f, el }) =>
      h(
        'label',
        { class: 'field' },
        h(
          'span',
          {},
          f.label,
          f.optional && h('span', { class: 'muted' }, ' (optional)'),
        ),
        el,
      ),
    );
  const values = (list) =>
    Object.fromEntries(
      list.map(({ f, el }) => [f.id, el.value.trim()]).filter(([, v]) => v),
    );

  let method = k.methods[0];
  const keys = inputs(k.fields, true);
  const settings = inputs(k.settings, false);
  const oauthSettings = inputs(k.oauth?.settings ?? [], false);
  const name = h('input', { maxLength: 80, placeholder: 'Work' });
  const again = state.connections.some((c) => c.provider === k.id);
  const radio = (value, text, checked) =>
    h(
      'label',
      { class: 'check' },
      h('input', { type: 'radio', name: 'access', value, checked }),
      text,
    );
  const body = h('div', { class: 'stack' });
  const submit = h('button', { class: 'primary', type: 'submit' });
  const fill = () => {
    body.replaceChildren(
      ...present(
        method === 'oauth'
          ? fields(oauthSettings)
          : [
              ...fields(keys),
              ...fields(settings),
              k.note && !k.oauth
                ? h('p', { class: 'muted small' }, k.note)
                : null,
              !keys.length
                ? h('p', { class: 'muted' }, 'This service needs no key.')
                : null,
            ],
      ),
    );
    submit.textContent =
      method === 'oauth' ? `Sign in to ${k.name}` : 'Connect';
  };
  const el = h(
    'form',
    {
      class: 'card pad',
      onsubmit: (e) => {
        e.preventDefault();
        const access = new FormData(el).get('access');
        act(submit, err, async () => {
          const base = { provider: k.id, access, label: name.value };
          if (method === 'oauth') {
            location.href = (
              await api('/api/oauth', {
                ...base,
                settings: values(oauthSettings),
                back,
              })
            ).url;
            return;
          }
          await api('/api/connections', {
            ...base,
            fields: values(keys),
            settings: values(settings),
          });
          if (back) return void (location.href = back);
          await load();
          nav('/account');
        });
      },
    },
    k.methods.length > 1 &&
      h(
        'fieldset',
        {},
        h('legend', {}, 'How to connect'),
        k.methods.map((m) =>
          h(
            'label',
            { class: 'check' },
            h('input', {
              type: 'radio',
              name: 'method',
              checked: m === method,
              onchange: () => {
                method = m;
                fill();
              },
            }),
            m === 'oauth' ? `Sign in with ${k.name}` : 'Paste a key',
          ),
        ),
      ),
    body,
    h(
      'fieldset',
      {},
      h('legend', {}, 'Access'),
      radio('read', 'Read only', k.readable),
      radio('all', 'Read and write', !k.readable),
      !k.readable &&
        h(
          'p',
          { class: 'muted small' },
          'Every tool of this service counts as a change.',
        ),
    ),
    again &&
      h(
        'label',
        { class: 'field' },
        h(
          'span',
          {},
          'Name for this account ',
          h('span', { class: 'muted' }, '(optional)'),
        ),
        name,
      ),
    err,
    h('div', { class: 'line' }, submit, cancel),
  );
  fill();
  return h(
    'section',
    {},
    h(
      'div',
      {},
      h('h1', {}, `Connect ${k.name}`),
      k.summary && h('p', { class: 'muted' }, k.summary),
    ),
    el,
    h(
      'p',
      { class: 'muted small' },
      'Keys are stored encrypted and are never shown again.',
    ),
  );
}

function tokens(fresh) {
  const err = errorLine();
  const slot = h('div');
  const create = h(
    'button',
    {
      disabled:
        !state.connections.length || state.tokens.length >= state.usage.tokens,
      onclick: () => {
        slot.replaceChildren(tokenForm(() => slot.replaceChildren()));
        slot.querySelector('input').focus();
      },
    },
    'New token',
  );
  const snippet =
    fresh &&
    `claude mcp add --transport http registry ${state.mcp} --header "Authorization: Bearer ${fresh}"`;
  return h(
    'section',
    {},
    h(
      'div',
      { class: 'head' },
      h(
        'div',
        {},
        h('h2', {}, 'MCP access'),
        h(
          'p',
          { class: 'muted' },
          'Let an MCP client use chosen connections at ',
          h('code', {}, state.mcp),
          '.',
        ),
      ),
      create,
    ),
    fresh &&
      h(
        'div',
        { class: 'card pad', role: 'status' },
        h(
          'p',
          { class: 'name' },
          'Copy this token now. It won’t be shown again.',
        ),
        h('pre', {}, fresh),
        h('pre', {}, snippet),
        h(
          'div',
          { class: 'line' },
          h(
            'button',
            {
              class: 'primary',
              onclick: async (e) => {
                const b = e.currentTarget;
                await act(b, err, () => navigator.clipboard.writeText(fresh));
                if (!err.textContent) b.textContent = 'Copied';
              },
            },
            'Copy token',
          ),
          h('button', { onclick: () => home() }, 'Done'),
        ),
      ),
    slot,
    h(
      'div',
      { class: 'card' },
      state.tokens.length
        ? state.tokens.map((t) =>
            h(
              'div',
              { class: 'row' },
              h(
                'div',
                { class: 'line' },
                h(
                  'div',
                  { class: 'grow' },
                  h('div', { class: 'name' }, t.name),
                  h(
                    'div',
                    { class: 'muted small' },
                    state.connections
                      .filter((c) => t.grants[c.id])
                      .map(
                        (c) =>
                          `${label(c)} (${t.grants[c.id] === 'all' ? 'read and write' : 'read'})`,
                      )
                      .join(', ') || 'No connections',
                    ` · ${t.used ? `used ${when(t.used)}` : 'never used'} · expires ${date(t.expires)}`,
                  ),
                ),
                button(
                  'Revoke',
                  err,
                  async () => {
                    if (
                      !confirm(
                        `Revoke ${t.name}? Clients using it stop working.`,
                      )
                    )
                      return;
                    await api(`/api/tokens/${t.id}/revoke`, {});
                    await refresh();
                  },
                  'quiet danger',
                ),
              ),
            ),
          )
        : h(
            'p',
            { class: 'empty' },
            state.connections.length
              ? 'No tokens yet.'
              : 'Connect a service to create a token.',
          ),
    ),
    err,
  );
}

function tokenForm(close) {
  const err = errorLine();
  const name = h('input', {
    required: true,
    maxLength: 60,
    placeholder: 'My laptop',
  });
  const picks = state.connections.map((c) => ({
    c,
    el: h(
      'select',
      { class: 'auto', 'aria-label': `Token access for ${label(c)}` },
      h('option', { value: '' }, 'No access'),
      h(
        'option',
        { value: 'read', selected: state.connections.length === 1 },
        'Read only',
      ),
      c.access === 'all' && h('option', { value: 'all' }, 'Read and write'),
    ),
  }));
  const submit = h(
    'button',
    { class: 'primary', type: 'submit' },
    'Create token',
  );
  return h(
    'form',
    {
      class: 'card pad',
      onsubmit: (e) => {
        e.preventDefault();
        act(submit, err, async () => {
          const grants = Object.fromEntries(
            picks.filter((p) => p.el.value).map((p) => [p.c.id, p.el.value]),
          );
          const { secret } = await api('/api/tokens', {
            name: name.value,
            grants,
          });
          await load();
          home(secret);
        });
      },
    },
    h('label', { class: 'field' }, 'Token name', name),
    h(
      'fieldset',
      {},
      h('legend', {}, 'What it may use'),
      picks.map((p) =>
        h(
          'div',
          { class: 'line' },
          h('span', { class: 'grow' }, label(p.c)),
          p.el,
        ),
      ),
    ),
    err,
    h(
      'div',
      { class: 'line' },
      submit,
      h('button', { type: 'button', class: 'quiet', onclick: close }, 'Cancel'),
    ),
  );
}

function workspace() {
  const w = state.workspace;
  const about =
    'Aprovan Workspace runs agents that use connections like these on a schedule or when something happens.';
  if (w.url)
    return h(
      'section',
      { class: 'card pad' },
      h(
        'div',
        { class: 'head' },
        h(
          'div',
          { class: 'grow' },
          h('h2', {}, 'Workspace'),
          h('p', { class: 'muted' }, about),
        ),
        h('a', { class: 'button', href: w.url }, 'Open Workspace'),
      ),
    );
  if (w.requested)
    return h(
      'section',
      { class: 'card pad' },
      h('h2', {}, 'Workspace'),
      h(
        'p',
        { class: 'muted' },
        `You asked for access on ${date(w.requested)}. We'll be in touch at ${state.email}.`,
      ),
    );
  const err = errorLine();
  const note = h('textarea', {
    rows: 2,
    maxLength: 500,
    placeholder: 'What would you automate? (optional)',
    'aria-label': 'What would you automate?',
  });
  return h(
    'section',
    { class: 'card pad', id: 'workspace' },
    h(
      'div',
      {},
      h('h2', {}, 'Workspace'),
      h('p', { class: 'muted' }, `${about} It's in private preview.`),
    ),
    note,
    err,
    h(
      'div',
      {},
      button('Request Workspace access', err, async () => {
        await api('/api/workspace', { note: note.value });
        await refresh();
      }),
    ),
  );
}

function removal() {
  const err = errorLine();
  return h(
    'section',
    {},
    h(
      'div',
      { class: 'head' },
      h(
        'div',
        { class: 'grow' },
        h('h2', {}, 'Delete my data'),
        h(
          'p',
          { class: 'muted' },
          'Removes your connections, tokens, and call history here. Your Aprovan sign-in stays.',
        ),
      ),
      button(
        'Delete my data',
        err,
        async () => {
          if (
            !confirm(
              'Delete all your connections, tokens, and call history? This can’t be undone.',
            )
          )
            return;
          await leave('/api/delete', { confirm: 'delete' });
        },
        'danger',
      ),
    ),
    err,
  );
}

addEventListener('popstate', route);
load().then(route, (e) => {
  show(
    h(
      'section',
      { class: 'notice' },
      h('h1', {}, "Couldn't load your account"),
      h('p', { class: 'muted' }, e.message),
      h('button', { onclick: () => location.reload() }, 'Try again'),
    ),
  );
});
