# @deepseek-ai/dsh-team-board

The team-plane work graph (`ctx.teamBoard`): issues, projects, labels, threaded comments, the activity timeline, subscriptions, and the member-only inbox over the `team_board` storage domain.

**Owner:** workstream **WS-A**; see [PLAN](../../../docs/multica-alignment/PLAN.md). Implements `TeamBoardService` from `@deepseek-ai/dsh-team-contracts`.

## Use this package

Default export is the `TeamBoard` Service; it injects `storageDomain` and `teamWorkspaces` and optionally reads `teamAgents` and `teamAccess`.

```yaml
- id: team-board
  name: '@deepseek-ai/dsh-team-board'
```

### Behavior

- **One mutation lane.** Every write runs on one serial queue, becomes durable, and only then emits its `team/*` events (`issue-created/updated/deleted`, `comment-created`, `activity`, `inbox-item`) in write order. A rejected write emits nothing.
- **Access in the operation.** Workspace members (any role) and run tokens of that workspace may write (agents are recorded as `{ kind: 'agent', agentId, runId }`); daemons and outsiders get `forbidden`. Assigning an agent checks `ctx.teamAccess.canRunAgent` when the agent directory is composed — an admin cannot assign an owner-only agent. Deleting an issue needs its creator, an owner, or an admin.
- **Numbering.** `number` is per workspace and monotonic: the counter is written before the issue, so a crash leaves a gap, never a duplicate. Keys render as `${issuePrefix}-${number}` with the workspace's current prefix (`getIssueByKey`).
- **CAS and positions.** Each stored issue carries a `revision`; `updateIssue(…, { expectedRevision })` and `moveIssue` reject stale writes with `conflict`. Board order uses fractional base-62 keys (`keyBetween`), so a move rewrites one record. A status change without an explicit position appends to the target column.
- **Sub-issues** reject cycles and cross-workspace parents; deleting a parent detaches its children.
- **Projects** validate resources (`git` / `local-directory`) and expose `projectProgress` (done ÷ non-cancelled).
- **Comments** store `parseMentions(body)` in `mentions` (fenced code ignored, plain `@name` inert), flag `/note` as `isNote`, and accept replies only to comments on the same issue.
- **Subscriptions.** Creator, member assignee, commenters, and members newly mentioned in the description auto-subscribe. An explicit subscribe/unsubscribe is never overridden by automatic rules; direct mentions still notify after unsubscribing.
- **Inbox (members only).** Agents never receive items, and the actor is never notified of their own change. Items merge per (member, issue): later events update the one open entry (latest reason and summary, unread again, `reasons` accumulated). `@all` notifies members only. Sub-issue status changes also notify parent subscribers. A failed run (`team/run-changed` → `failed`) notifies subscribers with `agent_run_failed`; when the issue enters a hand-back status (`in_review`, `done`, `cancelled` — not `blocked`) open failure-only entries archive automatically.

## Model Experience

### Work graph

#### What the model sees

Nothing directly. The board registers no tools or prompts; dispatch (WS-B) renders board content into run prompts through its own documented surface.

#### Token effect

Zero from this package.

#### KV Cache effect

Independent.

## Known Limitations and Deferred Work

- `moveIssue`, labels CRUD, `projectProgress`, `listSubIssues`, `subscribers`, `revisionOf`, and the `expectedRevision` option are part of `TeamBoardService` since contracts v2. The stored `revision` and inbox `reasons`/`mergedCount` are not on the contract records yet.
- Queries scan in-memory tables (no secondary indexes in storage-domain); cursors are offsets.
- Custom statuses, comment editing/reactions, and per-member notification preferences are not implemented.
