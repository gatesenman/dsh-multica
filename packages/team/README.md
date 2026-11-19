# team/ — the team plane

The `team/` group adds a multi-user collaboration layer to dsh: workspaces, members and roles, an issue
board where AI agents are assignees, agents as teammates, squads, a durable run queue claimed by daemon
runtimes, autopilots, Git-host and IM integrations, and the REST/CLI surfaces. The feature set is modeled
on Multica (clean-room; no Multica code). The design, gap matrix, and workstream ownership are in
[docs/multica-alignment/PLAN.md](../../docs/multica-alignment/PLAN.md).

| Package | Role | ctx key | Owner |
|---|---|---|---|
| `team-contracts` | Shared ids, schemas, daemon protocol, events, Service Definitions | — | integrator |
| `team-auth` | Users, tokens, workspaces, roles, Access policy | `teamAuth`, `teamWorkspaces`, `teamAccess` | WS-A |
| `team-board` | Issues, projects, comments, activity, inbox | `teamBoard` | WS-A |
| `team-agents` | Agents, squads, skills | `teamAgents` | WS-B |
| `team-runs` | Durable run queue and state machine | `teamRuns` | WS-B |
| `team-dispatch` | Triggers, squad routing, prompts, write-back, chat | `teamDispatch`, `teamChat` | WS-B |
| `team-runtime` | Host runtime registry and daemon gateway | `teamRuntimes` | WS-C |
| `team-daemon` | Daemon client and backend registry | `teamBackends` | WS-C |
| `team-backend-dsh` | dsh in-process execution backend | — | WS-C |
| `team-backend-cli` | External agent CLI backends | — | WS-C |
| `team-autopilot` | Schedules and webhooks | `teamAutopilots` | WS-D |
| `team-vcs`, `team-vcs-{github,gitlab,gitea}` | PR linking, CI, mergeability | `teamVcs` | WS-D |
| `team-channels`, `team-channel-{slack,lark,dingtalk,wecom,telegram}` | IM channels | `teamChannels` | WS-E |
| `team-api`, `team-cli` | REST/SSE API and `dsh-team` CLI | — | WS-F |

Profiles: `dsh --profile team` (base + web-app + `dsh-team-app`) and `dsh --profile team-daemon`
(base + `dsh-team-daemon-app`).
