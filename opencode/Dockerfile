FROM ghcr.io/anomalyco/opencode:2.6.1@sha256:a0593bbde2001aeb4dba8e5b311cb5a3d88dfbef3baea2cb467a684597fcdc9d AS stock

FROM node:22-trixie-slim@sha256:8aab0e10f343ab58893adc2250a47ec2bd1d3bf0d255e2d971a3045abbaea4e1 AS guard
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
    && npm install --prefix /tools --ignore-scripts --no-audit --no-fund @oven/bun-linux-x64@1.4.4 \
    && ln -s /tools/node_modules/@oven/bun-linux-x64/bin/bun /usr/local/bin/bun
WORKDIR /src
RUN git init -q && git fetch --depth=1 https://github.com/anomalyco/opencode.git a16cfc2336b4e7a1f9ce2f0f9b218eb35c22a222 \
    && git checkout --detach FETCH_HEAD \
    && bun install --frozen-lockfile --ignore-scripts --filter '@opencode/cli' --libc='*'
COPY --from=stock /usr/local/bin/opencode /stock
COPY guard /guard
RUN OPENCODE_TARGET=linux-x64-baseline-musl node /guard/build.mjs /stock

FROM stock
COPY --from=guard /src/packages/cli/dist/cli-linux-x64-baseline-musl/bin/opencode /usr/local/bin/opencode

RUN apk add --no-cache \
        bash build-base ca-certificates curl git openssh-client ripgrep \
        nodejs npm python3 py3-pip \
    && addgroup -g 1000 opencode \
    && adduser -D -u 1000 -G opencode -s /bin/bash opencode

ENV HOME=/home/opencode SHELL=/bin/bash
USER 1000:1000
WORKDIR /home/opencode

# The upstream entrypoint is opencode. Kubernetes mounts the PVC at HOME.
CMD ["serve", "--hostname", "0.0.0.0", "--port", "4096"]
