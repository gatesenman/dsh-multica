/**
 * Service Definitions for the team plane. Each interface is implemented by
 * exactly one owning package (see docs/multica-alignment/PLAN.md) as a Cordis
 * `Service` registered under the listed ctx key. Consumers depend on these
 * interfaces only, never on the implementing package.
 *
 * All mutating methods take the acting `Principal` and enforce Access inside
 * the operation (not in UI/API facades).
 */
import type {
  ActivityEntry, Assignee, Comment, InboxItem, Issue, IssueStatus, IssueStatusCategory, Label, Priority, Project,
} from './board.ts'
import type { AgentDefinition, Skill, Squad } from './agents.ts'
import type { Run, RunEvent, RunFailureReason, RunTrigger, RunUsage } from './runs.ts'
import type { ClaimResult, DaemonNotification, DaemonRequest, RegisterResult, RunAssignment, Runtime } from './runtime.ts'
import type {
  Autopilot, AutopilotRun, AutopilotTriggerDraft, AutopilotWebhookResult, WebhookDelivery, WebhookHeaders,
} from './automation.ts'
import type { ParsedPullRequest, PullRequest, VcsConnection, VcsProviderKind, VcsRepository, VcsWebhookResult } from './vcs.ts'
import type {
  ChannelBinding, ChannelInboundMessage, ChannelInstallation, ChannelProviderKind, ChatMessage, ChatSession,
} from './channels.ts'
import type { Actor, Invitation, IssuedSession, Membership, Principal, User, Workspace, WorkspaceRole } from './workspace.ts'
import type {
  AgentId, AutopilotId, AutopilotRunId, ChannelInstallationId, ChatSessionId, CommentId, IssueId, LabelId, ProjectId,
  PullRequestId, RunId, RuntimeId, SkillId, SquadId, UserId, VcsConnectionId, WebhookDeliveryId, WorkspaceId,
} from './ids.ts'

/** Thrown by any team service; `code` maps to HTTP status in the API layer. */
export class TeamError extends Error {
  constructor(
    readonly code: 'not_found' | 'forbidden' | 'unauthenticated' | 'conflict' | 'invalid' | 'unavailable' | 'rate_limited',
    message: string,
  ) {
    super(message)
    this.name = 'TeamError'
  }
}

export interface Page<T> { readonly items: readonly T[]; readonly nextCursor: string | null }

// ── WS-A: identity, workspaces, access ───────────────────────────────────────

/** ctx.teamAuth — users, sessions, API tokens, daemon tokens, per-run tokens. */
export interface TeamAuthService {
  /** Resolve the principal for an incoming HTTP request (cookie, `Authorization: Bearer`, or run token). */
  authenticate(headers: Readonly<Record<string, string | string[] | undefined>>): Promise<Principal | null>
  getUser(userId: UserId): User | undefined
  /** Local-first bootstrap: ensure the single local owner user exists (desktop / single-user mode). */
  ensureLocalOwner(): Promise<User>
  issueApiToken(userId: UserId, label: string): Promise<{ token: string; tokenId: string }>
  revokeApiToken(userId: UserId, tokenId: string): Promise<void>
  issueDaemonToken(userId: UserId, machineLabel: string): Promise<{ token: string }>
  /** Short-lived (≤24h) token bound to one agent + run; writes are attributed to that agent. */
  issueRunToken(run: Run): Promise<string>
  revokeRunToken(runId: RunId): Promise<void>
  createUser(input: { email: string; displayName: string; password?: string }): Promise<User>
  findUserByEmail(email: string): User | undefined
  setPassword(userId: UserId, password: string): Promise<void>
  loginWithPassword(email: string, password: string): Promise<IssuedSession>
  /** Create a one-time login link token (logged, never mailed); null for an unknown email. */
  requestMagicLink(email: string): Promise<{ token: string; expiresAt: string } | null>
  consumeMagicLink(token: string): Promise<IssuedSession>
  logout(sessionToken: string): Promise<void>
}

