# Contract change requests

`packages/team/team-contracts` is owned by the integrator. Workstreams must not edit it directly.
To request a change, append an entry under your workstream heading with: the motivation, the exact
proposed type/schema/interface diff, and which other workstreams it affects. Meanwhile, code against
a local extension type in your own package.

Append-only. Bump `TEAM_CONTRACTS_VERSION` when a breaking change is merged.

## WS-A

### A-1 Domain names use underscores (doc fix, non-breaking)
Storage unit names must match `^[a-z][a-z0-9_]*$`, so the PLAN's `team-identity`/`team-board` cannot be domain names.
WS-A uses `team_identity`, `team_workspaces`, and `team_board`. Proposal: PLAN §4 rule 2 lists `team_<x>` names; other
workstreams use `team_agents`, `team_runs`, `team_runtime`, `team_autopilot`, `team_vcs`, `team_channels` (already routed to sqlite by ws-a, see A-6).

### A-2 CAS on issue writes (additive)
Motivation: board drag/drop and concurrent agent edits need optimistic concurrency.
```ts
// board.ts
export const Issue = z.object({ ..., revision: z.number().int().nonnegative() })   // stored revision, +1 per write
// services.ts
updateIssue(principal, issueId, patch, options?: { expectedRevision?: number }): Promise<Issue> // conflict on mismatch
moveIssue(principal, issueId, move: { status?: IssueStatus; afterId?: IssueId | null; beforeId?: IssueId | null; expectedRevision?: number }): Promise<Issue>
```
Local stand-in: `TeamBoard.updateIssue(..., { expectedRevision })`, `TeamBoard.moveIssue`, `TeamBoard.revisionOf(issueId)`. Affects WS-F (REST/UI), WS-B (writeBack status changes may pass a revision).

### A-3 Board extras (additive)
```ts
listSubIssues(issueId: IssueId): readonly Issue[]
createLabel(principal, workspaceId, input: { name: string; color: string }): Promise<Label>
deleteLabel(principal, labelId: LabelId): Promise<void>
projectProgress(projectId): { total: number; byCategory: Record<IssueStatusCategory, number>; ratio: number }
subscribers(issueId): readonly UserId[]
```
Affects WS-F. `InboxItem` gains optional `reasons: InboxReason[]` and `mergedCount: number` (WS-A stores them; merged-per-issue display).

### A-4 Auth/workspace extras (additive)
```ts
// TeamAuthService
createUser(input: { email: string; displayName: string; password?: string }): Promise<User>
findUserByEmail(email: string): User | undefined
loginWithPassword(email: string, password: string): Promise<{ token: string; user: User; expiresAt: string }>
requestMagicLink(email: string): Promise<{ token: string; expiresAt: string } | null>
consumeMagicLink(token: string): Promise<{ token: string; user: User; expiresAt: string }>
logout(sessionToken: string): Promise<void>
// TeamWorkspaceService
getBySlug(slug: string): Workspace | undefined
invitations(workspaceId): readonly Invitation[]
acceptInvitation(principal, invitationId: string): Promise<void>
revokeInvitation(principal, invitationId: string): Promise<void>
// TeamAccessPolicy
canAccessWorkspace(principal, workspaceId): boolean   // members of any role, or a run token of that workspace
```
Local stand-ins: `TeamAuthExtension`, `TeamWorkspaceExtension` types exported by `@deepseek-ai/dsh-team-auth`. Affects WS-F (CLI login, settings UI), WS-E (binding flow may reuse `findUserByEmail`).

### A-5 Agent-run Access semantics (clarification)
`canRunAgent` for an `agent-run` principal: allowed when the target's Access is `workspace`, otherwise evaluated as the acting agent's
owner (via optional `ctx.teamAgents`). Daemons never run agents. WS-B's squad leader delegation relies on this; please confirm.

### A-6 Shared sqlite row and storage-domain routes (integration)
A patch replaces a row's whole `config`, so two layers patching `storage-domain` would drop each other's routes, and two layers inserting
`storage-sqlite` would collide. `patches/ws-a.patch.yml` therefore inserts the single `storage-sqlite` row
(`dshHomePath('team', 'team.db')`) and patches `storage-domain` with `backend: json` plus routes for ALL planned team domains (A-1 names).
Other workstreams should NOT patch `storage-domain` or insert `storage-sqlite`; the integrator may move both into a shared team-app layer.

