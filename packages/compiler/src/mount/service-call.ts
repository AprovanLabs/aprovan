/** Host side of the `service-call` / `service-result` postMessage contract. */

import { extractNamespaces } from "../namespaces.js";
import type { Proxy, ServiceCall, ServiceCallPayload, ServiceResultPayload } from "../types.js";

/** Answer a `service-call` by posting a `service-result` to the iframe. */
export async function answerServiceCall(
  contentWindow: Window,
  id: string,
  payload: ServiceCallPayload,
  invoke: (namespace: string, procedure: string, args: unknown[]) => Promise<unknown>,
): Promise<void> {
  const reply = (body: ServiceResultPayload) =>
    contentWindow.postMessage({ type: "service-result", id, payload: body }, "*");
  try {
    const result = await invoke(payload.namespace, payload.procedure, payload.args);
    // A result that cannot be cloned throws here and becomes an error reply.
    reply({ result });
  } catch (error) {
    reply({ error: (error instanceof Error ? error.message : String(error)) || "Service call failed" });
  }
}

/** Adapt a host {@link ServiceCall} to the internal {@link Proxy} shape. */
export function callAsProxy(call: ServiceCall): Proxy {
  return {
    async call(namespace, operation, args) {
      const [input] = args;
      if (args.length > 1 || (input != null && (typeof input !== "object" || Array.isArray(input)))) {
        throw new Error(`${namespace}.${operation} takes one arguments object`);
      }
      return call(namespace, operation, (input ?? {}) as Record<string, unknown>);
    },
  };
}

/** Refuse calls to any namespace the manifest does not declare. */
export function limitToServices(proxy: Proxy, services: string[]): Proxy {
  const allowed = new Set(extractNamespaces(services));
  return {
    async call(namespace, operation, ...rest) {
      if (!allowed.has(namespace)) {
        throw new Error(`Service "${namespace}" is not declared in this widget's manifest`);
      }
      return proxy.call(namespace, operation, ...rest);
    },
  };
}
