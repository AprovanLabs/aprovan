/**
 * Every policy and document layout a released frame has used. Stored frames
 * live indefinitely, so formats are only ever added here. To change either,
 * add a new format first in the list and keep the old one.
 */

export interface Format {
  /** The policy inside the document. */
  policy(hashes: readonly string[], wasm: boolean): string;
  layout(policy: string, css: string, scripts: readonly string[]): string;
  /** The scripts of a document in this layout, or null for any other markup. */
  scripts(html: string, policy: string): string[] | null;
}

// Built in parts, because this code is itself inlined in the cache page.
const OPEN = ["<", "script>"].join("");
const CLOSE = ["</", "script>"].join("");
const COMMENT = ["<", "!--"].join("");

const HEAD = '<!doctype html><html><head><meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="';
const HEAD_END = `">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>`;
const BODY = '\n</head><body><div id="root"></div>\n';
const END = "\n</body></html>";

/** 0.4. The last script runs after the body exists. */
const v1: Format = {
  policy(hashes, wasm) {
    const scripts = [...new Set(hashes)].map((h) => `'sha256-${h}'`);
    if (wasm) scripts.push("'wasm-unsafe-eval'");
    return [
      "default-src 'none'",
      `script-src ${scripts.join(" ")}`,
      "style-src 'unsafe-inline'",
      "img-src data: blob:",
      "media-src data: blob:",
      "font-src data:",
      "connect-src 'none'",
      "frame-src 'none'",
      "child-src 'none'",
      "worker-src 'none'",
      "object-src 'none'",
      "manifest-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; ");
  },
  layout(policy, css, scripts) {
    const tags = scripts.map((s) => `${OPEN}${s}${CLOSE}`);
    const boot = tags.pop();
    return `${HEAD}${policy}${HEAD_END}${css}</style>\n${tags.join("\n")}${BODY}${boot}${END}`;
  },
  scripts(html, policy) {
    const start = `${HEAD}${policy}${HEAD_END}`;
    if (!html.startsWith(start) || !html.endsWith(END)) return null;
    const styled = /<\/style/i.exec(html.slice(start.length));
    if (!styled) return null;
    const css = html.slice(start.length, start.length + styled.index);
    const rest = html.slice(start.length + css.length + "</style>\n".length);
    const scripts: string[] = [];
    let at = 0;
    const take = (): boolean => {
      if (!rest.startsWith(OPEN, at)) return false;
      const close = /<\/script/i.exec(rest.slice(at));
      if (!close) return false;
      const js = rest.slice(at + OPEN.length, at + close.index);
      if (js.includes(COMMENT)) return false;
      scripts.push(js);
      at += close.index + CLOSE.length;
      return true;
    };
    for (;;) {
      if (!take()) return null;
      if (rest.startsWith(BODY, at)) {
        at += BODY.length;
        if (!take()) return null;
        break;
      }
      if (rest[at] !== "\n") return null;
      at++;
    }
    return v1.layout(policy, css, scripts) === html ? scripts : null;
  },
};

/** Newest first. New frames use the first. */
export const FORMATS: readonly Format[] = [v1];
