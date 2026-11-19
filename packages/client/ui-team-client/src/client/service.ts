/**
 * `ctx.teamClient`: the React-free team data layer of the browser. It mirrors
 * the server state of the selected workspace into one observable snapshot,
 * keeps it current from `/api/team/v1/events`, and exposes the mutations the
 * team pages call. Pages never hold business data of their own.
 */
import type { Context } from '@deepseek-ai/cordis'
import { TeamApi, TeamRequestError, type FetchLike } from './api.ts'
import { SnapshotSource, type Observable } from './observable.ts'
import {
  EMPTY_SNAPSHOT, type AgentDefinition, type Autopilot, type AutopilotRun, type ChatMessage, type ChatSession, type Comment, type InboxItem,
  type Issue, type IssueDetail, type Project, type PullRequest, type Run, type RunEvent, type Runtime, type Skill, type Squad,
  type TeamMember,
  type TeamSnapshot, type TriggerPreview, type User, type Workspace, type ActivityEntry,
  type AutopilotTriggerDraft, type ChannelInstallation, type ChannelProviderKind, type Invitation, type ProjectResource, type VcsConnection,
  type VcsProviderKind, type VcsRepository, type WebhookDelivery, type WorkspaceRole, type ChannelBinding,
} from './types.ts'

const STORAGE_KEY = 'dsh.team.workspace'
const EVENT_NAMES = [
  'team/issue-created', 'team/issue-updated', 'team/issue-deleted', 'team/comment-created', 'team/activity', 'team/inbox-item',
  'team/agent-changed', 'team/squad-changed', 'team/run-changed', 'team/run-events', 'team/runtime-changed', 'team/autopilot-run',
  'team/autopilot-changed', 'team/pull-request-changed', 'team/chat-message',
] as const

/** Input of `createIssue`. */
export interface IssueDraft {
  readonly title: string
  readonly description?: string
  readonly status?: Issue['status']
  readonly priority?: Issue['priority']
  readonly assignee?: Issue['assignee']
  readonly projectId?: string | null
}

/** Input of `createProject` / patch of `updateProject`. */
export interface ProjectDraft {
  readonly name: string
  readonly description?: string
  readonly status?: Project['status']
  readonly priority?: Project['priority']
  readonly resources?: readonly ProjectResource[]
  readonly startDate?: string | null
  readonly targetDate?: string | null
}

/** Input of `createAutopilot`; `assignee` is an agent or a squad. */
export interface AutopilotDraft {
  readonly name: string
  readonly runbook: string
  readonly assignee: Autopilot['assignee']
  readonly projectId?: string | null
  readonly mode: Autopilot['mode']
  readonly triggers: readonly AutopilotTriggerDraft[]
}

/** Patch of `updateAutopilot`; `triggers` replaces the whole list (existing webhook ids keep their token). */
export type AutopilotUpdate = Partial<AutopilotDraft> & { readonly status?: Autopilot['status'] }

/** Input of `installChannel`: one bot bound to one agent. */
export interface ChannelDraft {
  readonly provider: ChannelProviderKind
  readonly agentId: string
  readonly settings: Readonly<Record<string, string>>
  readonly secrets: Readonly<Record<string, string>>
}

/** Answer of `connectVcs`; the webhook secret is shown once. */
export interface VcsConnectResult {
  readonly connection: VcsConnection
  readonly webhookUrl: string
  readonly webhookSecret: string
}

/** Minimal EventSource face (tests pass a fake). */
export interface EventSourceLike {
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void
  close(): void
  onopen: (() => void) | null
  onerror: (() => void) | null
}

export interface TeamClientOptions {
  readonly base: string
  readonly fetch: FetchLike
  readonly eventSource?: (url: string) => EventSourceLike
  readonly storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined
}

function upsert<T extends { readonly id: string }>(items: readonly T[], item: T, prepend = false): readonly T[] {
  const index = items.findIndex(i => i.id === item.id)
  if (index === -1) return prepend ? [item, ...items] : [...items, item]
  const next = [...items]
  next[index] = item
  return next
}

/** The browser team data service. */
export class TeamClient {
  readonly state: Observable<TeamSnapshot>
  readonly api: TeamApi
  private readonly source: SnapshotSource<TeamSnapshot>
  private events: EventSourceLike | undefined
  private starting: Promise<void> | undefined
  private disposed = false

  constructor(private readonly options: TeamClientOptions) {
    this.api = new TeamApi(options.base, options.fetch)
    this.source = new SnapshotSource<TeamSnapshot>(EMPTY_SNAPSHOT, () => { void this.start() })
    this.state = this.source
  }