/** ctx.teamWorkspaces — workspaces, memberships, invitations. */
export interface TeamWorkspaceService {
  list(principal: Principal): readonly Workspace[]
  get(workspaceId: WorkspaceId): Workspace | undefined
  create(principal: Principal, input: { slug: string; name: string; issuePrefix: string }): Promise<Workspace>
  update(principal: Principal, workspaceId: WorkspaceId, patch: Partial<Pick<Workspace, 'name' | 'description' | 'context' | 'issuePrefix'>>): Promise<Workspace>
  members(workspaceId: WorkspaceId): readonly Membership[]
  roleOf(workspaceId: WorkspaceId, userId: UserId): WorkspaceRole | undefined
  invite(principal: Principal, workspaceId: WorkspaceId, email: string, role: Exclude<WorkspaceRole, 'owner'>): Promise<{ invitationId: string }>
  setRole(principal: Principal, workspaceId: WorkspaceId, userId: UserId, role: WorkspaceRole): Promise<void>
  removeMember(principal: Principal, workspaceId: WorkspaceId, userId: UserId): Promise<void>
  getBySlug(slug: string): Workspace | undefined
  invitations(workspaceId: WorkspaceId): readonly Invitation[]
  acceptInvitation(principal: Principal, invitationId: string): Promise<void>
  revokeInvitation(principal: Principal, invitationId: string): Promise<void>
}

/** ctx.teamAccess — the single policy point. Pure decisions; services call it inside operations. */
export interface TeamAccessPolicy {
  canManageWorkspace(principal: Principal, workspaceId: WorkspaceId): boolean
  /** Members of any role, their daemons, or an agent-run token minted for this workspace. */
  canAccessWorkspace(principal: Principal, workspaceId: WorkspaceId): boolean
  canViewAgent(principal: Principal, agent: AgentDefinition): boolean
  canEditAgent(principal: Principal, agent: AgentDefinition): boolean
  /**
   * Access is never bypassed by owner/admin role. An `agent-run` principal may run a non-archived agent of its own
   * workspace whose Access is `workspace`; otherwise it is evaluated with the acting agent's owner's rights.
   * Daemons never run agents.
   */
  canRunAgent(principal: Principal, agent: AgentDefinition): boolean
  canUseRuntime(principal: Principal, runtime: Runtime): boolean
}

// ── WS-A: board ──────────────────────────────────────────────────────────────

export interface IssueQuery {
  readonly status?: readonly IssueStatus[]
  readonly assignee?: Assignee
  readonly projectId?: ProjectId
  readonly labelId?: LabelId
  readonly text?: string
  readonly cursor?: string
  readonly limit?: number
}

/** Optimistic-concurrency guard for issue writes. */
export interface IssueWriteOptions {
  /** Reject with `conflict` unless the stored revision equals this value. */
  readonly expectedRevision?: number
}

/** Board move: target column plus neighbours; the fractional position is derived. */
export interface IssueMove {
  readonly status?: IssueStatus
  /** Issue that should end up directly above the moved issue. */
  readonly afterId?: IssueId | null
  /** Issue that should end up directly below the moved issue. */
  readonly beforeId?: IssueId | null
  readonly expectedRevision?: number
}

/** Project progress derived from its issues' status categories. */
export interface ProjectProgress {
  readonly total: number
  readonly byCategory: Readonly<Record<IssueStatusCategory, number>>
  /** done / (total − closed), 0 when nothing countable. */
  readonly ratio: number
}

