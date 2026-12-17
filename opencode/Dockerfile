FROM ghcr.io/anomalyco/opencode:2.6.1@sha256:a0593bbde2001aeb4dba8e5b311cb5a3d88dfbef3baea2cb467a684597fcdc9d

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
