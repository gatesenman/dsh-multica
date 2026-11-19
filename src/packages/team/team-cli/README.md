# @deepseek-ai/dsh-team-cli

`dsh-team`, the command line for the dsh team plane. Every command is a thin call to the REST surface
(`/api/team/v1`, see `@deepseek-ai/dsh-team-api`).

**Owner:** workstream **WS-F**; see [PLAN](../../../docs/multica-alignment/PLAN.md).

## Use this package

```sh
dsh-team login --server https://team.example.com --token "$TOKEN"
dsh-team workspace use acme
dsh-team agent create Builder --provider dsh --model deepseek/deepseek-chat --access workspace
dsh-team issue create "Fix the login bug" --assign agent:Builder   # assignment queues a run
dsh-team run list --active
dsh-team run logs <run-id> --follow
dsh-team daemon start                                              # = dsh --profile team-daemon
```

Run `dsh-team --help` / `dsh-team <command> --help` for the full table (snapshotted in
`tests/__snapshots__/help`).

- `--output json` (`-o json`) prints the server JSON verbatim; `run logs --follow -o json` prints NDJSON.
- Server, token, and workspace resolve from flags → `DSH_TEAM_SERVER_URL` / `DSH_TEAM_TOKEN` / `DSH_TEAM_WORKSPACE`
  → the config file (`DSH_TEAM_CONFIG`, else `$DSH_HOME/team-cli.json`, mode 0600). Agents inside runs get the env
  variables and can drive the platform without a login.
- Issues accept keys (`ACME-12`) or ids; agents and squads accept names or ids; assignees are `agent:<name>`,
  `squad:<name>`, `member:<email>`, `me`, `none`, or a bare name (agent → squad → member).
- Exit codes: `0` ok, `1` error, `2` usage, `3` unauthenticated/forbidden, `4` not found.
- `daemon start` runs `dsh --profile team-daemon [-- extra args]` (`--dsh-bin` / `DSH_BIN` override) with
  `DSH_TEAM_SERVER_URL` and `DSH_TEAM_TOKEN` in its environment.

## Known Limitations and Deferred Work

- `login` takes a personal access token; browser/device-code login belongs to WS-A's auth endpoints.
- Projects, labels, inbox, chat, and integrations are reachable over REST but have no CLI verbs yet.
