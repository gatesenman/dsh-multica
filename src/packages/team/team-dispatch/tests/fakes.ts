/**
 * In-memory fakes of the WS-A / WS-C services (board, auth, workspaces,
 * access, runtimes) plus a harness that mounts the real WS-B services over a
 * memory storage backend. Shared by the team-agents, team-runs, and
 * team-dispatch suites.
 */
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { isNoteComment, parseMentions, TeamError } from '@deepseek-ai/dsh-team-contracts'
import type {
  ActivityEntry, Actor, AgentDefinition, Comment, CommentId, DaemonNotification, Issue, IssueId, IssuedSession, Label,
  Principal, Project, ProjectId, Run, Runtime, RuntimeId, TeamAccessPolicy, TeamAuthService, TeamBoardService, TeamRuntimeRegistry,
  TeamWorkspaceService, User, UserId, Workspace, WorkspaceId, WorkspaceRole,
} from '@deepseek-ai/dsh-team-contracts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import TeamAgentDirectoryService from '../../team-agents/src/index.ts'
import TeamRunQueueService from '../../team-runs/src/index.ts'
import type { Config as RunsConfig } from '../../team-runs/src/index.ts'
import * as Dispatch from '../src/index.ts'

export const WS = 'ws-1' as WorkspaceId
export const OWNER = 'u-owner' as UserId
export const ALICE = 'u-alice' as UserId
export const OUTSIDER = 'u-outsider' as UserId

const iso = () => new Date().toISOString()

function notImplemented(name: string): never {
  throw new Error(`fake board: ${name} not implemented`)
}

function actorOf(principal: Principal): Actor {
  switch (principal.kind) {
    case 'user': return { kind: 'member', userId: principal.userId }
    case 'agent-run': return { kind: 'agent', agentId: principal.agentId, runId: principal.runId }
    case 'daemon': return { kind: 'member', userId: principal.userId }
  }
}

/** Minimal board: issues, comments, projects, activity; emits the contract events after each write. */
export class FakeBoard implements TeamBoardService {
  readonly issues = new Map<IssueId, Issue>()
  readonly comments: Comment[] = []
  readonly projects = new Map<ProjectId, Project>()
  readonly activities: ActivityEntry[] = []
  private counter = 0

  constructor(private readonly ctx: Context) {}

  async createIssue(
    principal: Principal, workspaceId: WorkspaceId, input: Parameters<TeamBoardService['createIssue']>[2],
  ): Promise<Issue> {
    const now = iso()
    const issue: Issue = {
      id: `issue-${++this.counter}` as IssueId, workspaceId, number: this.counter, title: input.title,
      description: input.description ?? '', status: input.status ?? 'todo', priority: input.priority ?? 'none',
      assignee: input.assignee ?? null, projectId: input.projectId ?? null, parentId: null, labelIds: [], properties: {},
      dueDate: null, createdBy: actorOf(principal), createdAt: now, updatedAt: now, position: `a${this.counter}`,
    }
    this.issues.set(issue.id, issue)
    this.ctx.emit('team/issue-created', issue, actorOf(principal))
    return issue
  }

  async updateIssue(principal: Principal, issueId: IssueId, patch: Partial<Issue>): Promise<Issue> {
    const previous = this.issues.get(issueId)
    if (previous === undefined) throw new TeamError('not_found', issueId)
    const issue = { ...previous, ...patch, updatedAt: iso() }
    this.issues.set(issueId, issue)
    this.ctx.emit('team/issue-updated', issue, previous, actorOf(principal))
    return issue
  }

  async deleteIssue(): Promise<void> { notImplemented('deleteIssue') }
  getIssue(issueId: IssueId): Issue | undefined { return this.issues.get(issueId) }
  getIssueByKey(): Issue | undefined { return notImplemented('getIssueByKey') }
  listIssues(workspaceId: WorkspaceId) {
    return { items: [...this.issues.values()].filter(i => i.workspaceId === workspaceId), nextCursor: null }
  }

