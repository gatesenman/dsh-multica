# 自托管 dsh 团队服务器

[English](team-self-hosting.md) | 中文

`team` profile（`dsh --profile team`）提供团队平面：Issue 看板、作为队友的 Agent、运行队列，以及 `/api/team/v1` 下的 REST + SSE API。本文介绍如何在 Docker Compose 或 Kubernetes 中以持久化存储、TLS 前置的方式运行它。所有文件位于 `deploy/team/`。

## 运行的组件

- **team**：由 `deploy/team/Dockerfile` 构建的镜像（多阶段：构建阶段执行 `pnpm install` 与 `pnpm run build`，运行阶段为精简的 Node 22）。它以容器地址的 3080 端口运行 `dsh --profile team`。dsh 主目录（`DSH_HOME=/data/dsh`，含 sqlite 数据库、会话与 profile）位于 `/data` 卷。
- **tls**：Caddy 终结 TLS 并代理到 `team:3080`，`/api/team/v1/events` 不经缓冲直接流式转发。`DSH_TEAM_DOMAIN=localhost` 使用 Caddy 内置 CA；公网域名会自动获取 ACME 证书。
- **daemon**（可选，Compose profile `daemon`）：同一镜像运行 `dsh --profile team-daemon`，作为领取并执行运行的运行时机器。

dsh 拒绝通配绑定地址，因此入口脚本绑定容器自身地址（`DSH_BIND_HOST`，默认取 `hostname -i` 的第一个地址；Helm chart 传入 Pod IP）。

## Docker Compose 冒烟测试

在仓库根目录执行：

```sh
docker compose -f deploy/team/docker-compose.yml up -d --build
docker compose -f deploy/team/docker-compose.yml ps        # team becomes "healthy"
curl -fsSk https://localhost/api/team/v1/health
```

健康检查路由无需凭据，返回：

```json
{"ok":true,"contractsVersion":1,"services":{"teamAuth":true,"teamWorkspaces":true,"teamBoard":true}}
```

`services` 列出服务器提供的每个团队服务；缺少某个提供者只会让它自己的路由返回 `503 unavailable`。不经 Caddy 时，容器健康检查在容器内执行同样的探测：`docker compose -f deploy/team/docker-compose.yml exec team dsh-team-entrypoint healthcheck`。

使用 `docker compose -f deploy/team/docker-compose.yml down` 停止；只有在需要删除数据卷时才加 `-v`。

## 配置

| 变量 | 位置 | 含义 |
| --- | --- | --- |
| `DSH_TEAM_DOMAIN` | Compose | 公网主机名，同时作为服务器的公开 URL 与可信主机。默认 `localhost`。 |
| `DSH_PUBLIC_URL` | team | 服务器对外公布的 URL。 |
| `DSH_TRUSTED_HOSTS` | team | 浏览器信任栅栏接受的授权方，逗号分隔。 |
| `DSH_TLS_CERT`、`DSH_TLS_KEY` | team | 直接提供 HTTPS，而非置于代理之后。 |
| `DSH_TEAM_SERVER_URL`、`DSH_TEAM_TOKEN` | daemon | daemon 连接的服务器及其认证令牌。 |
| `DEEPSEEK_API_KEY` | daemon | 内置 daemon 执行运行时使用的模型凭据。 |

使用 `DSH_TEAM_TOKEN=<token> docker compose -f deploy/team/docker-compose.yml --profile daemon up -d` 启动可选的 daemon。

## 使用 Helm 部署到 Kubernetes

```sh
docker build -f deploy/team/Dockerfile -t registry.example.com/dsh-team:0.2.1 .
docker push registry.example.com/dsh-team:0.2.1
helm install team deploy/team/helm/dsh-team \
  --set image.repository=registry.example.com/dsh-team --set image.tag=0.2.1 \
  --set host=team.example.com --set ingress.tls.secretName=team-example-com-tls
curl -fsS https://team.example.com/api/team/v1/health
```

该 chart 创建一个 Deployment（单副本、`Recreate` 策略，因为 dsh 主目录只有一个写入者）、卸载时保留的 PersistentVolumeClaim、ClusterIP Service、带有适配 SSE 的 nginx 注解的 TLS Ingress，以及存放模型密钥等环境变量的 Secret（`secret.env`）。探针调用 `/api/team/v1/health`。设置 `daemon.enabled=true` 与 `daemon.token` 可额外创建运行时 StatefulSet。

## 运维

- **备份**：备份 `/data` 卷（Compose 卷 `dsh-team_team-data` 或 PVC）。为得到一致的 sqlite 副本，请先停止服务器。
- **CLI**：使用 `dsh-team login --server https://<host> --token <token>` 将 `dsh-team` 指向服务器；参见[团队 CLI](team-cli.zh.md)。
- **升级**：重新构建镜像并重建容器或滚动更新 Deployment；数据卷会被复用。
