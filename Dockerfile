FROM node:24.24.0-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --replace-registry-host=registry.npmmirror.com --no-audit --no-fund

COPY index.html vite.config.ts tsconfig*.json ./
COPY scripts/dev-config.ts scripts/public-config.ts scripts/verify-build.ts ./scripts/
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build

FROM node:24.24.0-alpine
WORKDIR /app
RUN npm install --global serve@14.2.8 --no-audit --no-fund
ENV NO_UPDATE_CHECK=1

# Keep the existing read-only config mount. Only the generated copy is writable.
COPY --from=build /app/dist/ ./web/
RUN mkdir dist && mv web/config.json dist/config.json \
    && touch web/config.json && chown node:node web/config.json \
    && printf '%s\n' '<!doctype html><title>404</title><h1>404</h1>' > web/404.html
COPY scripts/public-config.ts scripts/public-env.ts scripts/image-relay.ts ./scripts/
COPY src/config/site.ts ./src/config/
COPY src/features/auth/parse-hash.ts ./src/features/auth/
COPY deploy/serve-config.mjs deploy/start.mjs ./deploy/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/config.json').then(r => { if (!r.ok) process.exit(1); return r.json() }).catch(() => process.exit(1))"
CMD ["sh", "-c", "node deploy/serve-config.mjs && if [ -f /tmp/relay.json ]; then exec node deploy/start.mjs; else exec serve web -l 3000 -c /tmp/serve.json --no-port-switching --no-request-logging; fi"]