/** ctx.teamBoard — issues, projects, comments, labels, activity, subscriptions, inbox. */
export interface TeamBoardService {
  createIssue(principal: Principal, workspaceId: WorkspaceId, input: {
    title: string
    description?: string
    status?: IssueStatus
    priority?: Priority
    assignee?: Assignee | null
    projectId?: ProjectId | null
    parentId?: IssueId | null
    labelIds?: readonly LabelId[]
  }): Promise<Issue>
  updateIssue(principal: Principal, issueId: IssueId, patch: Partial<Pick<Issue,
    'title' | 'description' | 'status' | 'priority' | 'assignee' | 'projectId' | 'parentId' | 'labelIds' | 'properties' | 'dueDate' | 'position'>>,
    options?: IssueWriteOptions): Promise<Issue>
  /** Reorder / change column in one CAS write. */
  moveIssue(principal: Principal, issueId: IssueId, move: IssueMove): Promise<Issue>
  /** Current CAS revision of an issue (pass back as `expectedRevision`). */
  revisionOf(issueId: IssueId): number | undefined
  deleteIssue(principal: Principal, issueId: IssueId): Promise<void>
  getIssue(issueId: IssueId): Issue | undefined
  /** Resolve `PREFIX-123` within a workspace. */
  getIssueByKey(workspaceId: WorkspaceId, key: string): Issue | undefined
  listIssues(workspaceId: WorkspaceId, query?: IssueQuery): Page<Issue>
  listSubIssues(issueId: IssueId): readonly Issue[]
  /** `PREFIX-123` of an issue. */
  issueKey(issue: Issue): string
  addComment(principal: Principal, issueId: IssueId, input: { body: string; parentId?: CommentId | null }): Promise<Comment>
  listComments(issueId: IssueId): readonly Comment[]
  getComment(commentId: CommentId): Comment | undefined
  activity(issueId: IssueId): readonly ActivityEntry[]
  /** Append an activity entry on behalf of another subsystem (runs, VCS, squads). */
  recordActivity(entry: Omit<ActivityEntry, 'id' | 'at'>): Promise<ActivityEntry>
  createProject(principal: Principal, workspaceId: WorkspaceId, input: Partial<Project> & { name: string }): Promise<Project>
  updateProject(principal: Principal, projectId: ProjectId, patch: Partial<Project>): Promise<Project>
  getProject(projectId: ProjectId): Project | undefined
  listProjects(workspaceId: WorkspaceId): readonly Project[]
  projectProgress(projectId: ProjectId): ProjectProgress
  listLabels(workspaceId: WorkspaceId): readonly Label[]
  createLabel(principal: Principal, workspaceId: WorkspaceId, input: Pick<Label, 'name' | 'color'>): Promise<Label>
  deleteLabel(principal: Principal, labelId: LabelId): Promise<void>
  subscribe(principal: Principal, issueId: IssueId, subscribed: boolean): Promise<void>
  subscribers(issueId: IssueId): readonly UserId[]
  inbox(userId: UserId, workspaceId: WorkspaceId, options?: { archived?: boolean; cursor?: string }): Page<InboxItem>
  markInbox(userId: UserId, itemIds: readonly string[], patch: { read?: boolean; archived?: boolean }): Promise<void>
}

// ── WS-B: agents, skills, squads, runs, dispatch ─────────────────────────────

/** ctx.teamAgents — agent definitions, squads, and skills. */
export interface TeamAgentDirectory {
  listAgents(workspaceId: WorkspaceId, principal: Principal): readonly AgentDefinition[]
  getAgent(agentId: AgentId): AgentDefinition | undefined
  createAgent(principal: Principal, workspaceId: WorkspaceId, input: Omit<AgentDefinition, 'id' | 'workspaceId' | 'ownerId' | 'createdAt' | 'updatedAt' | 'archived'>): Promise<AgentDefinition>
  updateAgent(principal: Principal, agentId: AgentId, patch: Partial<AgentDefinition>): Promise<AgentDefinition>
  /** Archiving cancels the agent's unfinished runs. */
  setArchived(principal: Principal, agentId: AgentId, archived: boolean): Promise<void>
  listSquads(workspaceId: WorkspaceId): readonly Squad[]
  getSquad(squadId: SquadId): Squad | undefined
  createSquad(principal: Principal, workspaceId: WorkspaceId, input: Pick<Squad, 'name' | 'leaderAgentId' | 'members' | 'instructions'>): Promise<Squad>
  updateSquad(principal: Principal, squadId: SquadId, patch: Partial<Pick<Squad, 'name' | 'leaderAgentId' | 'members' | 'instructions'>>): Promise<Squad>
  archiveSquad(principal: Principal, squadId: SquadId): Promise<void>
  listSkills(workspaceId: WorkspaceId): readonly Skill[]
  getSkill(skillId: SkillId): Skill | undefined
  upsertSkill(principal: Principal, workspaceId: WorkspaceId, input: Omit<Skill, 'id' | 'workspaceId' | 'createdBy' | 'updatedAt'> & { id?: SkillId }): Promise<Skill>
  /** Import `.skill`/`.zip` bytes or a URL (GitHub / skills.sh). */
  importSkill(principal: Principal, workspaceId: WorkspaceId, from: { kind: 'archive'; bytes: Uint8Array } | { kind: 'url'; url: string }): Promise<Skill>
  deleteSkill(principal: Principal, skillId: SkillId): Promise<void>
  /** Re-download a `source.kind === 'url'` skill, keeping id and name; `invalid` for other sources. */
  refreshSkill(principal: Principal, skillId: SkillId): Promise<Skill>
}

