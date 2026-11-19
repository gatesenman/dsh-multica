# 通过命令行操作团队平面

[English](team-cli.md) | 中文

`dsh-team` 是团队 REST API（`/api/team/v1`）的轻量客户端。人在终端中使用它；团队运行中的 Agent 通过 `DSH_TEAM_SERVER_URL` 与 `DSH_TEAM_TOKEN` 环境变量使用它，无需登录。

## 登录

```sh
dsh-team login --server https://team.example.com --token "$TOKEN"
dsh-team workspace list
dsh-team workspace use acme
```

`login` 校验令牌，并把服务器与令牌保存到 `$DSH_HOME/team-cli.json`（权限 0600；`DSH_TEAM_CONFIG` 可覆盖路径）。命令行参数优先于环境变量，环境变量优先于该文件：`--server` / `DSH_TEAM_SERVER_URL`、`--token` / `DSH_TEAM_TOKEN`、`--workspace` / `DSH_TEAM_WORKSPACE`。

## 常用命令

```sh
dsh-team issue create "Fix the login bug" --priority high --assign agent:Builder
dsh-team issue list --status todo,in_progress
dsh-team issue view ACME-12
dsh-team issue comment ACME-12 "Please add a regression test"
dsh-team issue assign ACME-12 squad:Core
dsh-team issue status ACME-12 in_review
dsh-team issue rerun ACME-12
dsh-team run list --active
dsh-team run logs <run-id> --follow
dsh-team run cancel <run-id>
dsh-team run retry <run-id>
```

指派给 Agent 会排入一次运行。Issue 接受键（`ACME-12`）或 id；Agent 与小队接受名称或 id；指派对象可写为 `agent:<name>`、`squad:<name>`、`member:<email>`、`me`、`none` 或直接写名称。

其他命令组：`agent`（list、view、create、set、archive）、`squad`（list、view、create）、`skill`（list、import）、`runtime`（list、view、visibility）、`autopilot`（list、view、create、run、pause、resume、runs、rotate-webhook）与 `workspace`（list、create、use、view、members、invite）。`dsh-team <group> --help` 列出各组命令。

## 机器可读输出

加上 `--output json`（或 `-o json`）会原样输出服务器 JSON；`run logs --follow -o json` 每行输出一个 JSON 对象。错误以 `{"error":{"code","status","message"}}` 写入 stderr。退出码：`0` 成功、`1` 错误、`2` 用法错误、`3` 未认证或无权限、`4` 未找到。

## 运行运行时 daemon

```sh
dsh-team daemon start
```

该命令以服务器与令牌作为环境变量运行 `dsh --profile team-daemon`。`--` 之后的参数传给 `dsh`；`--dsh-bin` 或 `DSH_BIN` 指定可执行文件，`--dry-run` 只打印命令而不执行。
