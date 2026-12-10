FROM node:24.16.0-bookworm-slim
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev --prefer-offline --no-audit --no-fund

COPY tsconfig.json ./
COPY apps/api/src apps/api/src
COPY apps/worker/src apps/worker/src
COPY packages/shared/src packages/shared/src
COPY scripts/demo-fixtures.ts scripts/build-portfolio.mjs scripts/start-portfolio.mjs scripts/
COPY docs/leadforge/fixtures/demo-workspace.json docs/leadforge/fixtures/demo-agency-services.md docs/leadforge/fixtures/

RUN node scripts/build-portfolio.mjs

ENV NODE_ENV=production
USER node
CMD ["node", "--enable-source-maps", "dist/portfolio/api.mjs"]