export interface EnqueueRunInput {
  readonly workspaceId: WorkspaceId
  readonly agentId: AgentId
  readonly trigger: RunTrigger
  readonly runtimeId?: RuntimeId | null
  readonly notBefore?: string | null
}

export interface RunListFilter {
  readonly workspaceId: WorkspaceId
  readonly issueId?: IssueId
  readonly agentId?: AgentId
  readonly chatSessionId?: ChatSessionId
  readonly active?: boolean
  readonly cursor?: string
}

export interface RunCompletion {
  readonly resultSummary: string | null
  readonly usage: RunUsage | null
  readonly backendSessionRef: string | null
}

/** ctx.teamRuns — the durable run queue and state machine (host side). */
export interface TeamRunQueue {
  /** Enqueue; coalesces into an existing queued run for the same agent+issue (dedup rule). */
  enqueue(input: EnqueueRunInput): Promise<Run>
  get(runId: RunId): Run | undefined
  list(filter: RunListFilter): Page<Run>
  /** Atomically claim up to `slots` queued runs eligible for these runtimes (respects agent + runtime concurrency). */
  claim(runtimeIds: readonly RuntimeId[], slots: number): Promise<readonly Run[]>
  markWaitingDirectory(runId: RunId, path: string): Promise<Run>
  markRunning(runId: RunId, info: { workdir: string; backendSessionRef: string | null }): Promise<Run>
  appendEvents(runId: RunId, events: readonly RunEvent[]): Promise<void>
  events(runId: RunId, options?: { afterIndex?: number }): readonly RunEvent[]
  complete(runId: RunId, result: RunCompletion): Promise<Run>
  /** Applies auto-retry policy for retryable reasons. */
  fail(runId: RunId, reason: RunFailureReason, message: string): Promise<Run>
  cancel(principal: Principal, runId: RunId): Promise<Run>
  retry(principal: Principal, runId: RunId): Promise<Run>
  /** Deliver a follow-up into a live run (steer). Resolves false if the backend can't steer. */
  steer(principal: Principal, runId: RunId, text: string): Promise<boolean>
}

/** ctx.teamDispatch — turns board/chat/autopilot events into runs and renders run prompts. */
export interface TeamDispatcher {
  /** Preview which agents a draft comment would trigger, with reasons/blocks (UI trigger preview). */
  previewCommentTriggers(principal: Principal, issueId: IssueId, body: string, parentId: CommentId | null): Promise<readonly {
    agentId: AgentId
    via: 'mention' | 'assignee' | 'squad-leader' | 'reply'
    blockedReason: string | null
  }[]>
  /** Build the self-contained assignment (prompt, skills, workdir) for a claimed run. */
  buildAssignment(run: Run, runtime: Runtime): Promise<RunAssignment>
  /** Write the run outcome back to its trigger context (issue comment/status, chat message, autopilot run). */
  writeBack(run: Run): Promise<void>
}

