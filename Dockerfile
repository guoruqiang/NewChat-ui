FROM node:24.24.0-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --replace-registry-host=registry.npmmirror.com --no-audit --no-fund

COPY index.html vite.config.ts tsconfig*.json ./
COPY scripts/ ./scripts/
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build

FROM node:24.24.0-alpine
WORKDIR /app
RUN npm install --global serve@14.2.8 --no-audit --no-fund
ENV NO_UPDATE_CHECK=1
COPY --from=build /app/dist/ ./dist/
COPY deploy/serve-config.mjs ./
USER node
EXPOSE 3000
CMD ["sh", "-c", "node serve-config.mjs && exec serve dist -l 3000 -c /tmp/serve.json --no-port-switching --no-request-logging"]
