# Avian in one container. Build context is the repository root:
#   docker build -f packages/avian/Dockerfile -t avian .
FROM node:22-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@9.15.9
ENV CI=true HUSKY=0 TURBO_TELEMETRY_DISABLED=1
WORKDIR /src/packages/avian
COPY packages/avian/registry ./registry
RUN node registry/build.mjs
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json turbo.json ./
COPY config/tsconfig config/tsconfig
COPY packages/native packages/native
COPY packages/rules-sandbox packages/rules-sandbox
COPY packages/avian packages/avian
RUN pnpm install --frozen-lockfile --filter '@aprovan/avian...' \
 && pnpm turbo run build --filter @aprovan/avian \
 && node packages/avian/scripts/pack.mjs --no-tarball

FROM node:22-bookworm-slim
LABEL org.opencontainers.image.source=https://github.com/AprovanLabs/aprovan \
      org.opencontainers.image.licenses=MIT \
      org.opencontainers.image.title=Avian
ENV NODE_ENV=production AVIAN_HOME=/data AVIAN_HOST=0.0.0.0 AVIAN_PORT=4100 HOME=/tmp
RUN mkdir /data && chown node:node /data \
 && printf '#!/bin/sh\nexec node /app/bin/avian.mjs "$@"\n' > /usr/local/bin/avian \
 && chmod +x /usr/local/bin/avian
COPY --from=build /src/packages/avian/out/avian /app
WORKDIR /app
USER node
VOLUME /data
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.AVIAN_PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["avian"]
CMD ["serve"]
