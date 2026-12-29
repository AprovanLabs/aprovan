# A Laurelin node with a terminal the console can open.
# Build context: a checkout of AprovanLabs/experiments.
FROM --platform=$BUILDPLATFORM node:22-trixie-slim AS build
WORKDIR /src
COPY projects/laurelin/packages packages
RUN for p in protocol providers desktop android; do \
      mkdir -p node_modules/@aprovan && ln -s "/src/packages/$p" "node_modules/@aprovan/laurelin-$p"; \
    done && \
    npx -y esbuild@0.25.10 packages/cli/src/main.ts --bundle --platform=node --format=esm \
      --target=node22 --log-level=error --outfile=/out/app/main.mjs \
      --banner:js="import {createRequire as r} from 'module';const require=r(import.meta.url);" && \
    cp -r packages/desktop/browser /out/browser

FROM --platform=linux/amd64 node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium-headless-shell fonts-dejavu-core tmux git curl ca-certificates less procps && \
    rm -rf /var/lib/apt/lists/* && \
    curl -fsSL -o /usr/local/bin/ttyd https://github.com/tsl0922/ttyd/releases/download/1.7.7/ttyd.x86_64 && \
    echo "8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55  /usr/local/bin/ttyd" | sha256sum -c - && \
    chmod 755 /usr/local/bin/ttyd && \
    install -d -o node -g node -m 700 /state /work
COPY --from=build /out /opt/laurelin
COPY --from=box run.sh /usr/local/bin/box-laurelin
ENV HOME=/work LAURELIN_HOME=/state LAURELIN_NO_APP=1 LAURELIN_DESKTOP_BACKEND=simulated \
    LAURELIN_BROWSER_PORT=9222 LANG=C.UTF-8
USER node
WORKDIR /work
ENTRYPOINT ["bash", "/usr/local/bin/box-laurelin"]
