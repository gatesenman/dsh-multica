# Team contracts changelog

`@deepseek-ai/dsh-team-contracts` — bump `TEAM_CONTRACTS_VERSION` on any breaking change.

## v3 (WS-F post-v2 requests #4–#8)

Breaking (new required members; every implementation in the tree is updated):
- `TeamVcsService.rotateWebhookSecret(principal, connectionId): Promise<{ webhookSecret }>` — owner/admin; the old secret
  stops verifying immediately (WS-F #4).
- `TeamVcsService.repositories(connectionId): readonly VcsRepository[]` — durable per-connection repository rows fed by
  every PR write, with derived PR counts (WS-F #5).
- `TeamChannelService.bindings(principal, installationId): readonly ChannelBinding[]` — all rows for owners/admins, own
  rows for members, `forbidden` otherwise (WS-F #6).
- `TeamChannelService.setAgent(principal, installationId, agentId): Promise<ChannelInstallation>` — owner/admin;
  bindings stay, conversations start fresh chats with the new agent (WS-F #7).

Additive:
- `TeamChatService.update` accepts `projectId: ProjectId | null` (project must be in the chat's workspace) (WS-F #8).
- Schemas/types: `VcsRepository`, `ChannelBinding`; helper `repositoryUrlOf(prUrl, repo)`.
- Storage: `team_vcs` gains a `repos` table (domain version unchanged: a new table opens empty on existing units).
- REST (team-api): `POST …/vcs/connections/:connection/webhook/rotate`, `GET …/vcs/connections/:connection/repositories`,
  `GET …/channels/:installation/bindings`, `agentId` on `PATCH …/channels/:installation`, `projectId` on
  `PATCH …/chats/:chat`.

Not merged: WS-F #9 (project delete/archive) — see CONTRACT-REQUESTS.md, "Integrator resolution (contracts v3)".

## v2 (integration of WS-A … WS-F)

Breaking:
- `VcsConnection.createdBy: UserId` is required.
- `TeamAutopilotService.create` takes `AutopilotCreateInput` (triggers are `AutopilotTriggerDraft`s); `update` takes `AutopilotPatch`.
- `TeamChannelService.bindUser(principal, installationId, externalUserId, userId)` (owner/admin only).
- `TeamVcsService.unlink(…, prId: PullRequestId)`.
- New required members on `TeamAuthService`, `TeamWorkspaceService`, `TeamAccessPolicy` (`canAccessWorkspace`),
  `TeamBoardService`, `TeamAgentDirectory` (`refreshSkill`), `TeamChatService` (`appendReply`, `visibleMessages`),
  `TeamRuntimeRegistry` (`attachDaemon`), `TeamAutopilotService`, `TeamVcsService`, and `TeamChannelService`.

Additive:
- Schemas/types: `Invitation`, `IssuedSession`, `AutopilotTriggerDraft`, `AutopilotWebhookAnswer`/`Result`/`Status`,
  `WebhookHeaders`, `ParsedPullRequest`, `VcsWebhookResult`, `IssueWriteOptions`, `IssueMove`, `ProjectProgress`,
  `DaemonPrincipal`, `DaemonSink`, `RunEnvironment`, `ChannelWebhookRequest`/`Response`, `TeamContext`, `TeamCordisEvents`.
- Optional members: `TeamRunBackend.skillDirectory`, `execute(…, environment?)`, `TeamVcsProvider.fetchPullRequest?`,
  `TeamChannelProvider.handleWebhook?`.
- Event `team/autopilot-changed(autopilot)`.
- Route `TEAM_API_ROUTES.daemonNotifications`.

Fixed:
- The Cordis `Context`/`Events` augmentation no longer depends on consumer import order (the emitted `.d.ts` keeps its
  `@deepseek-ai/cordis` import).

## v1 (Phase 1)

Initial contracts.