## WS-B

### B-1 `TeamAgentDirectory.refreshSkill` (additive)
- **Motivation:** the PLAN's skill store scope includes "refresh"; the interface has import but no refresh.
- **Diff:** `refreshSkill(principal: Principal, skillId: SkillId): Promise<Skill>` — re-download a `source.kind === 'url'` skill, keep id + name; `invalid` for non-URL skills.
- **Affects:** WS-F (CLI `skill refresh`, UI button). Implemented now as `TeamAgentDirectoryExt` in `team-agents`.

### B-2 `TeamAutopilotService.recordRunOutcome` (additive, optional for WS-D)
- **Motivation:** `writeBack` must record an autopilot run's final outcome, but `TeamAutopilotService` has no write method for `AutopilotRun`.
- **Diff:** `recordRunOutcome(autopilotRunId: AutopilotRunId, outcome: { status: 'completed' | 'failed'; runId: RunId; reason: RunFailureReason | null }): Promise<void>` — durable update + `team/autopilot-run` emit; also feeds the ≥90% failure auto-pause.
- **Affects:** WS-D (implements). `team-dispatch` calls it duck-typed via `ctx.get('teamAutopilots')` until merged.

### B-3 `TeamChatService.appendReply` / `visibleMessages` (additive)
- **Motivation:** write-back appends agent replies and system notices; channels (WS-E) and the assignment renderer need the agent-visible window after `/clear`.
- **Diff:** `appendReply(chatSessionId, author: Actor, text: string, runId: string | null): Promise<ChatMessage>`; `visibleMessages(chatSessionId, uptoIndex?: number): readonly ChatMessage[]`.
- **Affects:** WS-E (reads). Implemented as `TeamChatServiceExt`.

### B-4 `canRunAgent` semantics for `agent-run` principals (clarification)
- **Motivation:** squad delegation and member→leader updates are comments written by agents; dispatch checks `canRunAgent({ kind: 'agent-run', … }, target)`.
- **Proposal:** document in `TeamAccessPolicy.canRunAgent` that an `agent-run` principal may run any non-archived agent of its own workspace whose Access is `workspace`, and agents in the same squad as the acting agent; otherwise apply the agent owner's rights. WS-B tests use "same workspace ⇒ allowed".
- **Affects:** WS-A (implements), WS-F.