  private set(patch: Partial<TeamSnapshot> | ((s: TeamSnapshot) => Partial<TeamSnapshot>)): void {
    this.source.update(s => ({ ...s, ...typeof patch === 'function' ? patch(s) : patch }))
  }

  private ws(path = ''): string {
    const id = this.source.getSnapshot().workspaceId
    if (id === null) throw new TeamRequestError(0, 'no_workspace', 'no workspace selected')
    return `/workspaces/${encodeURIComponent(id)}${path}`
  }

  private fail(error: unknown): void {
    this.set({ status: 'error', error: error instanceof Error ? error.message : String(error) })
  }

  /** Load the principal and workspaces, then the remembered (or first) workspace. Idempotent. */
  start(): Promise<void> {
    this.starting ??= this.load()
    return this.starting
  }

  private async load(): Promise<void> {
    this.set({ status: 'loading', error: null })
    try {
      const [me, workspaces] = await Promise.all([
        this.api.get<{ user: User | null; principal: { kind: string } }>('/me'),
        this.api.all<Workspace>('/workspaces'),
      ])
      this.set({
        me: { userId: me.user?.id ?? null, displayName: me.user?.displayName ?? me.principal.kind, email: me.user?.email ?? null },
        workspaces,
      })
      const remembered = this.options.storage?.getItem(STORAGE_KEY) ?? null
      const pick = workspaces.find(w => w.id === remembered) ?? workspaces[0]
      if (pick === undefined) this.set({ status: 'ready' })
      else await this.selectWorkspace(pick.id)
    } catch (error) {
      this.starting = undefined
      this.fail(error)
    }
  }

  /** Switch the workspace: reload its data and re-open the event stream narrowed to it. */
  async selectWorkspace(workspaceId: string): Promise<void> {
    this.options.storage?.setItem(STORAGE_KEY, workspaceId)
    this.set({
      ...EMPTY_SNAPSHOT, status: 'loading', me: this.source.getSnapshot().me, workspaces: this.source.getSnapshot().workspaces, workspaceId,
    })
    this.connect(workspaceId)
    await this.refresh()
  }

  /** Reload every list of the selected workspace. */
  async refresh(): Promise<void> {
    const workspaceId = this.source.getSnapshot().workspaceId
    if (workspaceId === null) return
    try {
      const optional = <T>(promise: Promise<T[]>): Promise<T[]> => promise.catch((error: unknown) => {
        if (error instanceof TeamRequestError && (error.status === 503 || error.status === 403)) return []
        throw error
      })
      const [
        members, agents, squads, skills, runtimes, projects, issues, runs, inbox, autopilots, chats, vcsConnections, channels, invitations,
        vcsProviders, channelProviders,
      ] = await Promise.all([
        optional(this.api.all<TeamMember>(this.ws('/members'))),
        optional(this.api.all<AgentDefinition>(this.ws('/agents'))),
        optional(this.api.all<Squad>(this.ws('/squads'))),
        optional(this.api.all<Skill>(this.ws('/skills'))),
        optional(this.api.all<Runtime>(this.ws('/runtimes'))),
        optional(this.api.all<Project>(this.ws('/projects'))),
        optional(this.api.all<Issue>(this.ws('/issues'))),
        optional(this.api.get<{ items: Run[] }>(this.ws('/runs?limit=200')).then(p => p.items)),
        optional(this.api.all<InboxItem>(this.ws('/inbox'))),
        optional(this.api.all<Autopilot>(this.ws('/autopilots'))),
        optional(this.api.all<ChatSession>(this.ws('/chats'))),
        optional(this.api.all<VcsConnection>(this.ws('/vcs/connections'))),
        optional(this.api.all<ChannelInstallation>(this.ws('/channels'))),
        optional(this.api.all<Invitation>(this.ws('/invitations'))),
        optional(this.api.all<VcsProviderKind>(this.ws('/vcs/providers'))),
        optional(this.api.all<ChannelProviderKind>(this.ws('/channels/providers'))),
      ])
      if (this.source.getSnapshot().workspaceId !== workspaceId) return
      this.set({
        status: 'ready', error: null, members, agents, squads, skills, runtimes, projects, issues, runs, inbox, autopilots, chats, vcsConnections,
        channels, invitations, vcsProviders, channelProviders,
      })
    } catch (error) {
      this.fail(error)
    }
  }