  async addComment(principal: Principal, issueId: IssueId, input: { body: string; parentId?: CommentId | null }): Promise<Comment> {
    const issue = this.issues.get(issueId)
    if (issue === undefined) throw new TeamError('not_found', issueId)
    const comment: Comment = {
      id: `c-${randomUUID().slice(0, 8)}` as CommentId, issueId, workspaceId: issue.workspaceId, parentId: input.parentId ?? null,
      author: actorOf(principal), body: input.body, mentions: parseMentions(input.body), isNote: isNoteComment(input.body),
      createdAt: iso(), editedAt: null,
    }
    this.comments.push(comment)
    this.ctx.emit('team/comment-created', comment, issue)
    return comment
  }

  listComments(issueId: IssueId): readonly Comment[] { return this.comments.filter(c => c.issueId === issueId) }
  activity(issueId: IssueId): readonly ActivityEntry[] { return this.activities.filter(a => a.issueId === issueId) }
  async recordActivity(entry: Omit<ActivityEntry, 'id' | 'at'>): Promise<ActivityEntry> {
    const full = { ...entry, id: randomUUID(), at: iso() } as ActivityEntry
    this.activities.push(full)
    return full
  }

  async createProject(_p: Principal, workspaceId: WorkspaceId, input: Partial<Project> & { name: string }): Promise<Project> {
    const project: Project = {
      id: `p-${this.projects.size + 1}` as ProjectId, workspaceId, name: input.name, description: input.description ?? '',
      status: 'planned', priority: 'none', lead: null, resources: input.resources ?? [], startDate: null, targetDate: null, createdAt: iso(),
    }
    this.projects.set(project.id, project)
    return project
  }

  async updateProject(): Promise<Project> { return notImplemented('updateProject') }
  getProject(projectId: ProjectId): Project | undefined { return this.projects.get(projectId) }
  listProjects(workspaceId: WorkspaceId): readonly Project[] {
    return [...this.projects.values()].filter(p => p.workspaceId === workspaceId)
  }
  listLabels() { return [] }
  async subscribe(): Promise<void> {}
  async moveIssue(): Promise<Issue> { return notImplemented('moveIssue') }
  revisionOf(issueId: IssueId) { return this.issues.has(issueId) ? 0 : undefined }
  listSubIssues(issueId: IssueId) { return [...this.issues.values()].filter(i => i.parentId === issueId) }
  issueKey(issue: Issue) { return `DSH-${issue.number}` }
  getComment(commentId: CommentId) { return this.comments.find(c => c.id === commentId) }
  projectProgress(): ReturnType<TeamBoardService['projectProgress']> { return notImplemented('projectProgress') }
  async createLabel(): Promise<Label> { return notImplemented('createLabel') }
  async deleteLabel(): Promise<void> { notImplemented('deleteLabel') }
  subscribers() { return [] }
  inbox() { return { items: [], nextCursor: null } }
  async markInbox(): Promise<void> {}
}

export class FakeAuth implements TeamAuthService {
  readonly users = new Map<UserId, User>([
    [OWNER, { id: OWNER, email: 'owner@example.com', displayName: 'Olivia Owner', createdAt: iso() }],
    [ALICE, { id: ALICE, email: 'alice@example.com', displayName: 'Alice', createdAt: iso() }],
  ])

  readonly issued: string[] = []
  async authenticate() { return null }
  getUser(userId: UserId) { return this.users.get(userId) }
  async ensureLocalOwner() { return this.users.get(OWNER)! }
  async issueApiToken() { return { token: 'x', tokenId: 'x' } }
  async revokeApiToken() {}
  async issueDaemonToken() { return { token: 'x' } }
  async issueRunToken(run: Run) {
    const token = `run-token-${run.id}`
    this.issued.push(run.id)
    return token
  }

  async revokeRunToken() {}
  async createUser(): Promise<User> { return notImplemented('createUser') }
  findUserByEmail(email: string) { return [...this.users.values()].find(u => u.email === email) }
  async setPassword() {}
  async loginWithPassword(): Promise<IssuedSession> { return notImplemented('loginWithPassword') }
  async requestMagicLink() { return null }
  async consumeMagicLink(): Promise<IssuedSession> { return notImplemented('consumeMagicLink') }
  async logout() {}
}

