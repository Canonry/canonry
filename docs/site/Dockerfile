FROM node:26.12.1-bookworm-slim AS build
WORKDIR /src
RUN npm install --global pnpm@12.14.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY skills ./skills
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY docs ./docs
WORKDIR /src/docs/site
RUN npm ci --ignore-scripts && npm test

FROM node:26.12.1-bookworm-slim
WORKDIR /app
COPY --from=build /src/docs/site/dist ./dist
COPY --from=build /src/docs/site/serve.mjs ./
USER node
EXPOSE 8080
CMD ["node","serve.mjs"]