// ── WS-B: chat ───────────────────────────────────────────────────────────────

/** ctx.teamChat — private 1:1 agent conversations; each message enqueues one run. */
export interface TeamChatService {
  create(
    principal: Principal, workspaceId: WorkspaceId, agentId: AgentId, options?: { projectId?: ProjectId | null; title?: string },
  ): Promise<ChatSession>
  get(chatSessionId: ChatSessionId): ChatSession | undefined
  list(principal: Principal, workspaceId: WorkspaceId): readonly ChatSession[]
  send(
    principal: Principal, chatSessionId: ChatSessionId, text: string, attachmentIds?: readonly string[],
  ): Promise<{ message: ChatMessage; run: Run }>
  messages(chatSessionId: ChatSessionId): readonly ChatMessage[]
  /** Start a new agent-visible context (keeps history). */
  clearContext(principal: Principal, chatSessionId: ChatSessionId): Promise<void>
  /**
   * Owner only. `projectId` re-points the chat's project context (null clears it; the project must belong to the chat's
   * workspace); later runs see the new project, earlier messages are unchanged.
   */
  update(
    principal: Principal, chatSessionId: ChatSessionId,
    patch: Partial<Pick<ChatSession, 'title' | 'pinned' | 'archived' | 'channelBinding' | 'projectId'>>,
  ): Promise<ChatSession>
  /** Append a reply authored by the run's agent (or a system notice) and emit `team/chat-message`. */
  appendReply(chatSessionId: ChatSessionId, author: Actor, text: string, runId: string | null): Promise<ChatMessage>
  /** Messages the agent sees: from the last `/clear` boundary up to and including `uptoIndex`. */
  visibleMessages(chatSessionId: ChatSessionId, uptoIndex?: number): readonly ChatMessage[]
}

// ── WS-C: runtimes and execution ─────────────────────────────────────────────

/** The daemon variant of `Principal`. */
export type DaemonPrincipal = Extract<Principal, { kind: 'daemon' }>

/** Receives host → daemon notifications for one attached daemon connection. */
export type DaemonSink = (notification: DaemonNotification) => void

/** ctx.teamRuntimes — host-side runtime registry + daemon gateway. */
export interface TeamRuntimeRegistry {
  list(workspaceId: WorkspaceId): readonly Runtime[]
  get(runtimeId: RuntimeId): Runtime | undefined
  /** Handle one daemon request (WS or HTTP fallback). */
  handleDaemonRequest(principal: Principal, request: DaemonRequest): Promise<RegisterResult | ClaimResult | { ok: true }>
  /** Push a notification to the daemon owning a runtime; false if not connected. */
  notify(runtimeId: RuntimeId, notification: DaemonNotification): boolean
  setVisibility(principal: Principal, runtimeId: RuntimeId, visibility: Runtime['visibility']): Promise<Runtime>
  /**
   * Attach a notification sink for one daemon machine (WebSocket, HTTP long-poll, or in-process embedded daemon).
   * @returns an idempotent detach function.
   */
  attachDaemon(principal: DaemonPrincipal, machineId: string, sink: DaemonSink): () => void
}

/** Sink a backend uses to report progress for one run. */
export interface RunReporter {
  started(info: { workdir: string; backendSessionRef: string | null }): Promise<void>
  waitingDirectory(path: string): Promise<void>
  events(events: readonly RunEvent[]): Promise<void>
}

export type RunOutcome =
  | { readonly ok: true; readonly resultSummary: string | null; readonly usage: RunUsage | null; readonly backendSessionRef: string | null }
  | { readonly ok: false; readonly reason: RunFailureReason; readonly message: string; readonly backendSessionRef: string | null }

/** What the daemon prepared for one run before handing it to a backend. */
export interface RunEnvironment {
  /** Absolute working directory, already created and locked for this run. */
  readonly workdir: string
  /** `RUN_ENV` variables (team token, run/agent/workspace ids, server URL). */
  readonly env: Readonly<Record<string, string>>
}