### B-5 Storage domain names and sqlite routing (integration note, no contract diff)
- `defineDomain` requires `^[a-z][a-z0-9_]*$`, so the PLAN's `team-agents`-style names are invalid. WS-B uses `team_agents`, `team_runs`, `team_chat`, `team_dispatch` (other WS will hit the same rule).
- Routing those domains to `sqlite` needs a `storage-sqlite` row plus `storage-domain` `routes` in a profile layer; both rows are shared, so the integrator should own them (WS-B's rows open through `ctx.storageDomain` and work on whichever backend is routed; the Loader test uses sqlite).

### B-6 Who calls `writeBack` (clarification)
- `team-dispatch` already calls `writeBack` itself on `team/run-changed` (terminal) and keeps a durable per-run ledger, so the call is idempotent. WS-C should report `complete`/`fail` to `ctx.teamRuns` only; calling `writeBack` too is harmless.

## WS-C

### C-1. `TeamRuntimeGateway.attachDaemon` (push channel for host → daemon notifications)

Motivation: `TeamRuntimeRegistry.notify()` needs a delivery point that is transport-neutral, so the
WebSocket gateway, the HTTP long-poll fallback and the in-process embedded daemon all attach the same
way. Implemented locally in `packages/team/team-runtime/src/types.ts`; `ctx.teamRuntimes` already
implements it. Affects: nobody else today (only WS-C transports call it).

```ts
export type DaemonPrincipal = Extract<Principal, { kind: 'daemon' }>
export type DaemonSink = (notification: DaemonNotification) => void
export interface TeamRuntimeRegistry {
  // ...existing members...
  /** Attach a notification sink for one daemon machine; returns an idempotent detach. */
  attachDaemon(principal: DaemonPrincipal, machineId: string, sink: DaemonSink): () => void
}
```

### C-2. Daemon-prepared `RunEnvironment` passed to `TeamRunBackend.execute`

Motivation: the daemon owns workdir creation/locking, git checkout, skill materialization and the
`RUN_ENV` map; backends must not recompute them. Implemented locally as `DaemonRunBackend` in
`packages/team/team-daemon/src/types.ts` (optional 4th argument, so bare-contract backends stay
compatible). Affects: any future backend author (WS-C only today).

```ts
export interface RunEnvironment {
  /** Absolute working directory, created and locked for this run. */
  readonly workdir: string
  /** RUN_ENV variables (token, run/agent/workspace ids, server URL). */
  readonly env: Readonly<Record<string, string>>
}
export interface TeamRunBackend {
  /** Directory (relative to the workdir) where this backend reads skills; defaults per provider. */
  readonly skillDirectory?: string
  execute(assignment: RunAssignment, reporter: RunReporter, signal: AbortSignal, environment?: RunEnvironment): Promise<RunOutcome>
}
```

### C-3. Wire envelope and HTTP-fallback notification route

Motivation: `DaemonRequest`/`DaemonNotification` define payloads but not the framing. WS-C frames
them as `{ id, method, params }` → `{ id, result } | { id, error: { code, message } }` (errors carry
a `TeamError` code; HTTP maps codes to statuses); host notifications are bare `{ method, params }`
(`DaemonNotification`). The HTTP fallback needs a long-poll route for notifications:
`POST ${TEAM_API_ROUTES.daemonHttp}/notifications` with body `{ machineId, waitMs }` (≤ 30 s) →
`{ notifications: DaemonNotification[] }`.
Implemented locally in `packages/team/team-runtime/src/wire.ts` and `gateway.ts`
(`DAEMON_NOTIFICATIONS_PATH`). Proposed: add `TEAM_API_ROUTES.daemonNotifications` and the frame
schemas to `runtime.ts`. Affects: WS-D/WS-E only if they build a daemon client (none planned).

### C-4. (Integrator note, no schema change) Context augmentation order

`team-contracts` augments `@deepseek-ai/cordis`'s `Context`. In a package whose first import of a
module is `@deepseek-ai/dsh-team-contracts` (no prior cordis import), `tsc -b` merged the augmentation
into the wrong symbol and `ctx.teamRuns`/`ctx.teamBackends` etc. were missing (TS2339). WS-C works
around it with `import type {} from '@deepseek-ai/cordis'` at the top of such modules. Suggest
`team-contracts/src/services.ts` start with `import type {} from '@deepseek-ai/cordis'` (or an
explicit `/// <reference types>`), so consumers need no workaround.

## WS-D

### WS-D-1: System principal for integration writes

- **Motivation.** Some board writes have no human or agent behind them: autopilot `create_issue` fires, and VCS merge → status moves. `Principal` only has `user` and `agent-run`. Today WS-D acts as the member who owns the integration (`Autopilot.createdBy`, or the connecting admin), so access checks and the audit trail attribute machine actions to that person. Writes also start failing once that member leaves the workspace.
- **Proposed diff.** In `principal.ts`, add a system principal for integrations scoped to one workspace:
  ```ts
  | { kind: 'integration'; source: 'autopilot' | 'vcs'; workspaceId: WorkspaceId; onBehalfOf: UserId | null }
  ```
  `TeamAccessService` grants it `canEditIssue` inside `workspaceId` only. The board maps it to `Actor { kind: 'system', source }`.
- **Affects.** WS-A (access, board), WS-D.

### WS-D-2: `VcsConnection.createdBy`

- **Motivation.** Until WS-D-1 lands, the connecting member is the principal for status automation. WS-D stores the connection with a local extension: `StoredVcsConnection = VcsConnection & { createdBy: UserId }`, held in the `team_vcs` domain.
- **Proposed diff.** In `vcs.ts`, add `createdBy: UserId` to `VcsConnection`.
- **Affects.** WS-D, and the UI (WS-F) for display.

### WS-D-3: `TeamAutopilotService` extensions

- **Motivation.** The API (WS-F/UI), the dispatcher (WS-B), and the ingress need these methods. They are implemented locally as `TeamAutopilotServiceExtension` (`@deepseek-ai/dsh-team-autopilot`, `src/types.ts`).
- **Proposed diff.** In `services.ts`, extend `TeamAutopilotService` with:
  ```ts
  previewNextRuns(cron: string, timeZone: string, count?: number, from?: number): readonly string[]
  nextRuns(autopilotId: AutopilotId): Readonly<Record<string, string | null>>   // per schedule trigger
  deliveries(autopilotId: AutopilotId): readonly WebhookDelivery[]
  replay(principal: Principal, deliveryId: WebhookDeliveryId): Promise<AutopilotRun>
  setSigningSecret(principal: Principal, autopilotId: AutopilotId, triggerId: string, secret: string | null): Promise<Autopilot>
  archive(principal: Principal, autopilotId: AutopilotId): Promise<Autopilot>
  /** Dispatcher prompt context of an autopilot-triggered run. */
  triggerContext(autopilotRunId: AutopilotRunId): { autopilot: Autopilot; run: AutopilotRun; delivery: WebhookDelivery | null } | undefined
  ```
  Also add the webhook 200 body to `api.ts` as `AutopilotWebhookAnswer`: `{ status: 'accepted' | 'skipped' | 'ignored' | 'duplicate'; deliveryId; autopilotRunId: string | null; reason: string | null; event: string; action: string | null }`.
- **Affects.** WS-B (dispatcher prompt context), WS-F (API/UI).

### WS-D-4: Autopilot outcome bookkeeping and `team/autopilot-changed`

- **Motivation.** WS-D derives `AutopilotRun` outcomes itself by listening to `team/run-changed`. It matches by `RunTrigger.kind === 'autopilot'`, then by `runId`, then by the issue a `create_issue` fire created. The dispatcher needs no autopilot write-back call. Auto-pause has no event yet, so the UI and inbox cannot surface it.
- **Proposed diff.** In `events.ts`:
  ```ts
  'team/autopilot-changed'(autopilot: Autopilot): void   // emitted after create/update/pause/auto-pause commits
  ```
  Also add `InboxReason 'autopilot_paused'`, delivered to the creator and collaborators.
- **Affects.** WS-A (inbox), WS-F.

### WS-D-5: `TeamVcsService` / `TeamVcsProvider` extensions

- **Motivation.** These are implemented locally as `TeamVcsServiceExtension` and `TeamVcsProviderExtension` (`@deepseek-ai/dsh-team-vcs`, `src/types.ts`).
- **Proposed diff.** In `services.ts`, extend `TeamVcsService` with:
  ```ts
  receiveWebhook(connectionId: VcsConnectionId, headers: Record<string, string | undefined>, rawBody: Uint8Array): Promise<VcsWebhookResult>
  refresh(prId: PullRequestId): Promise<PullRequest>
  updateSettings(principal: Principal, connectionId: VcsConnectionId, patch: Partial<VcsConnection['settings']>): Promise<VcsConnection>
  pullRequests(connectionId: VcsConnectionId): readonly PullRequest[]
  getPullRequest(prId: PullRequestId): PullRequest | undefined
  providerKinds(): readonly VcsProviderKind[]
  webhookUrl(connectionId: VcsConnectionId): string
  ```
  Extend `TeamVcsProvider` with this optional method, used by `linkManually` for a PR no webhook has delivered yet:
  ```ts
  fetchPullRequest?(connection: VcsConnection, url: string, signal: AbortSignal): Promise<{ pr: …; body: string } | null>
  ```
  The `unlink(…, prId: string)` parameter should be `PullRequestId`.
- **Affects.** WS-F (API/UI), WS-C/WS-E only if they read PRs.

### WS-D-6: Augmentation files lose their `@deepseek-ai/cordis` binding in emitted `.d.ts`

- **Motivation.** `src/context.ts` and `src/events.ts` augment `declare module '@deepseek-ai/cordis'` after `import type {} from '@deepseek-ai/cordis'`. That import is elided in the emitted `lib/types/*.d.ts`, so the declaration file augments a module that it never imports. In consumers whose program reaches team-contracts before any value import of cordis, TypeScript resolves `Context` inconsistently. Two errors result:
  - TS2345 `…/lib/types/index').Context is not assignable to …/lib/types/context').Context`
  - `Property 'storageDomain' does not exist on type 'Context'`

  WS-D works around this by importing a module that value-imports cordis (through storage-domain) first in `src/index.ts`.
- **Proposed diff.** Make the binding survive declaration emit. In `context.ts`, use:
  ```ts
  import type { Context } from '@deepseek-ai/cordis'
  export type TeamHostContext = Context   // a used, non-elided type import
  ```
  Make the same kind of change in `events.ts`.
- **Affects.** Every workstream package that consumes `ctx.team*` types.

### WS-D-7 (docs): Storage unit names

- `UNIT_NAME_RE` only allows `[a-z0-9_]`, so the domains are named `team_autopilot` and `team_vcs`. PLAN.md's hyphenated names cannot be used. No contract change is needed; this is recorded for the integrator.

## WS-E

### E-1 — Optional webhook ingress on `TeamChannelProvider` (additive)
- **Motivation:** Telegram webhook mode, and later the Slack Events API and Lark HTTP callbacks, deliver over HTTP. WS-E owns `/api/team/hooks/channel/<installationId>`, but the contract provider has no entry point for a pushed delivery.
- **Proposed diff (`services.ts`):**
  ```ts
  export interface ChannelWebhookRequest { readonly method: string; readonly headers: Readonly<Record<string, string | undefined>>; readonly body: Uint8Array }
  export interface ChannelWebhookResponse { readonly status: number; readonly body?: string; readonly contentType?: string }
  export interface TeamChannelProvider {
    // ...existing
    /** Verify + translate one HTTP delivery; call onMessage for bot-addressed messages. */
    handleWebhook?(installation: ChannelInstallation, request: ChannelWebhookRequest,
      onMessage: (message: ChannelInboundMessage) => Promise<void>): Promise<ChannelWebhookResponse>
  }
  ```
- **Local stand-in:** `TeamChannelWebhookProvider` in `@deepseek-ai/dsh-team-channels/types`. **Affects:** none (additive).

### E-2 — Self-service account binding and lookups on `TeamChannelService` (additive)
- **Motivation:** The binding flow works like this. An unlinked platform user messages the bot and receives a single-use code. A signed-in member redeems the code in the web UI (WS-F: Settings → Channels → Link account). The current contract only has the trusted `bindUser` and has no way to read an installation by id or to list the connectable platforms.
- **Proposed diff:**
  ```ts
  export interface TeamChannelService {
    // ...existing
    getInstallation(installationId: ChannelInstallationId): ChannelInstallation | undefined
    /** Kinds with a registered provider (what the UI can offer). */
    providerKinds(): readonly ChannelProviderKind[]
    /** Redeem a code the bot issued; binds that external user to `principal`. not_found when unknown/used/expired, forbidden for non-members. */
    redeemBindingCode(principal: Principal, code: string): Promise<{ installationId: ChannelInstallationId; externalUserId: string }>
    boundUser(installationId: ChannelInstallationId, externalUserId: string): UserId | undefined
    /** Allowed for the bound user and workspace owners/admins. */
    unbindUser(principal: Principal, installationId: ChannelInstallationId, externalUserId: string): Promise<void>
  }
  ```
- **Implemented already** on `TeamChannelsService`. **Affects:** WS-F (REST routes and the Channels settings UI).

### E-3 — Authorize `bindUser` and add an enable toggle (breaking for `bindUser`)
- **Motivation:** `bindUser(installationId, externalUserId, userId)` takes no principal, so any caller that can reach it can link anyone. Today it only checks that `userId` is a member. Separately, `ChannelInstallation.enabled` exists but has no mutation method.
- **Proposed diff:**
  ```ts
  bindUser(principal: Principal, installationId: ChannelInstallationId, externalUserId: string, userId: UserId): Promise<void> // owner/admin only
  setEnabled(principal: Principal, installationId: ChannelInstallationId, enabled: boolean): Promise<ChannelInstallation>
  ```
- **Affects:** WS-F. Bump `TEAM_CONTRACTS_VERSION`.

### E-4 — Documentation-only clarifications (no type change)
- `ChannelInboundMessage`: providers filter to DMs and bot mentions *and* set `isDirect`/`mentionedBot`. The service re-checks both (defense in depth). Please say so in the JSDoc.
- `ChatSession.channelBinding` is **not unique per conversation**. In a group thread, each member gets a private chat bound to the same `conversationKey`, and replies from all of them go to that thread. WS-B dispatch and WS-F must not assume one chat per conversation key.
- `TeamChannelProvider.start` is long-running: it resolves after `signal` aborts. A rejection means the service restarts it after `restartDelayMs`.
- Storage: the domain is named `team_channels` (`UNIT_NAME_RE` forbids `-`). Any sqlite route in the team profile must use that name.

## WS-F

### WS-F #1 — Autopilot create input: trigger drafts instead of full triggers (affects WS-D)
**Motivation.** `TeamAutopilotService.create(input)` takes `input.triggers: AutopilotTrigger[]`, whose webhook variant
requires `id`, `tokenHash`, and `tokenHint`. Clients cannot know those: the service mints the token (it returns
`webhookTokens`). The REST layer currently fills placeholders (`id = randomUUID()`, `tokenHash = 'pending:<uuid>'`,
`tokenHint = ''`) and relies on the service to overwrite them.
**Proposed diff (`automation.ts` / `services.ts`):**
```ts
export const AutopilotTriggerDraft = z.discriminatedUnion('kind', [
  AutopilotTrigger.options[0].omit({ id: true }).extend({ id: AutopilotTriggerId.optional() }),
  AutopilotTrigger.options[1].omit({ id: true, tokenHash: true, tokenHint: true }).extend({ id: AutopilotTriggerId.optional() }),
])
create(principal, workspaceId, input: Omit<Autopilot, 'id' | 'workspaceId' | 'createdBy' | 'createdAt' | 'status' | 'pausedReason' | 'triggers'>
  & { triggers: readonly AutopilotTriggerDraft[] }): Promise<{ autopilot: Autopilot; webhookTokens: Readonly<Record<string, string>> }>
// plus: addTrigger(principal, autopilotId, draft): Promise<{ autopilot: Autopilot; webhookToken?: string }>
//       removeTrigger(principal, autopilotId, triggerId): Promise<Autopilot>
```
`webhookTokens` keys are the minted trigger ids.

### WS-F #2 — `TeamAutopilotService.previewSchedule` (affects WS-D)
**Motivation.** The Autopilot schedule editor shows the next fire times; that needs the same cron + IANA time-zone
evaluator the scheduler uses (DST rules must match). team-api codes against a local extension
`AutopilotSchedulePreview` and answers 503 when the provider does not implement it.
**Proposed diff (`services.ts`):**
```ts
export interface TeamAutopilotService {
  // ...
  /** Next `count` fire times (ISO-8601 UTC) of a cron in an IANA zone; throws TeamError('invalid') on a bad cron/zone. */
  previewSchedule(cron: string, timeZone: string, count: number): readonly string[]
}
```
REST: `POST /api/team/v1/workspaces/:ws/autopilots/schedule-preview { cron, timeZone, count? } → { fireTimes }`.

### WS-F #3 — Self-contained Context augmentation in team-contracts (affects all workstreams)
**Motivation.** `team-contracts` augments `@deepseek-ai/cordis` (`Context` service keys, `Events`) without
importing the module at the top of the augmenting file. In a consumer whose first import is the contracts package,
the augmentation is resolved before cordis' own `Context` augmentations (`get`, `on`, `effect`, ...), and
`ctx.get` / `ctx.effect` fail to type-check (`TS2339`). Every team-api source file currently starts with
`import type {} from '@deepseek-ai/cordis'` as a workaround.
**Proposed diff:** add `import type {} from '@deepseek-ai/cordis'` as the first statement of each contracts file that
contains `declare module '@deepseek-ai/cordis'` (non-breaking; no version bump).

## Integrator resolution (contracts v2)

Merged on `multica-alignment` after the six workstream branches. `TEAM_CONTRACTS_VERSION` is now `2`; see
`CONTRACTS-CHANGELOG.md` for the exact diff.

| Request | Resolution |
|---|---|
| C-4, WS-D-6, WS-F #3 (Context augmentation order) | **Fixed.** `context.ts`/`events.ts` import a *named* cordis type and re-export it (`TeamContext`, `TeamCordisEvents`), so declaration emit keeps the cordis import and the augmentation merges into cordis' `export *`-re-exported `Context`/`Events`. All `import type {} from '@deepseek-ai/cordis'` workarounds in consumers were removed and `tsc -b` stays green; a contracts test guards the emitted import. |
| A-1, B-5, WS-D-7, E-4 (domain names) | **Doc fix.** Domains are `team_<x>` (`UNIT_NAME_RE`). PLAN §4 rule 2 updated. |
| A-2, A-3 (CAS, board extras) | **Merged** as `TeamBoardService` methods (`updateIssue(…, { expectedRevision })`, `moveIssue`, `revisionOf`, `listSubIssues`, `issueKey`, `getComment`, `projectProgress`, `createLabel`, `deleteLabel`, `subscribers`). `Issue.revision` and `InboxItem.reasons`/`mergedCount` stay storage-only for now. |
| A-4 (auth/workspace extras) | **Merged** (`Invitation`, `IssuedSession` schemas; login/magic-link/logout/createUser/findUserByEmail/setPassword; `getBySlug`, invitations; `canAccessWorkspace`). |
| A-5, B-4 (`canRunAgent` for agent-run) | **Documented** on `TeamAccessPolicy.canRunAgent` (WS-A's rule). |
| A-6 (shared storage rows) | **Kept in `ws-a.patch.yml`**, now integrator-owned; added the missing `team_chat` and `team_dispatch` routes. |
| B-1 (`refreshSkill`) | **Merged.** |
| B-2 (`recordRunOutcome`) | **Rejected in favour of WS-D-4.** team-autopilot derives outcomes from `team/run-changed`. The dispatcher's duck-typed call was removed — it would have hit team-autopilot's *private* `recordRunOutcome(run)` with the wrong arguments (renamed `applyRunOutcome`). |
| B-3 (`appendReply`, `visibleMessages`) | **Merged.** |
| B-6 (who calls `writeBack`) | Unchanged; dispatcher owns it. |
| C-1 (`attachDaemon`) | **Merged** (`DaemonPrincipal`, `DaemonSink`). |
| C-2 (`RunEnvironment`, `skillDirectory`) | **Merged** into `TeamRunBackend`. |
| C-3 (wire framing) | `TEAM_API_ROUTES.daemonNotifications` added; frame schemas stay in team-runtime's `wire.ts`. |
| WS-D-1 (integration principal) | **Deferred** (cross-cutting Access/audit change). Integrations still act as the autopilot creator / connecting admin. |
| WS-D-2 (`VcsConnection.createdBy`) | **Merged** (required; breaking). |
| WS-D-3, WS-F #2 (autopilot extras, `previewSchedule`) | **Merged.** WS-D's `previewNextRuns` is renamed `previewSchedule(cron, tz, count?, from?)`; team-api's 503 fallback is gone. Webhook answer types moved to `automation.ts`. |
| WS-D-4 (`team/autopilot-changed`, `autopilot_paused`) | **Merged.** team-autopilot emits it; team-board delivers `autopilot_paused` inbox items on auto-pause; team-api forwards it over SSE. |
| WS-D-5 (VCS extras) | **Merged** (`ParsedPullRequest`, `VcsWebhookResult`, `fetchPullRequest?`, `unlink(…, PullRequestId)`). |
| WS-F #1 (trigger drafts) | **Merged** (`AutopilotTriggerDraft`, `AutopilotCreateInput`, `AutopilotPatch`). team-api no longer fabricates `pending:` token hashes. `addTrigger`/`removeTrigger` not added (update with the full list instead; a new webhook trigger added by update gets its token via rotate). |
| E-1, E-2, E-3 (channels) | **Merged** (`handleWebhook?`, `getInstallation`, `providerKinds`, `setEnabled`, `redeemBindingCode`, `boundUser`, `unbindUser`; `bindUser` now takes the acting principal and is owner/admin-only). |

Local extension types (`*Ext`, `*Extension`, `TeamRuntimeGateway`, `DaemonRunBackend`, `StoredVcsConnection`, …)
remain exported as deprecated aliases of the contract types so existing imports keep compiling.

## WS-F post-v2 — web pages (projects, autopilots, chat, settings, inbox)

Found while building the remaining team-plane pages on contracts v2. None blocks a page; each gap is either worked
around without new contract surface or shipped as a disabled control marked `TODO(WS-F contract)`.

Routes added in team-api over **existing** v2 service methods (no contract change): `GET`/`DELETE
…/invitations[/:invitation]`, `GET …/vcs/providers`, `GET …/vcs/connections/:connection/webhook` (`webhookUrl`, not
secret), `GET …/vcs/connections/:connection/pull-requests`, `GET …/channels/providers`, `POST
…/channels/:installation/bindings` and `DELETE …/channels/:installation/bindings/:external`.

### WS-F #4 — Rotate (or re-issue) a VCS connection's webhook secret
**Motivation.** The webhook secret is returned once by `TeamVcsService.connect`; afterwards only `webhookSecretRef`
exists. An admin who lost it (or suspects a leak) must disconnect and reconnect, which drops the connection id, its
settings, and its pull-request rows. Settings → Code integrations shows a disabled "Rotate webhook secret" button.
**Proposed diff:** `TeamVcsService.rotateWebhookSecret(principal, connectionId): Promise<{ webhookSecret: string }>`
(owner/admin; the old secret stops verifying immediately), and `POST …/vcs/connections/:connection/webhook/rotate`.

### WS-F #5 — First-class repository list per VCS connection
**Motivation.** Settings shows "Linked repositories" derived from `pullRequests(connectionId)` (distinct `repo`), so a
repository with no synced pull request is invisible and the list grows with PR history.
**Proposed diff:** `TeamVcsService.repositories(connectionId): readonly { repo: string; url: string; lastEventAt:
string | null }[]` fed by webhook ingress (and by `fetchPullRequest?` where providers can list repos).

### WS-F #6 — List an IM installation's member bindings
**Motivation.** `bindUser` / `boundUser` / `unbindUser` exist, but nothing enumerates bindings, so the Channels tab can
bind and unbind by IM user id but cannot show who is bound (an inline note says so).
**Proposed diff:** `TeamChannelService.bindings(installationId): readonly { externalUserId: string; userId: UserId;
boundAt: string }[]` (owner/admin, or the caller's own rows) and `GET …/channels/:installation/bindings`.

### WS-F #7 — Re-point a channel installation at another agent
**Motivation.** "Bind a bot to an agent" happens only at install; `setEnabled` is the only update. Switching agents
means uninstall + reinstall (re-entering secrets).
**Proposed diff:** `TeamChannelService.setAgent(principal, installationId, agentId)` (or a general
`update(principal, id, { agentId?, settings?, secrets? })`) and `agentId` on `PATCH …/channels/:installation`.

### WS-F #8 — Change a chat's project context after creation
**Motivation.** `ChatSession.projectId` is set on create only (`UpdateChatBody` takes title/pinned/archived). The chat
page shows the project read-only and `/new` carries it into a fresh chat.
**Proposed diff:** accept `projectId: ProjectId | null` in `TeamChatService.update` and `UpdateChatBody`.

### WS-F #9 — Delete or archive a project
**Motivation.** Projects can only move to `cancelled`/`completed` (the page hides those behind "All"); there is no
delete, so test or mistaken projects stay forever.
**Proposed diff:** `TeamBoardService.archiveProject(principal, projectId)` (issues keep their `projectId`) or a
`DELETE …/projects/:project` that unlinks issues first.

## Integrator resolution (contracts v3)

`TEAM_CONTRACTS_VERSION` is now `3`; see `CONTRACTS-CHANGELOG.md` for the exact diff. The two settings-page
`TODO(WS-F contract)` stubs are gone.

| Request | Resolution |
|---|---|
| WS-F #4 (rotate VCS webhook secret) | **Merged** as proposed: `TeamVcsService.rotateWebhookSecret` and `POST …/vcs/connections/:connection/webhook/rotate` (answer also carries `webhookUrl`). Settings → Code integrations: "Rotate webhook secret" asks for confirmation, then shows the new secret once. |
| WS-F #5 (repository list) | **Merged** with stored data: `team_vcs.repos` rows written on every PR write (webhook, manual link, refresh) plus a backfill from PRs stored before the table existed; `VcsRepository` adds `firstSeenAt` and PR counts. Providers still do not enumerate repositories (no `listRepositories?` provider hook), so a repository with no PR event stays invisible. `GET …/repositories`; the settings list links each repository and shows its last event. |
| WS-F #6 (list bindings) | **Merged**: `TeamChannelService.bindings(principal, installationId)` (the principal decides all vs own rows) and `GET …/channels/:installation/bindings`. The Channels tab lists bindings with per-row unbind; members see "Your linked IM accounts". |
| WS-F #7 (switch agent) | **Merged** as the narrow `setAgent` (not a general `update`: secrets/settings changes still mean reinstall, since the bot fingerprint derives from them). `agentId` on `PATCH …/channels/:installation`; the Channels tab has an agent selector. |
| WS-F #8 (chat project) | **Merged**: `projectId` in `TeamChatService.update` / `UpdateChatBody`; the chat page's project label is now a selector. |
| WS-F #9 (delete/archive project) | **Deferred.** It needs a new persisted `Project` field or an unlink cascade across issues, autopilots (`projectId`), and chats, plus a decision on runs whose workdir comes from project resources. Projects page keeps `cancelled`/`completed` behind "All". |
