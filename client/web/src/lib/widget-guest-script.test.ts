import { describe, expect, it } from "vitest";
import { notificationGuestScript } from "./widget-guest-script";

function run(payload: unknown, tools: Record<string, any> = {}) {
  new Function("window", "globalThis", notificationGuestScript(payload))({ tools }, { tools });
  return tools;
}

describe("notificationGuestScript", () => {
  it("exposes the payload as tools.notification", () => {
    expect(run({ title: "Hello" }).notification).toEqual({ title: "Hello" });
    expect(run("hi").notification).toEqual({ value: "hi" });
  });

  it("keeps payload text from closing the inline script", () => {
    const title = "</script><b>x</b>";
    expect(notificationGuestScript({ title })).not.toContain("</script>");
    expect(run({ title }).notification.title).toBe(title);
  });

  it("wraps telemetry spans", async () => {
    const calls: string[] = [];
    const tools = run({}, {
      telemetry: {
        startSpan: async () => ({ traceId: "t", spanId: "s" }),
        endSpan: async () => calls.push("end"),
      },
    });
    expect(await tools.telemetry.withSpan("op", async () => 7)).toBe(7);
    expect(calls).toEqual(["end"]);
  });
});