/**
 * One execution backend on a runtime machine (dsh in-process, Claude Code, Codex, an ACP CLI ...).
 * Registered on the daemon side under ctx.teamBackends.
 */
export interface TeamRunBackend {
  readonly provider: AgentProviderKindLike
  /** Detect the CLI; null when unavailable on this machine. */
  detect(signal: AbortSignal): Promise<{ cliVersion: string | null; models: readonly string[] } | null>
  /** Directory (relative to the workdir) where this backend reads skills; defaults per provider. */
  readonly skillDirectory?: string
  /** `environment` is the daemon-prepared workdir + env; backends must not recompute them. */
  execute(assignment: RunAssignment, reporter: RunReporter, signal: AbortSignal, environment?: RunEnvironment): Promise<RunOutcome>
  /** Optional live steering. */
  steer?(runId: RunId, text: string): Promise<boolean>
}
type AgentProviderKindLike = AgentDefinition['provider']

/** ctx.teamBackends — daemon-side registry of execution backends. */
export interface TeamBackendRegistry {
  register(backend: TeamRunBackend): () => void
  get(provider: AgentDefinition['provider']): TeamRunBackend | undefined
  list(): readonly TeamRunBackend[]
}

// ── WS-D: autopilots and Git hosts ───────────────────────────────────────────

/** ctx.teamAutopilots — schedule + webhook triggered work. */
export interface TeamAutopilotService {
  list(workspaceId: WorkspaceId): readonly Autopilot[]
  get(autopilotId: AutopilotId): Autopilot | undefined
  /** `webhookTokens` maps each minted webhook trigger id to its clear URL token (shown once). */
  create(
    principal: Principal, workspaceId: WorkspaceId, input: AutopilotCreateInput,
  ): Promise<{ autopilot: Autopilot; webhookTokens: Readonly<Record<string, string>> }>
  /** Triggers in the patch replace the list; existing webhook trigger ids keep their token and secret. */
  update(principal: Principal, autopilotId: AutopilotId, patch: AutopilotPatch): Promise<Autopilot>
  /** Archive (soft delete); archived autopilots never fire. */
  archive(principal: Principal, autopilotId: AutopilotId): Promise<Autopilot>
  runNow(principal: Principal, autopilotId: AutopilotId): Promise<AutopilotRun>
  rotateWebhookToken(principal: Principal, autopilotId: AutopilotId, triggerId: string): Promise<{ token: string }>
  /** Set (string) or clear (null) the HMAC secret of a webhook trigger; stored via ctx.credentials. */
  setSigningSecret(principal: Principal, autopilotId: AutopilotId, triggerId: string, secret: string | null): Promise<Autopilot>
  runs(autopilotId: AutopilotId): readonly AutopilotRun[]
  /** Delivery records of one autopilot, newest first. */
  deliveries(autopilotId: AutopilotId): readonly WebhookDelivery[]
  /** Re-fire a stored, non-rejected delivery's payload (`source: 'replay'`, no dedup, no filters). */
  replay(principal: Principal, deliveryId: WebhookDeliveryId): Promise<AutopilotRun>
  /**
   * Next `count` fire instants (ISO-8601 UTC) of a cron in an IANA zone, strictly after `from` (epoch ms, default now).
   * Uses the scheduler's own evaluator, so DST handling matches. Throws `TeamError('invalid')` on a bad cron or zone.
   */
  previewSchedule(cron: string, timeZone: string, count?: number, from?: number): readonly string[]
  /** Next committed fire instant per schedule trigger id (null: no future occurrence). */
  nextRuns(autopilotId: AutopilotId): Readonly<Record<string, string | null>>
  /** Dispatcher prompt context of an autopilot-triggered run. */
  triggerContext(autopilotRunId: AutopilotRunId): {
    readonly autopilot: Autopilot
    readonly run: AutopilotRun
    readonly delivery: WebhookDelivery | null
  } | undefined
  /** Handle one webhook request body for a URL token (the HTTP route is a thin adapter over this). */
  receiveWebhook(token: string, headers: WebhookHeaders, rawBody: Uint8Array): Promise<AutopilotWebhookResult>
}

