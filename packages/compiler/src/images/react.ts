import { toEsmShUrl } from "../cdn-config.js";
import type { LoadedImage } from "../types.js";

const REACT_VERSION = "19.2.7";

/**
 * Built-in image used when a compiler is created without one: plain React,
 * with React coming from the configured CDN and no image package to fetch.
 */
export function reactImage(): LoadedImage {
  return {
    name: "react",
    version: REACT_VERSION,
    dependencies: { react: REACT_VERSION, "react-dom": REACT_VERSION },
    config: {
      platform: "browser",
      // Classic transform: React is a window global, so widgets need no import.
      esbuild: {
        target: "es2022",
        format: "esm",
        jsx: "transform",
        jsxFactory: "React.createElement",
        jsxFragment: "React.Fragment",
      },
      framework: {
        globals: { react: "React", "react-dom": "ReactDOM" },
        preload: [
          toEsmShUrl("react", REACT_VERSION),
          toEsmShUrl("react-dom", REACT_VERSION, "client", { react: REACT_VERSION }),
        ],
        deps: { react: REACT_VERSION, "react-dom": REACT_VERSION },
      },
    },
  };
}