export class FakeWorkspaces implements TeamWorkspaceService {
  readonly workspace: Workspace = {
    id: WS, slug: 'acme', name: 'Acme', issuePrefix: 'DSH', description: '', context: 'We ship the harness. Be concise.',
    createdAt: iso(), archived: false,
  }

  readonly roles = new Map<UserId, WorkspaceRole>([[OWNER, 'owner'], [ALICE, 'member']])
  list() { return [this.workspace] }
  get(id: WorkspaceId) { return id === WS ? this.workspace : undefined }
  async create(): Promise<Workspace> { return notImplemented('create') }
  async update(): Promise<Workspace> { return notImplemented('update') }
  members() { return [] }
  roleOf(workspaceId: WorkspaceId, userId: UserId) { return workspaceId === WS ? this.roles.get(userId) : undefined }
  async invite() { return { invitationId: 'x' } }
  async setRole() {}
  async removeMember() {}
  getBySlug(slug: string) { return slug === this.workspace.slug ? this.workspace : undefined }
  invitations() { return [] }
  async acceptInvitation() {}
  async revokeInvitation() {}
}

/** Access per the contract semantics: Access mode decides runs; owner/admin role never bypasses it. */
export class FakeAccess implements TeamAccessPolicy {
  constructor(private readonly workspaces: FakeWorkspaces) {}
  canManageWorkspace(principal: Principal, workspaceId: WorkspaceId) {
    if (principal.kind !== 'user') return false
    const role = this.workspaces.roleOf(workspaceId, principal.userId)
    return role === 'owner' || role === 'admin'
  }

  canViewAgent(principal: Principal, agent: AgentDefinition) {
    if (principal.kind === 'agent-run') return principal.workspaceId === agent.workspaceId
    return this.workspaces.roleOf(agent.workspaceId, principal.userId) !== undefined
  }

  canEditAgent(principal: Principal, agent: AgentDefinition) {
    return principal.kind === 'user' && (principal.userId === agent.ownerId || this.canManageWorkspace(principal, agent.workspaceId))
  }

  canRunAgent(principal: Principal, agent: AgentDefinition) {
    if (principal.kind === 'agent-run') return principal.workspaceId === agent.workspaceId
    if (principal.kind !== 'user') return false
    if (this.workspaces.roleOf(agent.workspaceId, principal.userId) === undefined) return false
    switch (agent.access.mode) {
      case 'owner-only': return principal.userId === agent.ownerId
      case 'workspace': return true
      case 'members': return principal.userId === agent.ownerId || agent.access.userIds.includes(principal.userId)
    }
  }

  canUseRuntime() { return true }
  canAccessWorkspace(principal: Principal, workspaceId: WorkspaceId) {
    if (principal.kind === 'agent-run') return principal.workspaceId === workspaceId
    return this.workspaces.roleOf(workspaceId, principal.userId) !== undefined
  }
}

export class FakeRuntimes implements TeamRuntimeRegistry {
  readonly runtimes = new Map<RuntimeId, Runtime>()
  readonly notifications: { runtimeId: RuntimeId; notification: DaemonNotification }[] = []

  add(id: string, patch: Partial<Runtime> = {}): Runtime {
    const runtime: Runtime = {
      id: id as RuntimeId, workspaceId: WS, ownerId: OWNER, machineId: 'm-1' as Runtime['machineId'], machineLabel: 'laptop',
      provider: 'dsh', profileName: null, cliVersion: null, visibility: 'public', availability: 'online',
      lastHeartbeatAt: iso(), maxConcurrentRuns: 20, models: [], ...patch,
    }
    this.runtimes.set(runtime.id, runtime)
    return runtime
  }