/** Fields a client supplies to create an autopilot; triggers are drafts (the service mints ids and tokens). */
export type AutopilotCreateInput =
  & Omit<Autopilot, 'id' | 'workspaceId' | 'createdBy' | 'createdAt' | 'status' | 'pausedReason' | 'triggers'>
  & { readonly triggers: readonly AutopilotTriggerDraft[] }

/** Autopilot patch; `id`, `workspaceId`, `createdBy`, and `createdAt` are ignored. */
export type AutopilotPatch = Partial<Omit<Autopilot, 'triggers'>> & { readonly triggers?: readonly AutopilotTriggerDraft[] }

/** Provider adapter for one Git host kind. */
export interface TeamVcsProvider {
  readonly kind: VcsProviderKind
  /** Validate the token against the instance. */
  verifyConnection(connection: VcsConnection, signal: AbortSignal): Promise<void>
  /** Verify + normalize a webhook; null when the event is irrelevant. */
  parseWebhook(
    connection: VcsConnection, headers: Readonly<Record<string, string | undefined>>, rawBody: Uint8Array,
  ): Promise<ParsedPullRequest | null>
  /** Refresh CI + mergeability snapshot. */
  refresh(
    connection: VcsConnection, pr: PullRequest, signal: AbortSignal,
  ): Promise<Pick<PullRequest, 'state' | 'ci' | 'mergeable' | 'additions' | 'deletions'>>
  /**
   * Fetch one pull/merge request by its web URL (manual linking of a PR no webhook delivered yet).
   * Resolves null when the URL does not belong to this connection's host.
   */
  fetchPullRequest?(connection: VcsConnection, url: string, signal: AbortSignal): Promise<ParsedPullRequest | null>
}

/** ctx.teamVcs — connections, PR linking, merge-driven status automation. */
export interface TeamVcsService {
  registerProvider(provider: TeamVcsProvider): () => void
  connections(workspaceId: WorkspaceId): readonly VcsConnection[]
  connect(
    principal: Principal, workspaceId: WorkspaceId, input: { provider: VcsProviderKind; baseUrl: string; token: string },
  ): Promise<{ connection: VcsConnection; webhookUrl: string; webhookSecret: string }>
  disconnect(principal: Principal, connectionId: VcsConnectionId): Promise<void>
  pullRequestsForIssue(issueId: IssueId): readonly PullRequest[]
  linkManually(principal: Principal, issueId: IssueId, prUrl: string): Promise<PullRequest>
  unlink(principal: Principal, issueId: IssueId, prId: PullRequestId): Promise<void>
  /** Verify + apply one webhook delivery for a connection. */
  receiveWebhook(
    connectionId: VcsConnectionId, headers: Readonly<Record<string, string | undefined>>, rawBody: Uint8Array,
  ): Promise<VcsWebhookResult>
  /** Re-read CI + mergeability (and state) of one PR from its host. */
  refresh(prId: PullRequestId): Promise<PullRequest>
  /** Change automation settings of a connection (workspace admins only). */
  updateSettings(principal: Principal, connectionId: VcsConnectionId, patch: Partial<VcsConnection['settings']>): Promise<VcsConnection>
  pullRequests(connectionId: VcsConnectionId): readonly PullRequest[]
  getPullRequest(prId: PullRequestId): PullRequest | undefined
  /** Provider kinds currently registered. */
  providerKinds(): readonly VcsProviderKind[]
  /** Public webhook URL of a connection. */
  webhookUrl(connectionId: VcsConnectionId): string
  /**
   * Mint a new webhook secret for a connection (owner/admin). The old secret stops verifying immediately; the new one
   * is returned once and must be pasted into the Git host's webhook settings.
   */
  rotateWebhookSecret(principal: Principal, connectionId: VcsConnectionId): Promise<{ webhookSecret: string }>
  /** Repositories the connection has seen, by name, with pull-request counts (kept after their PRs are gone). */
  repositories(connectionId: VcsConnectionId): readonly VcsRepository[]
}

