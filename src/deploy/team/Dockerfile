# syntax=docker/dockerfile:1.7
#
# dsh team server image: `dsh --profile team` (REST + SSE under /api/team/v1, the
# team web UI, and the team-plane services) with the dsh home on a volume.
#
# Build from the repository root:
#   docker build -f deploy/team/Dockerfile -t dsh-team .
# The adjacent Dockerfile.dockerignore keeps node_modules, build products, and VCS
# data out of the context.
#
# The process speaks plain HTTP on the container interface; terminate TLS in front
# of it (docker-compose.yml ships Caddy; the Helm chart uses an Ingress), or pass
# DSH_TLS_CERT / DSH_TLS_KEY to serve HTTPS directly.

ARG NODE_VERSION=22.20.0

# ── build: install the workspace and run the repository build once ──────────────
FROM node:${NODE_VERSION}-bookworm AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    HUSKY=0 \
    LEFTHOOK=0
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable
WORKDIR /src
# The whole workspace: pnpm resolves workspace:* links across every package.
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile
RUN pnpm run build
# Drop dev-only weight that the runtime never reads.
RUN rm -rf .git apps/desktop apps/web/tests docs/**/*.png \
 && find . -name '*.tsbuildinfo' -delete

# ── runtime ────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates tini curl \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 dsh \
 && useradd --system --uid 10001 --gid dsh --home-dir /data --shell /usr/sbin/nologin dsh \
 && mkdir -p /data/dsh && chown -R dsh:dsh /data
COPY --from=build --chown=root:root /src /app
COPY --chmod=0755 deploy/team/docker-entrypoint.sh /usr/local/bin/dsh-team-entrypoint
ENV NODE_ENV=production \
    DSH_HOME=/data/dsh \
    DSH_PORT=3080 \
    PATH=/app/node_modules/.bin:$PATH
WORKDIR /data
USER dsh
VOLUME ["/data"]
EXPOSE 3080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["/usr/local/bin/dsh-team-entrypoint", "healthcheck"]
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/dsh-team-entrypoint"]
CMD ["server"]
