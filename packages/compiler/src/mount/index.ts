export { mountEmbedded } from "./embedded.js";
export type { NetworkPolicy } from "./network-policy.js";
export { mountIframe, disposeIframeBridge, DEV_SANDBOX } from "./iframe.js";
export {
  assembleTools,
  createCallableNamespaceNode,
  installTools,
  removeTools,
} from "./assemble-tools.js";
export type { AssembleToolsOptions, NamespaceNode, ToolsTransport } from "./assemble-tools.js";
export {
  createHttpProxy,
  extractNamespaces,
  ParentBridge,
  createIframeProxy,
  generateIframeBridgeScript,
} from "./bridge.js";