  private connect(workspaceId: string): void {
    this.events?.close()
    this.events = undefined
    const factory = this.options.eventSource
    if (factory === undefined || this.disposed) return
    const source = factory(`${this.options.base}/events?workspaceId=${encodeURIComponent(workspaceId)}`)
    this.events = source
    let dropped = false
    source.onopen = () => {
      this.set({ live: true })
      // A reconnect may have missed frames: resynchronize.
      if (dropped) void this.refresh()
    }
    source.onerror = () => {
      dropped = true
      this.set({ live: false })
    }
    for (const name of EVENT_NAMES) {
      source.addEventListener(name, (event) => {
        try {
          this.apply(name, JSON.parse(event.data) as Record<string, unknown>)
        } catch {
          // A malformed frame is skipped; the next refresh resynchronizes.
        }
      })
    }
  }

  /** Fold one SSE event into the snapshot. Public for tests. */
  apply(name: (typeof EVENT_NAMES)[number], data: Record<string, unknown>): void {
    switch (name) {
      case 'team/issue-created':
      case 'team/issue-updated': {
        const issue = data['issue'] as Issue
        this.set(s => ({ issues: upsert(s.issues, issue) }))
        return
      }
      case 'team/issue-deleted': {
        const issue = data['issue'] as Issue
        this.set(s => ({ issues: s.issues.filter(i => i.id !== issue.id) }))
        return
      }
      case 'team/comment-created': {
        const comment = data['comment'] as Comment
        this.patchDetail(comment.issueId, d => ({ comments: upsert(d.comments, comment) }))
        return
      }
      case 'team/activity': {
        const entry = data['entry'] as ActivityEntry
        this.patchDetail(entry.issueId, d => ({ activity: upsert(d.activity, entry) }))
        return
      }
      case 'team/inbox-item': {
        const item = data['item'] as InboxItem
        this.set(s => ({ inbox: upsert(s.inbox, item, true) }))
        return
      }
      case 'team/agent-changed': {
        const agent = data['agent'] as AgentDefinition
        this.set(s => ({ agents: upsert(s.agents, agent) }))
        return
      }
      case 'team/squad-changed': {
        const squad = data['squad'] as Squad
        this.set(s => ({ squads: upsert(s.squads, squad) }))
        return
      }
      case 'team/run-changed': {
        const run = data['run'] as Run
        this.set(s => ({ runs: upsert(s.runs, run, true) }))
        const issueId = 'issueId' in run.trigger ? run.trigger.issueId : null
        if (issueId !== null) this.patchDetail(issueId, d => ({ runs: upsert(d.runs, run, true) }))
        return
      }
      case 'team/run-events': {
        const run = data['run'] as Run
        const events = data['events'] as RunEvent[]
        this.set(s => (run.id in s.runEvents ? { runEvents: { ...s.runEvents, [run.id]: [...s.runEvents[run.id] ?? [], ...events] } } : {}))
        return
      }
      case 'team/runtime-changed': {
        const runtime = data['runtime'] as Runtime
        this.set(s => ({ runtimes: upsert(s.runtimes, runtime) }))
        return
      }
      case 'team/autopilot-run': {
        const run = data['run'] as AutopilotRun
        this.set(s => (run.autopilotId in s.autopilotRuns
          ? { autopilotRuns: { ...s.autopilotRuns, [run.autopilotId]: upsert(s.autopilotRuns[run.autopilotId] ?? [], run, true) } }
          : {}))
        return
      }
      case 'team/autopilot-changed': {
        const autopilot = data['autopilot'] as Autopilot
        this.set(s => ({ autopilots: upsert(s.autopilots, autopilot) }))
        return
      }
      case 'team/pull-request-changed': {
        const pr = data['pullRequest'] as PullRequest
        for (const issueId of pr.linkedIssueIds) this.patchDetail(issueId, d => ({ pullRequests: upsert(d.pullRequests, pr) }))
        return
      }
      case 'team/chat-message': {
        const message = data['message'] as ChatMessage
        this.set(s => (message.chatSessionId in s.chatMessages
          ? { chatMessages: { ...s.chatMessages, [message.chatSessionId]: upsert(s.chatMessages[message.chatSessionId] ?? [], message) } }
          : {}))
      }
    }
  }

  private patchDetail(issueId: string, patch: (detail: IssueDetail) => Partial<IssueDetail>): void {
    this.set((s) => {
      const detail = s.issueDetails[issueId]
      return detail === undefined ? {} : { issueDetails: { ...s.issueDetails, [issueId]: { ...detail, ...patch(detail) } } }
    })
  }

  // ── issues ──────────────────────────────────────────────────────────────

  async createIssue(draft: IssueDraft): Promise<Issue> {
    const issue = await this.api.post<Issue>(this.ws('/issues'), draft)
    this.set(s => ({ issues: upsert(s.issues, issue) }))
    void this.refreshRuns()
    return issue
  }

