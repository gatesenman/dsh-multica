# Self-host the dsh team server

English | [中文](team-self-hosting.zh.md)

The `team` profile (`dsh --profile team`) serves the team plane: the issue board, agents as teammates, the run queue, and the REST + SSE API under `/api/team/v1`. This guide runs it in Docker Compose or Kubernetes with persistent storage behind TLS. All files live in `deploy/team/`.

## What runs

- **team**: the image built from `deploy/team/Dockerfile` (multi-stage: `pnpm install` and `pnpm run build` in a build stage, a slim Node 22 runtime stage). It runs `dsh --profile team` bound to the container address on port 3080. The dsh home (`DSH_HOME=/data/dsh`, sqlite databases, sessions, profile) is on the `/data` volume.
- **tls**: Caddy terminates TLS and proxies to `team:3080`, streaming `/api/team/v1/events` unbuffered. `DSH_TEAM_DOMAIN=localhost` uses Caddy's internal CA; a public domain gets an ACME certificate.
- **daemon** (optional, Compose profile `daemon`): the same image running `dsh --profile team-daemon`, a runtime machine that claims and executes runs.

dsh rejects wildcard bind addresses, so the entrypoint binds the container's own address (`DSH_BIND_HOST`, default: the first address of `hostname -i`; the Helm chart passes the pod IP).

## Docker Compose smoke test

From the repository root:

```sh
docker compose -f deploy/team/docker-compose.yml up -d --build
docker compose -f deploy/team/docker-compose.yml ps        # team becomes "healthy"
curl -fsSk https://localhost/api/team/v1/health
```

The health route needs no credentials and answers:

```json
{"ok":true,"contractsVersion":1,"services":{"teamAuth":true,"teamWorkspaces":true,"teamBoard":true}}
```

`services` lists every team service the server provides; a missing provider makes only its own routes answer `503 unavailable`. Without Caddy, the container healthcheck runs the same probe in the container: `docker compose -f deploy/team/docker-compose.yml exec team dsh-team-entrypoint healthcheck`.

Stop with `docker compose -f deploy/team/docker-compose.yml down`; add `-v` only when you want to delete the data volumes.

## Settings

| Variable | Where | Meaning |
| --- | --- | --- |
| `DSH_TEAM_DOMAIN` | Compose | Public host name; also the server's public URL and trusted host. Default `localhost`. |
| `DSH_PUBLIC_URL` | team | URL the server advertises. |
| `DSH_TRUSTED_HOSTS` | team | Comma-separated authorities the browser trust fence accepts. |
| `DSH_TLS_CERT`, `DSH_TLS_KEY` | team | Serve HTTPS directly instead of behind a proxy. |
| `DSH_TEAM_SERVER_URL`, `DSH_TEAM_TOKEN` | daemon | Server the daemon connects to and the token it authenticates with. |
| `DEEPSEEK_API_KEY` | daemon | Model credentials for runs the bundled daemon executes. |

Start the optional daemon with `DSH_TEAM_TOKEN=<token> docker compose -f deploy/team/docker-compose.yml --profile daemon up -d`.

## Kubernetes with Helm

```sh
docker build -f deploy/team/Dockerfile -t registry.example.com/dsh-team:0.2.1 .
docker push registry.example.com/dsh-team:0.2.1
helm install team deploy/team/helm/dsh-team \
  --set image.repository=registry.example.com/dsh-team --set image.tag=0.2.1 \
  --set host=team.example.com --set ingress.tls.secretName=team-example-com-tls
curl -fsS https://team.example.com/api/team/v1/health
```

The chart creates one Deployment (one replica, `Recreate` strategy, because the dsh home has a single writer), a PersistentVolumeClaim kept on uninstall, a ClusterIP Service, a TLS Ingress with SSE-friendly nginx annotations, and a Secret for environment values such as model keys (`secret.env`). Probes call `/api/team/v1/health`. Set `daemon.enabled=true` and `daemon.token` to add a runtime StatefulSet.

## Operate

- **Backups**: back up the `/data` volume (Compose volume `dsh-team_team-data`, or the PVC). Stop the server first for a consistent sqlite copy.
- **CLI**: point `dsh-team` at the server with `dsh-team login --server https://<host> --token <token>`; see [the team CLI](team-cli.md).
- **Upgrades**: rebuild the image and recreate the container or roll the Deployment; the data volume is reused.