  list(workspaceId: WorkspaceId) { return [...this.runtimes.values()].filter(r => r.workspaceId === workspaceId) }
  get(runtimeId: RuntimeId) { return this.runtimes.get(runtimeId) }
  async handleDaemonRequest(): Promise<{ ok: true }> { return { ok: true } }
  notify(runtimeId: RuntimeId, notification: DaemonNotification) {
    this.notifications.push({ runtimeId, notification })
    return this.runtimes.has(runtimeId)
  }

  async setVisibility(): Promise<Runtime> { return notImplemented('setVisibility') }
  attachDaemon() { return () => {} }
}

/** Fakes bundle provided on a context. */
export interface Fakes {
  board: FakeBoard
  auth: FakeAuth
  workspaces: FakeWorkspaces
  access: FakeAccess
  runtimes: FakeRuntimes
}

/**
 * Provide the fake WS-A / WS-C services on a context.
 * @param ctx - Context to provide on.
 * @returns the fakes.
 */
export function provideFakes(ctx: Context): Fakes {
  const workspaces = new FakeWorkspaces()
  const fakes: Fakes = {
    board: new FakeBoard(ctx), auth: new FakeAuth(), workspaces, access: new FakeAccess(workspaces), runtimes: new FakeRuntimes(),
  }
  ctx.provide('teamBoard', fakes.board)
  ctx.provide('teamAuth', fakes.auth)
  ctx.provide('teamWorkspaces', fakes.workspaces)
  ctx.provide('teamAccess', fakes.access)
  ctx.provide('teamRuntimes', fakes.runtimes)
  return fakes
}

/** Poll until `probe` returns a value (service activation is asynchronous). */
export async function waitFor<T>(probe: () => T | undefined, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/** Options for {@link bootTeam}. */
export interface BootOptions {
  pool?: MemoryMediaPool
  runs?: RunsConfig
  /** Skip the dispatch plugin (agents + runs only). */
  withoutDispatch?: boolean
}

/**
 * Mount storage (memory backend), the fakes, and the real WS-B services.
 * @param options - Media pool (for restart tests) and queue config.
 * @returns context, fakes, and the service handles.
 */
export async function bootTeam(options: BootOptions = {}) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  const pool = options.pool ?? new MemoryMediaPool()
  const backend = new MemoryStorageBackend(pool)
  ctx.effect(() => ctx.storage.backend.register('fixture', backend))
  const facility = new DomainFacility(ctx, { backend: 'fixture' })
  ctx.effect(() => {
    const unmount = ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    return async () => { await facility.closeAll(); unmount() }
  })
  const fakes = provideFakes(ctx)
  const fibers = {
    agents: await ctx.plugin(TeamAgentDirectoryService),
    runs: await ctx.plugin(TeamRunQueueService, { sweepIntervalMs: 0, retryDelayMs: 0, ...options.runs }),
    dispatch: options.withoutDispatch ? undefined : await ctx.plugin(Dispatch, { serverUrl: 'http://team.test' }),
  }
  const agents = await waitFor(() => ctx.get('teamAgents'))
  const runs = await waitFor(() => ctx.get('teamRuns'))
  const dispatch = options.withoutDispatch ? undefined : await waitFor(() => ctx.get('teamDispatch'))
  const chat = options.withoutDispatch ? undefined : await waitFor(() => ctx.get('teamChat'))
  return {
    ctx, pool, fakes, agents, runs, fibers,
    dispatch: dispatch as Dispatch.TeamDispatcherService | undefined,
    chat: chat as Dispatch.TeamChat | undefined,
    dispose: () => ctx.fiber.dispose(),
  }
}

/** Shorthand principals. */
export const asUser = (userId: UserId): Principal => ({ kind: 'user', userId })

/** Agent creation input with defaults. */
export function agentInput(name: string, patch: Partial<AgentDefinition> = {}) {
  return {
    name, description: '', instructions: `You are ${name}.`, conversationStarters: [], provider: 'dsh' as const, runtimeId: null,
    model: null, thinkingLevel: null, skillIds: [], access: { mode: 'workspace' as const }, maxConcurrentRuns: 6,
    envCredentialRefs: {}, extraCliArgs: [], mcpServers: [], ...patch,
  }
}