  async updateIssue(issueId: string, patch: Partial<Pick<Issue, 'title' | 'description' | 'status' | 'priority' | 'assignee' | 'projectId'>>): Promise<Issue> {
    const issue = await this.api.patch<Issue>(this.ws(`/issues/${encodeURIComponent(issueId)}`), patch)
    this.set(s => ({ issues: upsert(s.issues, issue) }))
    if ('assignee' in patch || 'status' in patch) {
      // Assignment (or leaving backlog) may have queued a run.
      void this.loadIssue(issueId)
      void this.refreshRuns()
    }
    return issue
  }

  async deleteIssue(issueId: string): Promise<void> {
    await this.api.delete(this.ws(`/issues/${encodeURIComponent(issueId)}`))
    this.set(s => ({ issues: s.issues.filter(i => i.id !== issueId) }))
  }

  /** Load (or reload) one issue's comments, activity, runs, and pull requests. */
  async loadIssue(issueId: string): Promise<void> {
    const empty: IssueDetail = { comments: [], activity: [], runs: [], pullRequests: [], loading: true, error: null }
    this.set(s => ({ issueDetails: { ...s.issueDetails, [issueId]: { ...s.issueDetails[issueId] ?? empty, loading: true } } }))
    const base = this.ws(`/issues/${encodeURIComponent(issueId)}`)
    try {
      const [comments, activity, runs, pullRequests] = await Promise.all([
        this.api.all<Comment>(`${base}/comments`),
        this.api.all<ActivityEntry>(`${base}/activity`),
        this.api.get<{ items: Run[] }>(`${base}/runs?limit=50`).then(p => p.items),
        this.api.all<PullRequest>(`${base}/pull-requests`).catch(() => []),
      ])
      const loaded: IssueDetail = { comments, activity, runs, pullRequests, loading: false, error: null }
      this.set(s => ({ issueDetails: { ...s.issueDetails, [issueId]: loaded } }))
    } catch (error) {
      const failed: IssueDetail = { ...empty, loading: false, error: error instanceof Error ? error.message : String(error) }
      this.set(s => ({ issueDetails: { ...s.issueDetails, [issueId]: failed } }))
    }
  }

  async addComment(issueId: string, body: string): Promise<Comment> {
    const comment = await this.api.post<Comment>(this.ws(`/issues/${encodeURIComponent(issueId)}/comments`), { body })
    this.patchDetail(issueId, d => ({ comments: upsert(d.comments, comment) }))
    void this.refreshRuns()
    return comment
  }

  async previewComment(issueId: string, body: string): Promise<readonly TriggerPreview[]> {
    const result = await this.api.post<{ triggers: TriggerPreview[] }>(this.ws(`/issues/${encodeURIComponent(issueId)}/comments/preview`), { body })
    return result.triggers
  }

  async rerun(issueId: string, agentId?: string): Promise<Run> {
    const run = await this.api.post<Run>(this.ws(`/issues/${encodeURIComponent(issueId)}/rerun`), agentId === undefined ? {} : { agentId })
    this.apply('team/run-changed', { run })
    return run
  }

  // ── runs ────────────────────────────────────────────────────────────────

  async refreshRuns(): Promise<void> {
    try {
      const runs = (await this.api.get<{ items: Run[] }>(this.ws('/runs?limit=200'))).items
      this.set({ runs })
    } catch {
      // The stream keeps runs current; a failed refresh is not fatal.
    }
  }

  /** Load one run's transcript; later frames arrive over `team/run-events`. */
  async loadRunEvents(runId: string): Promise<void> {
    const page = await this.api.get<{ items: { index: number; event: RunEvent }[] }>(this.ws(`/runs/${encodeURIComponent(runId)}/events`))
    this.set(s => ({ runEvents: { ...s.runEvents, [runId]: page.items.map(i => i.event) } }))
  }

  async cancelRun(runId: string): Promise<Run> {
    const run = await this.api.post<Run>(this.ws(`/runs/${encodeURIComponent(runId)}/cancel`))
    this.apply('team/run-changed', { run })
    return run
  }

  async retryRun(runId: string): Promise<Run> {
    const run = await this.api.post<Run>(this.ws(`/runs/${encodeURIComponent(runId)}/retry`))
    this.apply('team/run-changed', { run })
    return run
  }

  // ── agents ──────────────────────────────────────────────────────────────

  async createAgent(input: Record<string, unknown>): Promise<AgentDefinition> {
    const agent = await this.api.post<AgentDefinition>(this.ws('/agents'), input)
    this.set(s => ({ agents: upsert(s.agents, agent) }))
    return agent
  }

  async updateAgent(agentId: string, patch: Record<string, unknown>): Promise<AgentDefinition> {
    const agent = await this.api.patch<AgentDefinition>(this.ws(`/agents/${encodeURIComponent(agentId)}`), patch)
    this.set(s => ({ agents: upsert(s.agents, agent) }))
    return agent
  }

