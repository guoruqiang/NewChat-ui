# 1. 网页
FROM node:24.24.0-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --replace-registry-host=registry.npmmirror.com --no-audit --no-fund
COPY index.html vite.config.ts tsconfig*.json ./
COPY scripts/dev-config.ts scripts/public-config.ts scripts/verify-build.ts scripts/precompress.mjs ./scripts/
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build && node scripts/precompress.mjs dist

# 2. 后端
FROM rust:1.94.1-alpine3.23 AS server
WORKDIR /app/server
RUN apk add --no-cache build-base cmake perl
COPY server/ ./
RUN CARGO_PROFILE_RELEASE_STRIP=symbols cargo build --release --locked

# 3. 运行，只有程序、网页和系统证书
FROM alpine:3.25.1
RUN apk add --no-cache ca-certificates && mkdir /data && chown 1000:1000 /data
WORKDIR /app
COPY --from=server /app/server/target/release/newchat-server /usr/local/bin/
COPY --from=web /app/dist/ ./web/
# 挂载自定义配置的位置与旧版本相同。
RUN mkdir dist && mv web/config.json dist/config.json
USER 1000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD ["newchat-server", "health"]
CMD ["newchat-server"]
