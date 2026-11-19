# @deepseek-ai/dsh-team-agents

Agent definitions, squads, and the workspace skill store (`ctx.teamAgents`).

Owner: workstream **WS-B**. See the [PLAN](../../../docs/multica-alignment/PLAN.md).

## Use this package

The default export, `TeamAgentDirectoryService`, implements the contract `TeamAgentDirectory` (including `refreshSkill`, added in contracts v2). It injects `storageDomain` and `teamAccess`, and it reads `teamWorkspaces` (membership) and `teamRuns` (archive cancellation) through `ctx.get`.

- **Agents:** `createAgent`, `updateAgent`, and `setArchived`. Every write is validated against the contract `AgentDefinition` schema. Agent names are unique per workspace among non-archived agents, case-insensitively. Patches cannot change `id`, `workspaceId`, `ownerId`, `createdAt`, or `archived`. Edits need `teamAccess.canEditAgent`. **Archiving cancels every unfinished run** of the agent through `ctx.teamRuns.cancel`. Because the archive is stored first, the queue also refuses new enqueues for that agent.
- **Squads:** a leader agent plus agent and human members. The leader must be an active agent in the same workspace and is never listed as a member. Duplicate members are rejected. The squad's creator and workspace owners/admins can edit or archive it.
- **Skills:** `upsertSkill` (names unique per workspace) and `importSkill`:
  - **Archives:** `.skill` or `.zip`. The shallowest `SKILL.md` marks the skill root. `__MACOSX` files are skipped and unsafe paths are rejected. Non-UTF-8 files are stored base64 under a `.b64` key.
  - **URLs:** GitHub `tree`/`blob`/repo links (downloaded through `codeload.github.com`), `skills.sh/<owner>/<repo>/<skill>`, `…/SKILL.md`, and `…/*.zip|*.skill`.
  - **Upsert by name:** importing a skill whose name already exists replaces it in place.
  - **Refresh:** `refreshSkill` re-downloads a URL-sourced skill and keeps its id and name.
  - **Delete:** `deleteSkill` also removes the skill from every agent's `skillIds`.

Only workspace members (user principals) can create or modify agents, squads, and skills. Agent-run principals are refused.

Storage: domain `team_agents` (tables `agents`, `squads`, `skills`) via `ctx.storageDomain`. Events: `team/agent-changed` and `team/squad-changed`, emitted after the write.

## Model Experience

### Agent directory

#### What the model sees

Nothing directly. Agent instructions and skill names reach a run's prompt only through `team-dispatch`'s assignment renderer.

#### Token effect

Zero from this package.

#### KV Cache effect

Independent: no request prefix is touched here.

## Known Limitations and Deferred Work

- URL import holds the whole download in memory. Archives are capped at 16 MiB and the unpacked skill at 8 MiB / 500 files.
- Front-matter parsing reads only flat `key: value` scalars.
- `runtime-copy` skill sources are stored but never imported here. Copying a skill from a runtime machine needs the daemon (WS-C).