  async archiveAgent(agentId: string, archived: boolean): Promise<AgentDefinition> {
    const agent = await this.api.post<AgentDefinition>(this.ws(`/agents/${encodeURIComponent(agentId)}/archive`), { archived })
    this.set(s => ({ agents: upsert(s.agents, agent) }))
    return agent
  }

  async createSquad(input: Record<string, unknown>): Promise<Squad> {
    const squad = await this.api.post<Squad>(this.ws('/squads'), input)
    this.set(s => ({ squads: upsert(s.squads, squad) }))
    return squad
  }

  async importSkill(url: string): Promise<Skill> {
    const skill = await this.api.post<Skill>(this.ws('/skills/import'), { url })
    this.set(s => ({ skills: upsert(s.skills, skill) }))
    return skill
  }

  async setRuntimeVisibility(runtimeId: string, visibility: Runtime['visibility']): Promise<Runtime> {
    const runtime = await this.api.patch<Runtime>(this.ws(`/runtimes/${encodeURIComponent(runtimeId)}`), { visibility })
    this.set(s => ({ runtimes: upsert(s.runtimes, runtime) }))
    return runtime
  }

  // ── navigation ──────────────────────────────────────────────────────────

  /** Select the issue the board shows (null closes the detail pane). Pages switch to the board panel themselves. */
  focusIssue(issueId: string | null): void {
    this.set({ focusedIssueId: issueId })
  }

  // ── inbox ───────────────────────────────────────────────────────────────

  /** Mark items read/unread or (un)archive them; items move between the live and the archived list. */
  async markInbox(ids: readonly string[], patch: { read?: boolean; archived?: boolean }): Promise<void> {
    await this.api.post(this.ws('/inbox/mark'), { ids, ...patch })
    this.set((s) => {
      const pool = [...s.inbox, ...s.archivedInbox ?? []].map(i => (ids.includes(i.id) ? { ...i, ...patch } : i))
      const newest = (a: InboxItem, b: InboxItem) => b.at.localeCompare(a.at)
      return {
        inbox: pool.filter(i => !i.archived).sort(newest),
        archivedInbox: s.archivedInbox === null ? null : pool.filter(i => i.archived).sort(newest),
      }
    })
  }

  async loadArchivedInbox(): Promise<void> {
    const archivedInbox = await this.api.all<InboxItem>(this.ws('/inbox?archived=true'))
    this.set({ archivedInbox })
  }

  // ── projects ────────────────────────────────────────────────────────────

  async createProject(draft: ProjectDraft): Promise<Project> {
    const project = await this.api.post<Project>(this.ws('/projects'), draft)
    this.set(s => ({ projects: upsert(s.projects, project) }))
    return project
  }

  async updateProject(projectId: string, patch: Partial<ProjectDraft>): Promise<Project> {
    const project = await this.api.patch<Project>(this.ws(`/projects/${encodeURIComponent(projectId)}`), patch)
    this.set(s => ({ projects: upsert(s.projects, project) }))
    return project
  }

  // ── autopilots ──────────────────────────────────────────────────────────

  /** Create an autopilot; `webhookTokens` maps each new webhook trigger id to its clear URL token (shown once). */
  async createAutopilot(draft: AutopilotDraft): Promise<{ autopilot: Autopilot; webhookTokens: Readonly<Record<string, string>> }> {
    const result = await this.api.post<{ autopilot: Autopilot; webhookTokens: Record<string, string> }>(this.ws('/autopilots'), draft)
    this.set(s => ({ autopilots: upsert(s.autopilots, result.autopilot) }))
    return result
  }

  async updateAutopilot(autopilotId: string, patch: AutopilotUpdate): Promise<Autopilot> {
    const autopilot = await this.api.patch<Autopilot>(this.ws(`/autopilots/${encodeURIComponent(autopilotId)}`), patch)
    this.set(s => ({ autopilots: upsert(s.autopilots, autopilot) }))
    void this.loadAutopilotNextRuns(autopilotId)
    return autopilot
  }

  async archiveAutopilot(autopilotId: string): Promise<Autopilot> {
    const autopilot = await this.api.post<Autopilot>(this.ws(`/autopilots/${encodeURIComponent(autopilotId)}/archive`))
    this.set(s => ({ autopilots: upsert(s.autopilots, autopilot) }))
    return autopilot
  }

