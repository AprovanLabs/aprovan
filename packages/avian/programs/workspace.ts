// Does one task assigned in Aprovan Workspace over its MCP server. The
// default loop does the work. A question goes on the task and ends this
// run, and the answer arrives in a later run of the same session.
declare const tools: any;

type Msg = {
  kind: string;
  from?: string;
  state?: string;
  body: any;
  reply?: string;
  brief?: string;
};

const GUIDE = 'skills/aprovan-workspace';
const MAX_RESULT = 20_000;
const ROUNDS = 3; // Times news arriving mid-run is picked up.

const said = (e: any): string => String(e?.message ?? e);
const plain = (v: any): string =>
  typeof v === 'string' ? v : JSON.stringify(v ?? '');

function tell(m: Msg): string {
  const b = m.body;
  const text = typeof b === 'string' ? b : (b?.text ?? b?.answer ?? plain(b));
  let out = String(text);
  if (m.kind === 'answer' && b?.question)
    out = m.brief
      ? `You asked: ${b.question}\nThe person sent feedback instead:\n\n${text}`
      : `You asked: ${b.question}\nThe person answered: ${plain(b.answer)}`;
  else if (m.kind === 'result')
    out = `A task you started has finished: ${plain(b)}`;
  else if (m.kind === 'trigger') out = `A trigger started this task: ${out}`;
  else if (b?.place) out = `[Looking at files/${b.place}]\n${out}`;
  if (m.brief)
    out += `\n\nRead ${m.brief} for the feedback and skills/feedback for how to act on it.`;
  return out.trim();
}

const HOW = (
  path: string,
  services: boolean,
): string => `You are doing task ${path} in Aprovan Workspace. Call its tools as tools.mcp.workspace.<tool>({...}), for example await tools.mcp.workspace.workspace_read({ path: "files/plan.md" }). tools.avian.describe({ call: "tools.mcp.workspace.workspace_write" }) shows a tool's arguments.

This program already picked the task up. To ask the person something, call tools.avian.ask({ question, detail?, options?, ref? }) with at most four short options. That ends this run, so save your work first. Their answer arrives as the next message. To finish, reply in plain text: your reply becomes the task's result. Don't send status, ask, or error to the task yourself. You may report progress there with note and progress.
${services ? 'Use connected services through tools.mcp.workspace.registry_search, registry_info, and registry_call.' : 'No connected services are available for this task.'}`;

export default async function work(input: any): Promise<string> {
  const ws = tools.mcp?.workspace;
  if (!ws)
    throw new Error(
      'No Workspace is connected. Run: avian connect workspace --mcp <url> --access all',
    );
  const read = (path: string) => ws.workspace_read({ path });

  const named = String(input.metadata?.task ?? '').replace(/^tasks\//u, '');
  let path = named ? `tasks/${named}` : /tasks\/[\w-]+/u.exec(input.text)?.[0];
  if (!path) {
    const found = await ws.workspace_list({
      path: 'tasks',
      query: 'is:assigned is:waiting',
      limit: 1,
    });
    path = found.entries?.[0]?.path;
    if (!path) return 'No tasks are waiting.';
  }
  const report = (patch: object) => ws.workspace_write({ path, patch });

  let task = await read(path);
  if (!task.assigned || task.stopped || task.status === 'done')
    return 'This task is no longer mine.';
  if (task.status === 'review' && !fresh(task).length)
    return 'This task is waiting for an answer.';

  try {
    const offered: { call: string }[] = await tools.avian.find({
      namespace: 'mcp.workspace',
      limit: 50,
    });
    const services = offered.some((t) => t.call.endsWith('.registry_call'));
    let instructions = String(input.instructions ?? '');
    if (!instructions.includes('workspace_read')) {
      const guide = await read(GUIDE).catch(() => null);
      instructions = [instructions, guide?.text].filter(Boolean).join('\n\n');
    }
    instructions = `${instructions}\n\n${HOW(path, services)}`;
    const session = input.session ?? `workspace/${path.slice(6)}`;
    const stores = (input.namespaces ?? []).includes('keyvalue');
    const known =
      stores && (await tools.keyvalue.get({ key: `session/${session}` })).value;

    let lead = `Task: ${task.title}${task.place ? `\nAbout: files/${String(task.place).replace(/^files\//u, '')}` : ''}\n\n`;
    for (let round = 1; ; round++) {
      const all: Msg[] = task.messages ?? [];
      let news = fresh(task);
      // Work picked up by a run that stopped midway.
      if (!news.length) news = all.filter((m) => m.state === 'active');
      const earlier =
        known || round > 1 ? [] : all.filter((m) => !news.includes(m));
      const history = earlier
        .slice(-8)
        .map((m) =>
          [
            m.from === 'you' ? `You: ${tell(m)}` : tell(m),
            m.reply && `You: ${m.reply}`,
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .join('\n\n');
      const text =
        lead +
        (history ? `Earlier on this task:\n${history}\n\nNow:\n` : '') +
        (news.map(tell).join('\n\n') || input.text || 'Continue this task.');
      lead = '';
      await report({ status: 'active', note: 'Working on it' });

      const out = await tools.avian.run({
        program: 'default',
        returnAsk: true,
        input: {
          id: input.id,
          text,
          task: path,
          instructions,
          session,
          namespaces: input.namespaces,
          // Work belongs in Workspace, so local tools stay out of view.
          hide: (input.namespaces ?? []).filter(
            (n: string) => n !== 'mcp.workspace' && n !== 'sandbox',
          ),
          maxTurns: Math.max(2, (input.maxTurns ?? 32) - (round - 1) * 8),
        },
      });

      const reply = String(out.value ?? '').trim();
      const end = out.asked
        ? {
            ask: {
              ...out.asked,
              ...(out.asked.options
                ? { options: out.asked.options.slice(0, 4) }
                : {}),
            },
          }
        : {
            status: 'done',
            ...(reply ? { result: reply.slice(0, MAX_RESULT) } : {}),
          };
      try {
        await report(end);
      } catch (e) {
        if (!/new message arrived/u.test(said(e)) || round >= ROUNDS) throw e;
        task = await read(path);
        continue;
      }
      return out.asked ? `Asked: ${out.asked.question}` : reply;
    }
  } catch (e) {
    await report({ error: said(e).slice(0, 1000) || 'The run failed' }).catch(
      () => undefined,
    );
    throw e;
  }
}

function fresh(task: any): Msg[] {
  return (task.messages ?? []).filter(
    (m: Msg) => m.state === 'pending' && m.from !== 'you',
  );
}
