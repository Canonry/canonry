# Use the public ECR mirror of Docker Official Images to avoid Docker Hub
# auth/rate-limit failures on GitHub-hosted runners.
FROM public.ecr.aws/docker/library/node:26.12.1-bookworm-slim@sha256:1e96b01216cab31612cd1f9480e83413472dee8686d423cb4c1ec62bf8a26e9e AS build

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN npm install --global pnpm@12.14.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY skills ./skills

RUN pnpm install --frozen-lockfile
# Canonry's own Google app, when the release job passes it. Both are optional.
RUN --mount=type=secret,id=google_app_client_id \
  --mount=type=secret,id=google_app_client_secret \
  CANONRY_GOOGLE_APP_CLIENT_ID="$(cat /run/secrets/google_app_client_id 2>/dev/null || true)" \
  CANONRY_GOOGLE_APP_CLIENT_SECRET="$(cat /run/secrets/google_app_client_secret 2>/dev/null || true)" \
  pnpm --filter @canonry/canonry build
RUN pnpm deploy --legacy --filter @canonry/canonry --prod /prod/app

FROM public.ecr.aws/docker/library/node:26.12.1-bookworm-slim@sha256:1e96b01216cab31612cd1f9480e83413472dee8686d423cb4c1ec62bf8a26e9e

ENV NODE_ENV=production
ENV CANONRY_CONFIG_DIR=/data/canonry
# Upgrade notices tell agents to move the image, not `npm install -g` inside it.
ENV CANONRY_INSTALL_METHOD=docker
ENV PORT=4100

WORKDIR /app

COPY --from=build /prod/app ./
COPY docker/entrypoint.sh /usr/local/bin/canonry-entrypoint

RUN chmod +x /usr/local/bin/canonry-entrypoint \
  && rm -rf /usr/local/lib/node_modules/npm \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx

EXPOSE 4100

# Liveness probe. Deliberately NOT `node -e`: booting a second Node runtime costs
# ~51 MiB RSS and ~106 ms EVERY interval, in EVERY container (measured on a live
# bookworm-slim engine container). bash's /dev/tcp does the same HTTP GET for
# ~1.6 MiB and ~3 ms with no added packages: the slim base ships bash but has no
# curl, wget, or netcat.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${CANONRY_PORT:-${PORT:-4100}} && printf 'GET /health HTTP/1.0\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && head -1 <&3 | grep -q '^HTTP/1\\.[01] 200'"]

ENTRYPOINT ["canonry-entrypoint"]
