FROM node:22-trixie-slim@sha256:8aab0e10f343ab58893adc2250a47ec2bd1d3bf0d255e2d971a3045abbaea4e1 AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev libseccomp-dev
COPY isolate.c .
RUN gcc -O2 -Wall -Werror -o /isolate isolate.c -lseccomp
COPY package*.json ./
RUN npm ci --ignore-scripts --omit=optional --no-audit --no-fund
RUN mkdir -p /cache && cp package-lock.json /cache/ && cp -a node_modules /cache/
COPY locks/ /inputs/
RUN for dir in /inputs/*/; do [ -d "$dir" ] || continue; \
    key=$(sha256sum "$dir/package-lock.json" | cut -d' ' -f1) && \
    npm ci --prefix "$dir" --ignore-scripts --omit=optional --no-audit --no-fund && \
    mv "$dir" "/cache/$key" || exit 1; done
COPY *.ts tsconfig.json ./
RUN npm run build && npm prune --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund

FROM node:22-trixie-slim@sha256:8aab0e10f343ab58893adc2250a47ec2bd1d3bf0d255e2d971a3045abbaea4e1
RUN apt-get update && apt-get install -y --no-install-recommends git libseccomp2 && apt-get clean
COPY --from=build /isolate /isolate
COPY --from=build /cache /cache
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY package.json .
COPY ui ui
RUN node dist/pack.js /app/port-loader.json synthetic bug && chown 1000:1000 /app/port-loader.json
ENV HOME=/work NODE_ENV=production
USER 1000:1000
CMD ["/isolate","node","dist/worker.js"]
