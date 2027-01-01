// An offline stand-in for a model, used by `avian demo` and the tests.
import { createServer, type Server } from 'node:http';
import type { Args } from './core.js';
import type { AddressInfo } from 'node:net';

export const listen = (s: Server, port = 0): Promise<string> =>
  new Promise((done) =>
    s.listen(port, '127.0.0.1', () =>
      done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`),
    ),
  );
export const shut = (s: Server): Promise<void> =>
  new Promise((done) => {
    s.closeAllConnections();
    s.close(() => done());
  });

/** A reply that asks to run code. */
export interface Coded {
  code?: string;
  cut?: boolean;
}
export const code = (js: string): Coded => ({ code: js });

/** An OpenAI-compatible model that answers with `reply`. */
export async function fakeModel(
  reply: (
    messages: Args[],
    n: number,
  ) => string | Coded | Promise<string | Coded>,
): Promise<{ url: string; seen: Args[]; close(): Promise<void> }> {
  const seen: Args[] = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const b = JSON.parse(text || '{}');
    seen.push({ ...b, auth: req.headers.authorization });
    const said = await reply(b.messages ?? [], seen.length - 1);
    const r: Coded & { text?: string } =
      typeof said === 'string' ? { text: said } : said;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `c${seen.length}`,
        object: 'chat.completion',
        created: 0,
        model: b.model ?? 'fake',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: r.text ?? null,
              ...(r.code !== undefined
                ? {
                    tool_calls: [
                      {
                        id: `call${seen.length}`,
                        type: 'function',
                        function: {
                          name: 'run',
                          arguments: JSON.stringify({ code: r.code }),
                        },
                      },
                    ],
                  }
                : {}),
            },
            finish_reason: r.cut
              ? 'length'
              : r.code !== undefined
                ? 'tool_calls'
                : 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  });
  return { url: `${await listen(server)}/v1`, seen, close: () => shut(server) };
}

/** The scripted conversation `avian demo` plays. */
export function demoReply(messages: Args[]): string | Coded {
  const last = String(messages.at(-1)?.content ?? '');
  const outcomes = messages.filter((m) => m.role === 'tool');
  if (outcomes.length === 0)
    return code(`// Note the new launch day
const found = await tools.avian.find({ q: 'write file' });
await tools.vfs.write({ path: 'notes/launch.md', content: 'Launch moves to Saturday.' });
return found.map((f) => f.call);`);
  if (outcomes.length === 1)
    return code(`// Check the note
const note = await tools.vfs.read({ path: 'notes/launch.md' });
const words = await tools.rules.run({ program: '(s) => s.split(" ").length', args: [note.content] });
const box = await tools.sandbox.create({});
const sh = await tools.sandbox.exec({ id: box.id, command: 'echo ' + note.content + ' | tr a-z A-Z' });
return { words: words.result, shouted: sh.stdout.trim() };`);
  return `Saved notes/launch.md. ${last}`;
}
