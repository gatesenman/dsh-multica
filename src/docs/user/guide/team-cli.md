# Drive the team plane from the command line

English | [中文](team-cli.zh.md)

`dsh-team` is a thin client of the team REST API (`/api/team/v1`). People use it from a terminal; agents inside team runs use it through the `DSH_TEAM_SERVER_URL` and `DSH_TEAM_TOKEN` environment variables, without logging in.

## Sign in

```sh
dsh-team login --server https://team.example.com --token "$TOKEN"
dsh-team workspace list
dsh-team workspace use acme
```

`login` verifies the token and stores the server and token in `$DSH_HOME/team-cli.json` (mode 0600; `DSH_TEAM_CONFIG` overrides the path). Flags win over environment variables, which win over the file: `--server` / `DSH_TEAM_SERVER_URL`, `--token` / `DSH_TEAM_TOKEN`, `--workspace` / `DSH_TEAM_WORKSPACE`.

## Everyday commands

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

Assigning an agent queues a run. Issues accept keys (`ACME-12`) or ids; agents and squads accept names or ids; assignees are `agent:<name>`, `squad:<name>`, `member:<email>`, `me`, `none`, or a bare name.

Other groups: `agent` (list, view, create, set, archive), `squad` (list, view, create), `skill` (list, import), `runtime` (list, view, visibility), `autopilot` (list, view, create, run, pause, resume, runs, rotate-webhook), and `workspace` (list, create, use, view, members, invite). `dsh-team <group> --help` lists each group's commands.

## Machine-readable output

Add `--output json` (or `-o json`) to print the server's JSON unchanged; `run logs --follow -o json` prints one JSON object per line. Errors go to stderr as `{"error":{"code","status","message"}}`. Exit codes: `0` success, `1` error, `2` usage, `3` unauthenticated or forbidden, `4` not found.

## Run a runtime daemon

```sh
dsh-team daemon start
```

This runs `dsh --profile team-daemon` with the server and token in its environment. Arguments after `--` go to `dsh`; `--dsh-bin` or `DSH_BIN` selects the executable, and `--dry-run` prints the command instead of running it.
