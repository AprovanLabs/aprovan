// Works through a request until the model has an answer. Each round the
// model may write code, which runs here with the same tools.
declare const tools: any;
type Message = { role: string; content: string };

const AsyncFunction = (async () => {}).constructor as any;

const guide = (
  namespaces: string[],
): string => `You are Avian, an agent that acts by writing JavaScript.
To act, reply with one fenced \`\`\`js block. Its body runs as an async function with \`tools\` and \`input\` in scope, and what it returns comes back to you.
To finish, reply in plain text with no js block.

Services: ${namespaces.join(', ')}.
- await tools.avian.find({ q: "words" }) lists matching calls.
- await tools.avian.describe({ call: "tools.vfs.read" }) shows a call's arguments.
- await tools.<service>.<operation>({ ...args }) runs one.
- await tools.avian.ask({ question: "..." }) asks the person and returns the answer.
- await tools.rules.run({ program: "(a) => a * 2", args: [2] }) runs a pure function.
- await tools.sandbox.create({}) then tools.sandbox.exec({ id, command }) runs shell commands in a sandbox that ends with this run.
Programs live in programs/<name>.ts and can be read and changed with tools.vfs.`;

export default async function loop(input: {
  messages: Message[];
  instructions: string;
  session: string | null;
  namespaces: string[];
}): Promise<string> {
  const key = input.session && `session/${input.session}`;
  const past = key ? (await tools.keyvalue.get({ key })).value : null;
  const messages: Message[] = [...(past ?? []), ...input.messages];
  const system = [guide(input.namespaces), input.instructions]
    .filter(Boolean)
    .join('\n\n');

  for (;;) {
    const reply = await tools.llm.createChatCompletion({
      messages: [{ role: 'system', content: system }, ...messages],
    });
    const text: string = reply.choices[0].message.content ?? '';
    messages.push({ role: 'assistant', content: text });
    const code = /```js\n([\s\S]*?)```/u.exec(text)?.[1];
    if (code === undefined) {
      if (key) await tools.keyvalue.set({ key, value: messages.slice(-30) });
      return text;
    }
    let outcome: unknown;
    try {
      outcome = {
        result:
          (await AsyncFunction('tools', 'input', code)(tools, input)) ?? null,
      };
    } catch (e: any) {
      outcome = { error: String(e?.message ?? e) };
    }
    messages.push({
      role: 'user',
      content: `Outcome: ${JSON.stringify(outcome).slice(0, 20000)}`,
    });
  }
}