// ── WS-E: IM channels ────────────────────────────────────────────────────────

/** One HTTP request delivered to `/api/team/hooks/channel/<installationId>`, body fully read. */
export interface ChannelWebhookRequest {
  readonly method: string
  /** Lower-cased header names; repeated headers keep their first value. */
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly body: Uint8Array
}

/** Response the channel webhook route writes back verbatim. */
export interface ChannelWebhookResponse {
  readonly status: number
  readonly body?: string
  readonly contentType?: string
}

/** Provider adapter for one IM platform. Owns its connection (socket mode / stream / long-poll / webhook). */
export interface TeamChannelProvider {
  readonly kind: ChannelProviderKind
  /** Start receiving for one installation; call `onMessage` for verified, bot-addressed messages. */
  start(installation: ChannelInstallation, onMessage: (message: ChannelInboundMessage) => Promise<void>, signal: AbortSignal): Promise<void>
  /** Post agent output back to the conversation (thread-aware). */
  send(installation: ChannelInstallation, conversationKey: string, text: string, signal: AbortSignal): Promise<void>
  /** Verify + translate one pushed HTTP delivery (e.g. Telegram webhook mode); call `onMessage` for bot-addressed messages. */
  handleWebhook?(
    installation: ChannelInstallation, request: ChannelWebhookRequest, onMessage: (message: ChannelInboundMessage) => Promise<void>,
  ): Promise<ChannelWebhookResponse>
}

/** ctx.teamChannels — installations, conversation→chat binding, `/issue` `/new` `/clear`. */
export interface TeamChannelService {
  registerProvider(provider: TeamChannelProvider): () => void
  installations(workspaceId: WorkspaceId): readonly ChannelInstallation[]
  install(principal: Principal, workspaceId: WorkspaceId, input: Omit<ChannelInstallation, 'id' | 'workspaceId' | 'createdBy' | 'createdAt' | 'enabled'> & { secrets: Readonly<Record<string, string>> }): Promise<ChannelInstallation>
  uninstall(principal: Principal, installationId: ChannelInstallationId): Promise<void>
  getInstallation(installationId: ChannelInstallationId): ChannelInstallation | undefined
  /** Kinds with a registered provider (what the UI can offer). */
  providerKinds(): readonly ChannelProviderKind[]
  /** Enable or disable an installation (owner/admin); a disabled installation holds no connection. */
  setEnabled(principal: Principal, installationId: ChannelInstallationId, enabled: boolean): Promise<ChannelInstallation>
  /** Bind an external user id to a workspace member (owner/admin only; the self-service path is `redeemBindingCode`). */
  bindUser(principal: Principal, installationId: ChannelInstallationId, externalUserId: string, userId: UserId): Promise<void>
  /**
   * Redeem a code the bot issued; binds that external user to `principal`.
   * `not_found` when unknown/used/expired, `forbidden` for non-members.
   */
  redeemBindingCode(principal: Principal, code: string): Promise<{ installationId: ChannelInstallationId; externalUserId: string }>
  boundUser(installationId: ChannelInstallationId, externalUserId: string): UserId | undefined
  /** Allowed for the bound user and workspace owners/admins. */
  unbindUser(principal: Principal, installationId: ChannelInstallationId, externalUserId: string): Promise<void>
  /**
   * Member bindings of an installation, oldest first. Owners/admins see every row; other members see only their own;
   * non-members get `forbidden`.
   */
  bindings(principal: Principal, installationId: ChannelInstallationId): readonly ChannelBinding[]
  /**
   * Re-point an installation (its bot) at another non-archived agent of the same workspace (owner/admin). Account
   * bindings stay; conversations detach from their current chats, so the next message starts a chat with the new agent.
   */
  setAgent(principal: Principal, installationId: ChannelInstallationId, agentId: AgentId): Promise<ChannelInstallation>
}
