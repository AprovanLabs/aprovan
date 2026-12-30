import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    frame: "src/frame/index.ts",
    compile: "src/frame/compile.ts",
    host: "src/frame/host.ts",
  },
  format: ["esm", "cjs"],
  target: "node20",
  clean: true,
  dts: true,
  splitting: false,
  sourcemap: true,
  shims: true,
  skipNodeModulesBundle: true,
});
