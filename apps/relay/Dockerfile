FROM node:24-slim AS base
WORKDIR /app
ARG NPM_REGISTRY=https://registry.npmjs.org

FROM base AS deps
RUN npm install -g pnpm@12.14.0 --registry="${NPM_REGISTRY}"
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .pnpmfile.cjs ./
COPY patches ./patches
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY apps/relay/package.json apps/relay/package.json

RUN pnpm install --prod --filter t4-relay... --frozen-lockfile --ignore-scripts --registry="${NPM_REGISTRY}"

FROM base AS runtime
ENV NODE_ENV=production
ENV T4_RELAY_HOST=0.0.0.0
ENV T4_RELAY_PORT=8787
ENV T4_RELAY_DATA_DIR=/data

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=deps /app/apps/relay/node_modules ./apps/relay/node_modules
COPY packages/contracts ./packages/contracts
COPY packages/shared ./packages/shared
COPY apps/relay ./apps/relay

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.T4_RELAY_PORT || 8787) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/relay/src/bin.ts", "serve"]