  /** Load one autopilot's run history, webhook deliveries, and next scheduled fires. */
  async loadAutopilot(autopilotId: string): Promise<void> {
    const base = this.ws(`/autopilots/${encodeURIComponent(autopilotId)}`)
    const [runs, deliveries] = await Promise.all([
      this.api.all<AutopilotRun>(`${base}/runs`),
      this.api.all<WebhookDelivery>(`${base}/deliveries`),
      this.loadAutopilotNextRuns(autopilotId),
    ])
    this.set(s => ({
      autopilotRuns: { ...s.autopilotRuns, [autopilotId]: runs },
      autopilotDeliveries: { ...s.autopilotDeliveries, [autopilotId]: deliveries },
    }))
  }

  private async loadAutopilotNextRuns(autopilotId: string): Promise<void> {
    try {
      const next = await this.api.get<Record<string, string | null>>(this.ws(`/autopilots/${encodeURIComponent(autopilotId)}/next-runs`))
      this.set(s => ({ autopilotNextRuns: { ...s.autopilotNextRuns, [autopilotId]: next } }))
    } catch {
      // Next-run preview is advisory; the list and history stay usable without it.
    }
  }

  async runAutopilot(autopilotId: string): Promise<AutopilotRun> {
    const run = await this.api.post<AutopilotRun>(this.ws(`/autopilots/${encodeURIComponent(autopilotId)}/run`))
    this.foldAutopilotRun(run)
    return run
  }

  async replayDelivery(autopilotId: string, deliveryId: string): Promise<AutopilotRun> {
    const path = `/autopilots/${encodeURIComponent(autopilotId)}/deliveries/${encodeURIComponent(deliveryId)}/replay`
    const run = await this.api.post<AutopilotRun>(this.ws(path))
    this.foldAutopilotRun(run)
    return run
  }

  private foldAutopilotRun(run: AutopilotRun): void {
    this.set(s => ({ autopilotRuns: { ...s.autopilotRuns, [run.autopilotId]: upsert(s.autopilotRuns[run.autopilotId] ?? [], run, true) } }))
  }

  /** Mint a new URL token for a webhook trigger (the old URL stops working); resolves the clear token. */
  async rotateAutopilotWebhook(autopilotId: string, triggerId: string): Promise<string> {
    const path = `/autopilots/${encodeURIComponent(autopilotId)}/triggers/${encodeURIComponent(triggerId)}/rotate`
    const { token } = await this.api.post<{ token: string }>(this.ws(path))
    const autopilot = await this.api.get<Autopilot>(this.ws(`/autopilots/${encodeURIComponent(autopilotId)}`))
    this.set(s => ({ autopilots: upsert(s.autopilots, autopilot) }))
    return token
  }

  /** Set (string) or clear (null) the HMAC signing secret of a webhook trigger. */
  async setAutopilotSigningSecret(autopilotId: string, triggerId: string, secret: string | null): Promise<Autopilot> {
    const path = `/autopilots/${encodeURIComponent(autopilotId)}/triggers/${encodeURIComponent(triggerId)}/signing-secret`
    const autopilot = await this.api.request<Autopilot>('PUT', this.ws(path), { secret })
    this.set(s => ({ autopilots: upsert(s.autopilots, autopilot) }))
    return autopilot
  }

  /** Next `count` fire instants (ISO UTC) of a cron in an IANA zone, evaluated by the server's scheduler. */
  async previewSchedule(cron: string, timeZone: string, count = 5): Promise<readonly string[]> {
    const result = await this.api.post<{ nextRuns: string[] }>(this.ws('/autopilots/schedule-preview'), { cron, timeZone, count })
    return result.nextRuns
  }

  /** Public webhook URL of an autopilot URL token. */
  autopilotWebhookUrl(token: string): string {
    return `${this.options.base.replace(/\/v1\/?$/, '')}/hooks/autopilot/${encodeURIComponent(token)}`
  }

  // ── chat ────────────────────────────────────────────────────────────────

  async createChat(agentId: string, options: { projectId?: string | null; title?: string } = {}): Promise<ChatSession> {
    const chat = await this.api.post<ChatSession>(this.ws('/chats'), { agentId, ...options })
    this.set(s => ({ chats: upsert(s.chats, chat, true), chatMessages: { ...s.chatMessages, [chat.id]: [] } }))
    return chat
  }

  /** Load one chat's messages; later messages arrive over `team/chat-message`. */
  async loadChat(chatId: string): Promise<void> {
    const messages = await this.api.all<ChatMessage>(this.ws(`/chats/${encodeURIComponent(chatId)}/messages`))
    this.set(s => ({ chatMessages: { ...s.chatMessages, [chatId]: messages } }))
  }

