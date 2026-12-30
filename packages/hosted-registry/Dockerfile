# The hosted Registry service. Build context is the repository root.
FROM node:22-bookworm-slim AS tools
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@9.15.9 typescript@5.9.3

# Registry, built from the commit pinned in registry/pin.json.
FROM tools AS registry
WORKDIR /src/packages/hosted-registry
COPY packages/hosted-registry/registry ./registry
RUN node registry/build.mjs

FROM registry AS build
RUN npm install --no-save --prefix /types @types/node@25 && mkdir /node_modules && ln -s /types/node_modules/@types /node_modules/@types
COPY packages/ui/src/theme.css /src/packages/ui/src/theme.css
COPY packages/session /src/packages/session
COPY packages/hosted-registry ./
RUN tsc -p ../session/tsconfig.json && ln -s ../../../session node_modules/@aprovan/session && node build.mjs

FROM node:22-bookworm-slim
ENV NODE_ENV=production DATA_DIR=/data PORT=4000
RUN mkdir /data && chown 2301:2301 /data
COPY --from=build /src /src
WORKDIR /src/packages/hosted-registry
USER 2301:2301
EXPOSE 4000
CMD ["node", "--no-warnings", "--max-old-space-size=256", "dist/main.js"]
