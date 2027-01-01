# Public ECR mirrors Docker Official Images. CI can retry the same digests on Docker Hub.
FROM public.ecr.aws/docker/library/node:26.12.1-bookworm-slim@sha256:1e96b01216cab31612cd1f9480e83413472dee8686d423cb4c1ec62bf8a26e9e AS node26

FROM node26 AS workspace
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
WORKDIR /app
RUN npm install --global pnpm@12.14.0

# Keep the registry downloads cached across source and version changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY package.json tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts/check-node.mjs scripts/artifact-cache.ts scripts/web-assets.ts ./scripts/
RUN pnpm install --offline --frozen-lockfile

# The two hosted services are separate deployments. Keep their Node 24 LTS
# runtime for oidc-provider. Neither service ships in the default image.
FROM public.ecr.aws/docker/library/node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c AS service
ENV NODE_ENV=production
WORKDIR /app
RUN rm -rf /usr/local/lib/node_modules/npm && rm -f /usr/local/bin/npm /usr/local/bin/npx
CMD ["node", "dist/index.js"]

FROM workspace AS connect-build
RUN pnpm --filter @canonry/canonry-connect build \
 && pnpm deploy --legacy --filter @canonry/canonry-connect --prod /prod/connect

FROM service AS connect
COPY --from=connect-build --chown=node:node /prod/connect ./
USER node
EXPOSE 4102

FROM workspace AS gateway-build
RUN pnpm --filter @canonry/canonry-mcp-gateway build \
 && pnpm deploy --legacy --filter @canonry/canonry-mcp-gateway --prod /prod/gateway

FROM service AS mcp-gateway
COPY --from=gateway-build --chown=node:node /prod/gateway ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4101

FROM workspace AS build
COPY skills ./skills
# The server needs the JS bundles, worker, skills and SPA. npm alone ships declarations.
RUN pnpm run build:cli:dev && pnpm run build:web \
 && pnpm deploy --legacy --filter @canonry/canonry --prod /prod/app
# Drop dependency source maps and TypeScript declarations before the runtime COPY.
RUN find /prod/app/node_modules -type f \( -name '*.map' -o -name '*.d.ts' \
    -o -name '*.d.mts' -o -name '*.d.cts' \) -delete

# Keep this target last for plain docker build and Dockerfile-based hosts.
FROM node26 AS canonry
ENV NODE_ENV=production
ENV CANONRY_CONFIG_DIR=/data/canonry
ENV CANONRY_INSTALL_METHOD=docker
ENV PORT=4100
WORKDIR /app

RUN mkdir -p "$CANONRY_CONFIG_DIR" && chown node:node "$CANONRY_CONFIG_DIR" \
 && rm -rf /usr/local/lib/node_modules/npm && rm -f /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build /prod/app ./
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/canonry-entrypoint
RUN cd /usr/local/bin && ln -s canonry-entrypoint canonry \
 && ln -s canonry-entrypoint cnry && ln -s canonry-entrypoint canonry-mcp

EXPOSE 4100

# Liveness probe. Deliberately NOT `node -e`: booting a second Node runtime costs
# ~51 MiB RSS and ~106 ms EVERY interval, in EVERY container (measured on a live
# bookworm-slim engine container). bash's /dev/tcp does the same HTTP GET for
# ~1.6 MiB and ~3 ms with no added packages: the slim base ships bash but has no
# curl, wget, or netcat.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${CANONRY_PORT:-${PORT:-4100}} && printf 'GET /health HTTP/1.0\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && head -1 <&3 | grep -q '^HTTP/1\\.[01] 200'"]

ENTRYPOINT ["canonry-entrypoint"]