  /** Send one message: the server queues a run whose transcript streams into `runEvents`. */
  async sendChat(chatId: string, text: string): Promise<{ message: ChatMessage; run: Run }> {
    const result = await this.api.post<{ message: ChatMessage; run: Run }>(this.ws(`/chats/${encodeURIComponent(chatId)}/messages`), { text })
    this.set(s => ({ chatMessages: { ...s.chatMessages, [chatId]: upsert(s.chatMessages[chatId] ?? [], result.message) } }))
    this.apply('team/run-changed', { run: result.run })
    void this.watchRun(result.run.id)
    return result
  }

  /**
   * Start folding a run's live frames immediately, then backfill its stored transcript. Frames that arrive while the
   * backfill is in flight are kept when the stored copy is not longer (it is then the stale one).
   */
  async watchRun(runId: string): Promise<void> {
    this.set(s => (runId in s.runEvents ? {} : { runEvents: { ...s.runEvents, [runId]: [] } }))
    try {
      const page = await this.api.get<{ items: { index: number; event: RunEvent }[] }>(this.ws(`/runs/${encodeURIComponent(runId)}/events`))
      const stored = page.items.map(i => i.event)
      this.set(s => ((s.runEvents[runId]?.length ?? 0) > stored.length ? {} : { runEvents: { ...s.runEvents, [runId]: stored } }))
    } catch {
      // The live frames keep arriving; a failed backfill only loses the prefix.
    }
  }

  /** `/clear`: later runs see only messages after this point (history stays visible). */
  async clearChat(chatId: string): Promise<ChatSession> {
    await this.api.post(this.ws(`/chats/${encodeURIComponent(chatId)}/clear`))
    const chat = await this.api.get<ChatSession>(this.ws(`/chats/${encodeURIComponent(chatId)}`))
    this.set(s => ({ chats: upsert(s.chats, chat) }))
    return chat
  }

  /** `projectId` re-points the chat's project context for later runs (null clears it). */
  async updateChat(
    chatId: string, patch: { title?: string; pinned?: boolean; archived?: boolean; projectId?: string | null },
  ): Promise<ChatSession> {
    const chat = await this.api.patch<ChatSession>(this.ws(`/chats/${encodeURIComponent(chatId)}`), patch)
    this.set(s => ({ chats: upsert(s.chats, chat) }))
    return chat
  }

  // ── settings: members ───────────────────────────────────────────────────

  private async reloadMembers(): Promise<void> {
    const members = await this.api.all<TeamMember>(this.ws('/members'))
    this.set({ members })
  }

  async setMemberRole(userId: string, role: WorkspaceRole): Promise<void> {
    await this.api.patch(this.ws(`/members/${encodeURIComponent(userId)}`), { role })
    await this.reloadMembers()
  }

  async removeMember(userId: string): Promise<void> {
    await this.api.delete(this.ws(`/members/${encodeURIComponent(userId)}`))
    this.set(s => ({ members: s.members.filter(m => m.userId !== userId) }))
  }

  async inviteMember(email: string, role: Exclude<WorkspaceRole, 'owner'>): Promise<void> {
    await this.api.post(this.ws('/invitations'), { email, role })
    const invitations = await this.api.all<Invitation>(this.ws('/invitations'))
    this.set({ invitations })
  }

  async revokeInvitation(invitationId: string): Promise<void> {
    await this.api.delete(this.ws(`/invitations/${encodeURIComponent(invitationId)}`))
    this.set(s => ({ invitations: s.invitations.filter(i => i.id !== invitationId) }))
  }

  // ── settings: code integrations ─────────────────────────────────────────

  async connectVcs(input: { provider: VcsProviderKind; baseUrl: string; token: string }): Promise<VcsConnectResult> {
    const result = await this.api.post<VcsConnectResult>(this.ws('/vcs/connections'), input)
    this.set(s => ({ vcsConnections: upsert(s.vcsConnections, result.connection) }))
    return result
  }

  async disconnectVcs(connectionId: string): Promise<void> {
    await this.api.delete(this.ws(`/vcs/connections/${encodeURIComponent(connectionId)}`))
    this.set(s => ({ vcsConnections: s.vcsConnections.filter(c => c.id !== connectionId) }))
  }

  async updateVcsSettings(connectionId: string, patch: Partial<VcsConnection['settings']>): Promise<VcsConnection> {
    const connection = await this.api.patch<VcsConnection>(this.ws(`/vcs/connections/${encodeURIComponent(connectionId)}`), patch)
    this.set(s => ({ vcsConnections: upsert(s.vcsConnections, connection) }))
    return connection
  }

  /** The public webhook URL to paste into the Git host (not secret). */
  async vcsWebhookUrl(connectionId: string): Promise<string> {
    const { webhookUrl } = await this.api.get<{ webhookUrl: string }>(this.ws(`/vcs/connections/${encodeURIComponent(connectionId)}/webhook`))
    return webhookUrl
  }

