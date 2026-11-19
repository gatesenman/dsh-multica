#!/bin/sh
# Entrypoint of the dsh team image.
#
#   server       (default) dsh --profile team, bound to the container interface
#   daemon       dsh --profile team-daemon, connecting to DSH_TEAM_SERVER_URL with DSH_TEAM_TOKEN
#   healthcheck  exit 0 when GET /api/team/v1/health answers 200
#   *            any other command runs as-is (e.g. `dsh-team issue list`)
#
# dsh rejects wildcard bind addresses, so the server binds the container's own
# address (DSH_BIND_HOST, default: the first address of `hostname -i`).
set -eu

DSH_BIN="node /app/apps/cli/lib/bin.js"
PORT="${DSH_PORT:-3080}"
bind_host() {
  if [ -n "${DSH_BIND_HOST:-}" ]; then echo "$DSH_BIND_HOST"; return; fi
  hostname -i | awk '{print $1}'
}
scheme() {
  if [ -n "${DSH_TLS_CERT:-}" ]; then echo https; else echo http; fi
}

cmd="${1:-server}"
case "$cmd" in
  server)
    shift || true
    host="$(bind_host)"
    set -- --profile team --host "$host" --port "$PORT" --no-open "$@"
    if [ -n "${DSH_PUBLIC_URL:-}" ]; then set -- "$@" --public-url "$DSH_PUBLIC_URL"; fi
    # Comma/space separated authorities accepted by the browser /api trust fence.
    for authority in $(echo "${DSH_TRUSTED_HOSTS:-}" | tr ',' ' '); do set -- "$@" --trusted-host "$authority"; done
    if [ -n "${DSH_TLS_CERT:-}" ] || [ -n "${DSH_TLS_KEY:-}" ]; then
      set -- "$@" --tls-cert "${DSH_TLS_CERT:?DSH_TLS_KEY needs DSH_TLS_CERT}" --tls-key "${DSH_TLS_KEY:?DSH_TLS_CERT needs DSH_TLS_KEY}"
    fi
    echo "dsh-team: serving $(scheme)://$host:$PORT (DSH_HOME=$DSH_HOME)" >&2
    # shellcheck disable=SC2086
    exec $DSH_BIN "$@"
    ;;
  daemon)
    shift || true
    : "${DSH_TEAM_SERVER_URL:?daemon needs DSH_TEAM_SERVER_URL}"
    # shellcheck disable=SC2086
    exec $DSH_BIN --profile team-daemon "$@"
    ;;
  healthcheck)
    exec curl --fail --silent --show-error --max-time 4 --insecure \
      "$(scheme)://$(bind_host):$PORT/api/team/v1/health" -o /dev/null
    ;;
  dsh-team)
    shift
    exec node /app/packages/team/team-cli/bin.js "$@"
    ;;
  *)
    exec "$@"
    ;;
esac
