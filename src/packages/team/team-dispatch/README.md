# @deepseek-ai/dsh-team-dispatch

Trigger routing, prompt rendering, write-back (`ctx.teamDispatch`), and private agent chat (`ctx.teamChat`).

Owner: workstream **WS-B**. See the [PLAN](../../../docs/multica-alignment/PLAN.md).

## Use this package

This is a function plugin (named `name`/`inject`/`Config`/`apply`). It mounts two services:

- `TeamChat` (`teamChat`) injects `storageDomain`, `teamAgents`, `teamRuns`, and `teamAccess`.
- `TeamDispatcherService` (`teamDispatch`) injects `storageDomain`, `teamAgents`, `teamRuns`, `teamBoard`, `teamAccess`, `teamAuth`, and `teamChat`. It optionally reads `teamWorkspaces` and `teamAutopilots`.

### Triggers

- **Assignment:** `team/issue-created` / `team/issue-updated` enqueue a run when an agent or squad becomes the assignee, or when an assigned issue leaves `backlog`. Nothing runs in `backlog`, `done`, or `cancelled`. For a squad, only the leader runs, with a `squad-leader` trigger.
- **Comments** (`planCommentTriggers`, shared with `previewCommentTriggers`):
  1. `/note` triggers nothing.
  2. `mention://agent/…` runs that agent. `mention://squad/…` runs the squad's leader.
  3. `@all` never runs agents and suppresses the implicit routes below.
  4. A member's reply under an agent-authored comment routes back to that agent.
  5. Otherwise, a squad issue re-runs its leader for any comment the leader did not write (a member update without a mention re-runs the leader). An agent-assigned issue runs its assignee for member comments. Implicit routes are off in `backlog`.
  6. Self-loop guard: an agent's own comment never triggers that agent.
- **Access:** each trigger is checked with `teamAccess.canRunAgent` for the acting principal. A comment's author acts as a user, or as an agent-run principal when an agent wrote it. Archived agents never run.

### Assignments

`buildAssignment(run, runtime)` renders:

- **System prompt:** agent instructions, workspace context, installed skills, and, when the agent leads the run's squad, the system-managed squad protocol. The protocol includes a roster of exact mention links rendered with `renderMention` and the squad instructions.
- **User prompt:** issue key/title/status/description, project and resources, and the comments, with the trigger's comments marked `[new]`. For chat runs, the visible transcript instead.
- **Workdir hint:** reuse the run's workdir, else a local project directory on the runtime's machine, else a git resource, else fresh.
- **Run token:** from `teamAuth.issueRunToken`.

### Write-back

Write-back runs on `team/run-changed`. It is idempotent per run, backed by the durable ledger in domain `team_dispatch`.

- **Running:** a `todo` issue moves to `in_progress` when its run starts.
- **Completed:**
  - The agent comments its summary, threaded under the triggering comment for mention and reply runs.
  - The issue moves `todo|in_progress → in_review` when no other run is active, the summary delegates to nobody, and (on squad issues) the run was the leader's.
  - Chat runs append the agent's reply to the chat.
- **Final failure:** records `agent_run_failed` activity, and posts a system notice in chat.
- **Autopilot:** nothing to write; team-autopilot records the outcome itself from `team/run-changed`. The prompt reads the runbook through `teamAutopilots.triggerContext`.

### Chat

Chats are private to their owner, and Access is re-checked on every `send`. Each message creates exactly one `chat` run, kept on the last runtime that served the chat. `clearContext` moves `contextStartIndex` so earlier messages never reach the prompt. History is kept. Storage: domain `team_chat`.

## Model Experience

### Run prompts

#### What the model sees

The rendered `prompt.system` and `prompt.user` of each `RunAssignment`: agent instructions, workspace context, skill names and descriptions, the optional squad protocol and roster, and the issue, project, and comment transcript (at most 100 comments, each clipped to 8000 characters) or the chat transcript after the last `/clear` (at most 200 messages, each clipped to 16000 characters).

#### Token effect

The cost is proportional to the issue thread or chat history, bounded by the limits above (`PROMPT_LIMITS`).

#### KV Cache effect

The system prompt is stable per agent, workspace, and squad. The user prompt changes per run. Comment and message order is chronological, so consecutive runs on one thread share a prefix up to the newest entries.

## Known Limitations and Deferred Work

- `appendReply`/`visibleMessages` are part of `TeamChatService` since contracts v2. Autopilot outcomes are derived by team-autopilot from `team/run-changed` (WS-D-4), so write-back no longer calls into the autopilot service.
- Agent-authored triggers depend on how WS-A's `canRunAgent` treats agent-run principals. The fakes allow same-workspace agent runs.
- Reassigning an issue does not cancel the previous assignee's queued run.
- `serverUrl` is static config. Deriving it from the web server's public URL is left to integration.