  /**
   * Mint a new webhook secret for a connection (owner/admin). The old secret stops verifying at once; the answer is the
   * only time the new secret is shown.
   */
  rotateVcsWebhookSecret(connectionId: string): Promise<{ webhookUrl: string; webhookSecret: string }> {
    return this.api.post(this.ws(`/vcs/connections/${encodeURIComponent(connectionId)}/webhook/rotate`))
  }

  /** Repositories a connection has seen, with pull-request counts. */
  async loadVcsRepositories(connectionId: string): Promise<void> {
    const repos = await this.api.all<VcsRepository>(this.ws(`/vcs/connections/${encodeURIComponent(connectionId)}/repositories`))
    this.set(s => ({ vcsRepositories: { ...s.vcsRepositories, [connectionId]: repos } }))
  }

  // ── settings: channels ──────────────────────────────────────────────────

  async installChannel(draft: ChannelDraft): Promise<ChannelInstallation> {
    const installation = await this.api.post<ChannelInstallation>(this.ws('/channels'), draft)
    this.set(s => ({ channels: upsert(s.channels, installation) }))
    return installation
  }

  async uninstallChannel(installationId: string): Promise<void> {
    await this.api.delete(this.ws(`/channels/${encodeURIComponent(installationId)}`))
    this.set(s => ({ channels: s.channels.filter(c => c.id !== installationId) }))
  }

  async setChannelEnabled(installationId: string, enabled: boolean): Promise<ChannelInstallation> {
    const installation = await this.api.patch<ChannelInstallation>(this.ws(`/channels/${encodeURIComponent(installationId)}`), { enabled })
    this.set(s => ({ channels: upsert(s.channels, installation) }))
    return installation
  }

  /** Redeem a binding code the bot sent in the IM conversation; binds that IM account to the caller. */
  redeemBindingCode(code: string): Promise<{ installationId: string; externalUserId: string }> {
    return this.api.post(this.ws('/channels/bindings/redeem'), { code })
  }

  /** Owner/admin: re-point an installation's bot at another agent (its conversations start fresh chats). */
  async setChannelAgent(installationId: string, agentId: string): Promise<ChannelInstallation> {
    const installation = await this.api.patch<ChannelInstallation>(this.ws(`/channels/${encodeURIComponent(installationId)}`), { agentId })
    this.set(s => ({ channels: upsert(s.channels, installation) }))
    return installation
  }

  /** Member bindings of an installation (every row for owners/admins, the caller's own rows otherwise). */
  async loadChannelBindings(installationId: string): Promise<readonly ChannelBinding[]> {
    const rows = await this.api.all<ChannelBinding>(this.ws(`/channels/${encodeURIComponent(installationId)}/bindings`))
    this.set(s => ({ channelBindings: { ...s.channelBindings, [installationId]: rows } }))
    return rows
  }

  /** Owner/admin: bind an IM account id to a workspace member; refreshes the installation's binding list. */
  async bindChannelUser(installationId: string, externalUserId: string, userId: string): Promise<void> {
    await this.api.post(this.ws(`/channels/${encodeURIComponent(installationId)}/bindings`), { externalUserId, userId })
    await this.loadChannelBindings(installationId)
  }

  async unbindChannelUser(installationId: string, externalUserId: string): Promise<void> {
    await this.api.delete(this.ws(`/channels/${encodeURIComponent(installationId)}/bindings/${encodeURIComponent(externalUserId)}`))
    this.set((s) => {
      const rows = s.channelBindings[installationId]
      if (rows === undefined) return {}
      return { channelBindings: { ...s.channelBindings, [installationId]: rows.filter(b => b.externalUserId !== externalUserId) } }
    })
  }

  /** Close the event stream (plugin disposal). */
  dispose(): void {
    this.disposed = true
    this.events?.close()
    this.events = undefined
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Browser team-plane data service (`@deepseek-ai/dsh-client-ui-team-client`). */
    teamClient: TeamClient
  }
}

/** Resolve the API root under the application mount (the page may be served below a path prefix). */
export function teamApiBase(baseUri: string): string {
  return new URL('api/team/v1', new URL('./', baseUri)).href
}

/**
 * Provide `ctx.teamClient` for the lifetime of the plugin fiber.
 * @param ctx - browser root context.
 */
export function provideTeamClient(ctx: Context, options: TeamClientOptions): TeamClient {
  const client = new TeamClient(options)
  ctx.provide('teamClient', client)
  ctx.effect(() => () => { client.dispose() }, 'ui-team-client: event stream')
  return client
}
