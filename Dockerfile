FROM node:26-trixie-slim AS frontend-build
ARG SYNKBAN_VERSION=dev
ENV SYNKBAN_VERSION=${SYNKBAN_VERSION}
WORKDIR /app/frontend
# Node ≥ 25 no longer bundles corepack.
RUN npm install -g pnpm@12.28.0
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm run build

FROM rust:1.100.1-trixie AS backend-build
ARG SYNKBAN_VERSION=dev
ENV SYNKBAN_VERSION=${SYNKBAN_VERSION}
WORKDIR /app/backend
COPY backend/Cargo.toml backend/Cargo.lock* ./
COPY backend/src ./src
COPY backend/fonts ./fonts
COPY backend/build.rs ./build.rs
COPY --from=frontend-build /app/frontend/src/editor/schema.json /app/frontend/src/editor/schema.json
COPY --from=frontend-build /app/frontend/src/assets/synkban-icons.ttf /app/frontend/src/assets/synkban-icons.ttf
COPY --from=frontend-build /app/frontend/dist ./static
RUN cargo build --release

# The binary alone. CI replaces this stage with release.yml's static musl build
# (`--build-context synkban-bin=<dir with synkban>`), so the stages above never run there.
FROM scratch AS synkban-bin
COPY --from=backend-build /app/backend/target/release/synkban /synkban

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# --chmod: CI artifacts lose the executable bit.
COPY --from=synkban-bin --chmod=755 /synkban ./synkban
COPY LICENSE THIRD-PARTY-NOTICES.md ./
COPY backend/fonts/licenses ./licenses

RUN useradd -r -u 10001 app && mkdir -p /app/data /app/config && chown -R app /app
USER app

ENV DATA_DIR="/app/data"
ENV SYNKBAN_CONFIG_DIR="/app/config"
ENV HOST="0.0.0.0"
ENV PORT="8080"
EXPOSE 8080

VOLUME ["/app/data"]

ENTRYPOINT ["./synkban"]
