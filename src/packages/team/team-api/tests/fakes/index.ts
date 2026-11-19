/**
 * In-memory fakes of every team-plane Service Definition, used to develop and
 * test the REST/SSE surface (and the CLI and web e2e) before the real
 * services land. They mirror the contract semantics the API relies on:
 * membership checks, Agent Access enforced inside run-triggering operations,
 * assignment → run (the dispatcher's job, simulated here), commit-point events.
 */
import { randomUUID } from 'node:crypto'
import {
  TeamError, parseMentions, isNoteComment, ISSUE_STATUS_CATEGORY, repositoryUrlOf,
  type ActivityEntry, type Actor, type AgentDefinition, type AgentId, type Autopilot, type AutopilotRun, type AutopilotTrigger,
  type AutopilotTriggerDraft,
  type ChannelInstallation, type WebhookDelivery,
  type ChatMessage, type ChatSession, type Comment, type InboxItem, type Issue, type IssueId, type Label, type Membership, type Page,
  type Invitation, type Principal, type Project, type PullRequest, type Run, type RunEvent, type Runtime, type Skill, type Squad,
  type TeamAccessPolicy,
  type TeamAgentDirectory, type TeamAuthService, type TeamAutopilotService, type TeamBoardService, type TeamChannelService,
  type TeamChatService, type TeamDispatcher, type TeamEvents, type TeamRunQueue, type TeamRuntimeRegistry, type TeamVcsService,
  type TeamWorkspaceService, type User, type UserId, type VcsConnection, type Workspace, type WorkspaceId, type WorkspaceRole,
} from '@deepseek-ai/dsh-team-contracts'
import type { TeamServices } from '../../src/services.ts'

type Emit = <N extends keyof TeamEvents>(name: N, ...args: Parameters<TeamEvents[N]>) => void

const now = (): string => new Date().toISOString()
const id = <T extends string>(prefix: string): T => `${prefix}_${randomUUID().slice(0, 8)}` as T

function fail(code: TeamError['code'], message: string): never {
  throw new TeamError(code, message)
}

function actorOf(principal: Principal): Actor {
  return principal.kind === 'agent-run' ? { kind: 'agent', agentId: principal.agentId, runId: principal.runId } : { kind: 'member', userId: principal.userId }
}

function userOf(principal: Principal): UserId | undefined {
  return principal.kind === 'agent-run' ? undefined : principal.userId
}

/** Offset pagination for fake services that return Pages. */
function page<T>(items: readonly T[], cursor: string | undefined, limit = 50): Page<T> {
  const offset = cursor === undefined ? 0 : Number(cursor)
  const slice = items.slice(offset, offset + limit)
  return { items: slice, nextCursor: offset + slice.length < items.length ? String(offset + slice.length) : null }
}

export interface FakeTeam {
  readonly services: Required<{ [K in keyof TeamServices]: NonNullable<TeamServices[K]> }>
  /** Create a user plus a bearer token for it. */
  addUser(displayName: string, email?: string): { user: User; token: string }
  /** Mint a token for an agent run principal. */
  addRunToken(agentId: AgentId, workspaceId: WorkspaceId): string
  /** Seed a workspace owned by `owner`, with extra members. */
  addWorkspace(owner: User, slug: string, prefix: string, members?: readonly { user: User; role: WorkspaceRole }[]): Workspace
  addRuntime(workspaceId: WorkspaceId, ownerId: UserId, models?: readonly string[]): Runtime
  readonly localOwner: User
  readonly state: {
    readonly runs: Map<string, Run>
    readonly runEvents: Map<string, RunEvent[]>
    readonly issues: Map<string, Issue>
  }
}

/**
 * Build one consistent in-memory team plane.
 * @param emit - commit-point event sink (a Cordis `ctx.emit`, or a test hub).
 */
export function createFakeTeam(emit: Emit = () => {}): FakeTeam {
  const users = new Map<string, User>()
  const tokens = new Map<string, Principal>()
  const workspaces = new Map<string, Workspace>()
  const memberships = new Map<string, Membership[]>()
  const issues = new Map<string, Issue>()
  const counters = new Map<string, number>()
  const comments = new Map<string, Comment[]>()
  const activities = new Map<string, ActivityEntry[]>()
  const projects = new Map<string, Project>()
  const labels = new Map<string, Label[]>()
  const subscriptions = new Map<string, Set<string>>()
  const inboxItems: InboxItem[] = []
  const agents = new Map<string, AgentDefinition>()
  const squads = new Map<string, Squad>()
  const skills = new Map<string, Skill>()
  const runs = new Map<string, Run>()
  const runEvents = new Map<string, RunEvent[]>()
  const runtimes = new Map<string, Runtime>()
  const autopilots = new Map<string, Autopilot>()
  const autopilotRuns = new Map<string, AutopilotRun[]>()
  const vcsConnections = new Map<string, VcsConnection>()
  const pullRequests = new Map<string, PullRequest>()
  const channels = new Map<string, ChannelInstallation>()
  const chats = new Map<string, ChatSession>()
  const chatMessages = new Map<string, ChatMessage[]>()
  const invitations: Invitation[] = []
  const bindings = new Map<string, { installationId: ChannelInstallation['id']; externalUserId: string; userId: UserId; boundAt: string }>()

  const roleOf = (workspaceId: WorkspaceId, userId: UserId): WorkspaceRole | undefined =>
    memberships.get(workspaceId)?.find(m => m.userId === userId)?.role

  const requireMember = (principal: Principal, workspaceId: WorkspaceId): void => {
    if (principal.kind === 'agent-run') {
      if (principal.workspaceId !== workspaceId) fail('forbidden', 'not in this workspace')
      return
    }
    if (roleOf(workspaceId, principal.userId) === undefined) fail('forbidden', 'not a member')
  }
  const requireAdmin = (principal: Principal, workspaceId: WorkspaceId): void => {
    const userId = userOf(principal)
    const role = userId === undefined ? undefined : roleOf(workspaceId, userId)
    if (role !== 'owner' && role !== 'admin') fail('forbidden', 'requires admin')
  }

  const access: TeamAccessPolicy = {
    canAccessWorkspace(principal, workspaceId) {
      if (principal.kind === 'agent-run') return principal.workspaceId === workspaceId
      return roleOf(workspaceId, principal.userId) !== undefined
    },
    canManageWorkspace(principal, workspaceId) {
      const userId = userOf(principal)
      const role = userId === undefined ? undefined : roleOf(workspaceId, userId)
      return role === 'owner' || role === 'admin'
    },
    canViewAgent(principal, agent) {
      if (principal.kind === 'agent-run') return principal.workspaceId === agent.workspaceId
      return roleOf(agent.workspaceId, principal.userId) !== undefined
    },
    canEditAgent(principal, agent) {
      const userId = userOf(principal)
      return userId !== undefined && (agent.ownerId === userId || access.canManageWorkspace(principal, agent.workspaceId))
    },
    canRunAgent(principal, agent) {
      if (agent.archived) return false
      if (principal.kind === 'agent-run') return principal.workspaceId === agent.workspaceId && agent.access.mode === 'workspace'
      const userId = principal.userId
      if (roleOf(agent.workspaceId, userId) === undefined) return false
      if (agent.ownerId === userId) return true
      if (agent.access.mode === 'workspace') return true
      if (agent.access.mode === 'members') return agent.access.userIds.includes(userId)
      return false
    },
    canUseRuntime(principal, runtime) {
      return runtime.visibility === 'public' || userOf(principal) === runtime.ownerId
    },
  }

  const recordActivity = async (entry: Omit<ActivityEntry, 'id' | 'at'>): Promise<ActivityEntry> => {
    const full: ActivityEntry = { ...entry, id: id('act'), at: now() }
    activities.set(entry.issueId, [...activities.get(entry.issueId) ?? [], full])
    emit('team/activity', full)
    return full
  }

  const notify = (issue: Issue, reason: InboxItem['reason'], summary: string, except?: UserId): void => {
    const targets = new Set(subscriptions.get(issue.id) ?? [])
    if (issue.assignee?.kind === 'member') targets.add(issue.assignee.userId)
    for (const userId of targets) {
      if (userId === except) continue
      const item: InboxItem = {
        id: id('inb'), workspaceId: issue.workspaceId, userId: userId as UserId, issueId: issue.id, reason, summary, read: false, archived: false, at: now(),
      }
      inboxItems.push(item)
      emit('team/inbox-item', item)
    }
  }

  // ── runs ───────────────────────────────────────────────────────────────
  const setRun = (run: Run, previous: Run | undefined): Run => {
    runs.set(run.id, run)
    emit('team/run-changed', run, previous)
    return run
  }
  const runQueue: TeamRunQueue = {
    async enqueue(input) {
      const issueId = 'issueId' in input.trigger ? input.trigger.issueId : null
      for (const run of runs.values()) {
        const sameIssue = 'issueId' in run.trigger && run.trigger.issueId === issueId
        if (run.status === 'queued' && run.agentId === input.agentId && issueId !== null && sameIssue) return run
      }
      const run: Run = {
        id: id('run'), workspaceId: input.workspaceId, agentId: input.agentId, trigger: input.trigger, status: input.notBefore ? 'deferred' : 'queued',
        runtimeId: input.runtimeId ?? null, attempt: 1, maxAttempts: 2, failureReason: null, failureMessage: null, backendSessionRef: null,
        workdir: null, notBefore: input.notBefore ?? null, createdAt: now(),
        claimedAt: null, startedAt: null, finishedAt: null, usage: null,
        resultSummary: null,
      }
      runEvents.set(run.id, [{ type: 'status', status: run.status, at: run.createdAt }])
      return setRun(run, undefined)
    },
    get: runId => runs.get(runId),
    list(filter) {
      const items = [...runs.values()].filter(r => r.workspaceId === filter.workspaceId
        && (filter.issueId === undefined || ('issueId' in r.trigger && r.trigger.issueId === filter.issueId))
        && (filter.agentId === undefined || r.agentId === filter.agentId)
        && (filter.chatSessionId === undefined || (r.trigger.kind === 'chat' && r.trigger.chatSessionId === filter.chatSessionId))
        && (filter.active === undefined || filter.active === !['completed', 'failed', 'cancelled'].includes(r.status)))
        .reverse()
      return page(items, filter.cursor)
    },
    async claim() { return [] },
    async markWaitingDirectory(runId) { return runs.get(runId) ?? fail('not_found', 'run') },
    async markRunning(runId, info) {
      const run = runs.get(runId) ?? fail('not_found', 'run')
      return setRun({ ...run, status: 'running', workdir: info.workdir, startedAt: now() }, run)
    },
    async appendEvents(runId, events) {
      const run = runs.get(runId) ?? fail('not_found', 'run')
      runEvents.set(runId, [...runEvents.get(runId) ?? [], ...events])
      emit('team/run-events', run, events)
    },
    events(runId, options) {
      const all = runEvents.get(runId) ?? []
      return options?.afterIndex === undefined ? all : all.slice(options.afterIndex + 1)
    },
    async complete(runId, result) {
      const run = runs.get(runId) ?? fail('not_found', 'run')
      return setRun({ ...run, status: 'completed', finishedAt: now(), ...result }, run)
    },
    async fail(runId, reason, message) {
      const run = runs.get(runId) ?? fail('not_found', 'run')
      return setRun({ ...run, status: 'failed', failureReason: reason, failureMessage: message, finishedAt: now() }, run)
    },
    async cancel(principal, runId) {
      const run = runs.get(runId) ?? fail('not_found', 'run')
      requireMember(principal, run.workspaceId)
      if (['completed', 'failed', 'cancelled'].includes(run.status)) fail('conflict', `run is already ${run.status}`)
      return setRun({ ...run, status: 'cancelled', failureReason: 'cancelled', finishedAt: now() }, run)
    },
    async retry(principal, runId) {
      const run = runs.get(runId) ?? fail('not_found', 'run')
      const agent = agents.get(run.agentId) ?? fail('not_found', 'agent')
      if (!access.canRunAgent(principal, agent)) fail('forbidden', 'Access denies running this agent')
      if (!['failed', 'cancelled'].includes(run.status)) fail('conflict', 'only failed or cancelled runs can be retried')
      return runQueue.enqueue({ workspaceId: run.workspaceId, agentId: run.agentId, trigger: { kind: 'retry', previousRunId: run.id } })
    },
    async steer() { return false },
  }

  /** Simulated dispatcher reaction to an assignment (WS-B owns the real rule). */
  const dispatchAssignment = async (principal: Principal, issue: Issue): Promise<void> => {
    if (issue.status === 'backlog' || issue.assignee === null) return
    let agentId: AgentId | undefined
    if (issue.assignee.kind === 'agent') agentId = issue.assignee.agentId
    if (issue.assignee.kind === 'squad') agentId = squads.get(issue.assignee.squadId)?.leaderAgentId
    if (agentId === undefined) return
    const agent = agents.get(agentId) ?? fail('not_found', 'agent')
    if (!access.canRunAgent(principal, agent)) fail('forbidden', `Access denies running agent ${agent.name}`)
    await runQueue.enqueue({ workspaceId: issue.workspaceId, agentId, trigger: { kind: 'assignment', issueId: issue.id } })
  }

  // ── board ──────────────────────────────────────────────────────────────
  const board: TeamBoardService = {
    async createIssue(principal, workspaceId, input) {
      requireMember(principal, workspaceId)
      const number = (counters.get(workspaceId) ?? 0) + 1
      const issue: Issue = {
        id: id('iss'), workspaceId, number, title: input.title, description: input.description ?? '', status: input.status ?? 'todo',
        priority: input.priority ?? 'none', assignee: input.assignee ?? null, projectId: input.projectId ?? null, parentId: input.parentId ?? null,
        labelIds: [...input.labelIds ?? []], properties: {}, dueDate: null, createdBy: actorOf(principal),
        createdAt: now(), updatedAt: now(),
        position: `a${String(number).padStart(6, '0')}`,
      }
      if (issue.assignee?.kind === 'agent' || issue.assignee?.kind === 'squad') {
        // Enforce Access before committing (the decision belongs to the operation).
        const leader = issue.assignee.kind === 'agent' ? issue.assignee.agentId : squads.get(issue.assignee.squadId)?.leaderAgentId
        const agent = leader === undefined ? undefined : agents.get(leader)
        if (agent !== undefined && !access.canRunAgent(principal, agent)) fail('forbidden', `Access denies running agent ${agent.name}`)
      }
      counters.set(workspaceId, number)
      issues.set(issue.id, issue)
      const userId = userOf(principal)
      if (userId !== undefined) subscriptions.set(issue.id, new Set([userId]))
      emit('team/issue-created', issue, actorOf(principal))
      await recordActivity({ issueId: issue.id, actor: actorOf(principal), kind: 'created', data: {} })
      await dispatchAssignment(principal, issue)
      return issue
    },
    async updateIssue(principal, issueId, patch) {
      const previous = issues.get(issueId) ?? fail('not_found', 'issue')
      requireMember(principal, previous.workspaceId)
      const next: Issue = { ...previous, ...patch, updatedAt: now() }
      const assigneeChanged = patch.assignee !== undefined && JSON.stringify(patch.assignee) !== JSON.stringify(previous.assignee)
      if (assigneeChanged && next.assignee !== null && next.assignee.kind !== 'member') {
        const leader = next.assignee.kind === 'agent' ? next.assignee.agentId : squads.get(next.assignee.squadId)?.leaderAgentId
        const agent = leader === undefined ? undefined : agents.get(leader)
        if (agent !== undefined && !access.canRunAgent(principal, agent)) fail('forbidden', `Access denies running agent ${agent.name}`)
      }
      issues.set(issueId, next)
      emit('team/issue-updated', next, previous, actorOf(principal))
      if (patch.status !== undefined && patch.status !== previous.status) {
        await recordActivity({ issueId, actor: actorOf(principal), kind: 'status', data: { from: previous.status, to: patch.status } })
        notify(next, 'status', `${previous.status} → ${patch.status}`, userOf(principal))
      }
      if (assigneeChanged) {
        await recordActivity({ issueId, actor: actorOf(principal), kind: 'assigned', data: { assignee: next.assignee } })
        await dispatchAssignment(principal, next)
      }
      return next
    },
    async deleteIssue(principal, issueId) {
      const issue = issues.get(issueId) ?? fail('not_found', 'issue')
      requireMember(principal, issue.workspaceId)
      issues.delete(issueId)
      emit('team/issue-deleted', issue, actorOf(principal))
    },
    getIssue: issueId => issues.get(issueId),
    getIssueByKey(workspaceId, key) {
      const ws = workspaces.get(workspaceId)
      const match = /^([A-Z0-9]+)-(\d+)$/.exec(key)
      if (ws === undefined || match === null || match[1] !== ws.issuePrefix) return undefined
      return [...issues.values()].find(i => i.workspaceId === workspaceId && i.number === Number(match[2]))
    },
    listIssues(workspaceId, query = {}) {
      const items = [...issues.values()].filter(i => i.workspaceId === workspaceId
        && (query.status === undefined || query.status.includes(i.status))
        && (query.projectId === undefined || i.projectId === query.projectId)
        && (query.labelId === undefined || i.labelIds.includes(query.labelId))
        && (query.assignee === undefined || JSON.stringify(i.assignee) === JSON.stringify(query.assignee))
        && (query.text === undefined || i.title.toLowerCase().includes(query.text.toLowerCase())))
        .sort((a, b) => a.position.localeCompare(b.position))
      return page(items, query.cursor, query.limit)
    },
    async addComment(principal, issueId, input) {
      const issue = issues.get(issueId) ?? fail('not_found', 'issue')
      requireMember(principal, issue.workspaceId)
      const comment: Comment = {
        id: id('cmt'), issueId, workspaceId: issue.workspaceId, parentId: input.parentId ?? null, author: actorOf(principal), body: input.body,
        mentions: parseMentions(input.body), isNote: isNoteComment(input.body), createdAt: now(), editedAt: null,
      }
      comments.set(issueId, [...comments.get(issueId) ?? [], comment])
      emit('team/comment-created', comment, issue)
      notify(issue, 'comment', input.body.slice(0, 120), userOf(principal))
      if (!comment.isNote) {
        for (const mention of comment.mentions) {
          if (mention.kind !== 'agent') continue
          const agent = agents.get(mention.agentId)
          if (agent !== undefined && access.canRunAgent(principal, agent)) {
            await runQueue.enqueue({ workspaceId: issue.workspaceId, agentId: agent.id, trigger: { kind: 'mention', issueId, commentIds: [comment.id] } })
          }
        }
      }
      return comment
    },
    listComments: issueId => comments.get(issueId) ?? [],
    activity: issueId => activities.get(issueId) ?? [],
    recordActivity,
    async createProject(principal, workspaceId, input) {
      requireMember(principal, workspaceId)
      const project: Project = {
        description: '', status: 'planned', priority: 'none', lead: null, resources: [], startDate: null, targetDate: null,
        ...input, id: id('prj'), workspaceId, createdAt: now(),
      }
      projects.set(project.id, project)
      return project
    },
    async updateProject(principal, projectId, patch) {
      const project = projects.get(projectId) ?? fail('not_found', 'project')
      requireMember(principal, project.workspaceId)
      const next = { ...project, ...patch, id: project.id, workspaceId: project.workspaceId }
      projects.set(projectId, next)
      return next
    },
    getProject: projectId => projects.get(projectId),
    listProjects: workspaceId => [...projects.values()].filter(p => p.workspaceId === workspaceId),
    listLabels: workspaceId => labels.get(workspaceId) ?? [],
    async createLabel(principal, workspaceId, input) {
      requireMember(principal, workspaceId)
      const label: Label = { id: id('lbl') as Label['id'], workspaceId, ...input }
      labels.set(workspaceId, [...labels.get(workspaceId) ?? [], label])
      return label
    },
    async deleteLabel(principal, labelId) {
      for (const [workspaceId, list] of labels) {
        if (!list.some(l => l.id === labelId)) continue
        requireMember(principal, workspaceId as WorkspaceId)
        labels.set(workspaceId, list.filter(l => l.id !== labelId))
      }
    },
    async moveIssue(principal, issueId, move) {
      return board.updateIssue(principal, issueId, move.status === undefined ? {} : { status: move.status })
    },
    revisionOf: issueId => issues.has(issueId) ? 0 : undefined,
    listSubIssues: issueId => [...issues.values()].filter(i => i.parentId === issueId),
    issueKey: issue => `${workspaces.get(issue.workspaceId)?.issuePrefix ?? 'ISSUE'}-${issue.number}`,
    getComment: commentId => [...comments.values()].flat().find(c => c.id === commentId),
    projectProgress(projectId) {
      const byCategory = { unstarted: 0, started: 0, done: 0, closed: 0 }
      const list = [...issues.values()].filter(i => i.projectId === projectId)
      for (const issue of list) byCategory[ISSUE_STATUS_CATEGORY[issue.status]]++
      const countable = list.length - byCategory.closed
      return { total: list.length, byCategory, ratio: countable === 0 ? 0 : byCategory.done / countable }
    },
    subscribers: issueId => [...subscriptions.get(issueId) ?? []] as UserId[],
    async subscribe(principal, issueId, subscribed) {
      const userId = userOf(principal) ?? fail('forbidden', 'members only')
      const set = subscriptions.get(issueId) ?? new Set()
      if (subscribed) set.add(userId)
      else set.delete(userId)
      subscriptions.set(issueId, set)
    },
    inbox(userId, workspaceId, options = {}) {
      const archived = options.archived ?? false
      const items = inboxItems.filter(i => i.userId === userId && i.workspaceId === workspaceId && i.archived === archived).reverse()
      return page(items, options.cursor)
    },
    async markInbox(userId, itemIds, patch) {
      for (const [i, item] of inboxItems.entries()) {
        if (item.userId === userId && itemIds.includes(item.id)) inboxItems[i] = { ...item, ...patch }
      }
    },
  }

  // ── agents, squads, skills ─────────────────────────────────────────────
  const directory: TeamAgentDirectory = {
    listAgents: (workspaceId, principal) =>
      [...agents.values()].filter(a => a.workspaceId === workspaceId && access.canViewAgent(principal, a)),
    getAgent: agentId => agents.get(agentId),
    async createAgent(principal, workspaceId, input) {
      requireMember(principal, workspaceId)
      const ownerId = userOf(principal) ?? fail('forbidden', 'members only')
      const agent: AgentDefinition = { ...input, id: id('agt'), workspaceId, ownerId, archived: false, createdAt: now(), updatedAt: now() }
      agents.set(agent.id, agent)
      emit('team/agent-changed', agent)
      return agent
    },
    async updateAgent(principal, agentId, patch) {
      const agent = agents.get(agentId) ?? fail('not_found', 'agent')
      if (!access.canEditAgent(principal, agent)) fail('forbidden', 'cannot edit this agent')
      const next = { ...agent, ...patch, id: agent.id, workspaceId: agent.workspaceId, ownerId: agent.ownerId, updatedAt: now() }
      agents.set(agentId, next)
      emit('team/agent-changed', next)
      return next
    },
    async setArchived(principal, agentId, archived) {
      const agent = agents.get(agentId) ?? fail('not_found', 'agent')
      if (!access.canEditAgent(principal, agent)) fail('forbidden', 'cannot edit this agent')
      const next = { ...agent, archived }
      agents.set(agentId, next)
      emit('team/agent-changed', next)
    },
    listSquads: workspaceId => [...squads.values()].filter(s => s.workspaceId === workspaceId),
    getSquad: squadId => squads.get(squadId),
    async createSquad(principal, workspaceId, input) {
      requireMember(principal, workspaceId)
      const squad: Squad = {
        ...input, instructions: input.instructions ?? '', id: id('sqd'), workspaceId, createdBy: userOf(principal) ?? fail('forbidden', 'members only'),
        archived: false, createdAt: now(),
      }
      squads.set(squad.id, squad)
      emit('team/squad-changed', squad)
      return squad
    },
    async updateSquad(principal, squadId, patch) {
      const squad = squads.get(squadId) ?? fail('not_found', 'squad')
      requireMember(principal, squad.workspaceId)
      const next = { ...squad, ...patch }
      squads.set(squadId, next)
      emit('team/squad-changed', next)
      return next
    },
    async archiveSquad(principal, squadId) {
      const squad = squads.get(squadId) ?? fail('not_found', 'squad')
      requireMember(principal, squad.workspaceId)
      squads.set(squadId, { ...squad, archived: true })
    },
    listSkills: workspaceId => [...skills.values()].filter(s => s.workspaceId === workspaceId),
    getSkill: skillId => skills.get(skillId),
    async upsertSkill(principal, workspaceId, input) {
      requireMember(principal, workspaceId)
      const skill: Skill = {
        ...input, id: input.id ?? id('skl'), workspaceId,
        createdBy: userOf(principal) ?? fail('forbidden', 'members only'), updatedAt: now(),
      }
      skills.set(skill.id, skill)
      return skill
    },
    async importSkill(principal, workspaceId, from) {
      const name = from.kind === 'url' ? (from.url.split('/').pop() ?? 'imported').toLowerCase().replace(/[^a-z0-9-]/g, '-') : 'archive-skill'
      const skill = await directory.upsertSkill(principal, workspaceId, {
        name, description: `Imported from ${from.kind}`, files: { 'SKILL.md': `# ${name}\n` },
        source: from.kind === 'url' ? { kind: 'url', url: from.url } : { kind: 'archive' },
      })
      return skill
    },
    async deleteSkill(principal, skillId) {
      const skill = skills.get(skillId) ?? fail('not_found', 'skill')
      requireMember(principal, skill.workspaceId)
      skills.delete(skillId)
    },
    async refreshSkill(principal, skillId) {
      const skill = skills.get(skillId) ?? fail('not_found', 'skill')
      requireMember(principal, skill.workspaceId)
      if (skill.source.kind !== 'url') fail('invalid', 'only URL skills can be refreshed')
      const next = { ...skill, updatedAt: now() }
      skills.set(skillId, next)
      return next
    },
  }

  const dispatcher: TeamDispatcher = {
    async previewCommentTriggers(principal, issueId, body) {
      const issue = issues.get(issueId) ?? fail('not_found', 'issue')
      if (isNoteComment(body)) return []
      return parseMentions(body).flatMap((mention) => {
        if (mention.kind !== 'agent') return []
        const agent = agents.get(mention.agentId)
        if (agent === undefined || agent.workspaceId !== issue.workspaceId) return []
        return [{ agentId: agent.id, via: 'mention' as const, blockedReason: access.canRunAgent(principal, agent) ? null : 'Access does not allow you to run this agent' }]
      })
    },
    async buildAssignment() { return fail('unavailable', 'fake dispatcher does not build assignments') },
    async writeBack() {},
  }

  const chat: TeamChatService = {
    async create(principal, workspaceId, agentId, options = {}) {
      requireMember(principal, workspaceId)
      const session: ChatSession = {
        id: id('cht'), workspaceId, agentId, ownerId: userOf(principal) ?? fail('forbidden', 'members only'), title: options.title ?? '',
        projectId: options.projectId ?? null, pinned: false, archived: false, contextStartIndex: 0, channelBinding: null, createdAt: now(),
      }
      chats.set(session.id, session)
      return session
    },
    get: chatId => chats.get(chatId),
    list: (principal, workspaceId) => [...chats.values()].filter(c => c.workspaceId === workspaceId && c.ownerId === userOf(principal)),
    async send(principal, chatSessionId, text, attachmentIds = []) {
      const session = chats.get(chatSessionId) ?? fail('not_found', 'chat')
      const agent = agents.get(session.agentId) ?? fail('not_found', 'agent')
      if (!access.canRunAgent(principal, agent)) fail('forbidden', 'Access denies running this agent')
      const list = chatMessages.get(chatSessionId) ?? []
      const message: ChatMessage = {
        id: id('msg'), chatSessionId, index: list.length, author: actorOf(principal), text, attachmentIds: [...attachmentIds], runId: null, at: now(),
      }
      const run = await runQueue.enqueue({ workspaceId: session.workspaceId, agentId: agent.id, trigger: { kind: 'chat', chatSessionId, messageId: message.id } })
      const stored = { ...message, runId: run.id }
      chatMessages.set(chatSessionId, [...list, stored])
      emit('team/chat-message', stored)
      return { message: stored, run }
    },
    messages: chatId => chatMessages.get(chatId) ?? [],
    async clearContext(_principal, chatSessionId) {
      const session = chats.get(chatSessionId) ?? fail('not_found', 'chat')
      chats.set(chatSessionId, { ...session, contextStartIndex: (chatMessages.get(chatSessionId) ?? []).length })
    },
    async update(_principal, chatSessionId, patch) {
      const session = chats.get(chatSessionId) ?? fail('not_found', 'chat')
      if (patch.projectId !== undefined && patch.projectId !== null && projects.get(patch.projectId)?.workspaceId !== session.workspaceId) {
        fail('not_found', 'project')
      }
      const next = { ...session, ...patch }
      chats.set(chatSessionId, next)
      return next
    },
    async appendReply(chatSessionId, author, text, runId) {
      const list = chatMessages.get(chatSessionId) ?? []
      const message: ChatMessage = { id: id('msg'), chatSessionId, index: list.length, author, text, attachmentIds: [], runId, at: now() }
      chatMessages.set(chatSessionId, [...list, message])
      emit('team/chat-message', message)
      return message
    },
    visibleMessages(chatSessionId, uptoIndex) {
      const start = chats.get(chatSessionId)?.contextStartIndex ?? 0
      return (chatMessages.get(chatSessionId) ?? []).filter(m => m.index >= start && (uptoIndex === undefined || m.index <= uptoIndex))
    },
  }

  const runtimeRegistry: TeamRuntimeRegistry = {
    list: workspaceId => [...runtimes.values()].filter(r => r.workspaceId === workspaceId),
    get: runtimeId => runtimes.get(runtimeId),
    async handleDaemonRequest() { return { ok: true } },
    notify: () => false,
    attachDaemon: () => () => {},
    async setVisibility(principal, runtimeId, visibility) {
      const runtime = runtimes.get(runtimeId) ?? fail('not_found', 'runtime')
      if (userOf(principal) !== runtime.ownerId) fail('forbidden', 'only the runtime owner can change visibility')
      const next = { ...runtime, visibility }
      runtimes.set(runtimeId, next)
      emit('team/runtime-changed', next)
      return next
    },
  }

  const deliveries = new Map<string, WebhookDelivery[]>()
  /** Drafts → stored triggers; an existing webhook id keeps its token and secret (contract update semantics). */
  const mintTriggers = (
    drafts: readonly AutopilotTriggerDraft[], existing: readonly AutopilotTrigger[], webhookTokens: Record<string, string>,
  ): AutopilotTrigger[] => drafts.map((draft): AutopilotTrigger => {
    const triggerId = (draft.id ?? id('trg')) as AutopilotTrigger['id']
    if (draft.kind === 'schedule') return { id: triggerId, kind: 'schedule', cron: draft.cron, timeZone: draft.timeZone, enabled: draft.enabled ?? true }
    const kept = existing.find(t => t.id === triggerId && t.kind === 'webhook')
    const filters = (draft.filters ?? []).map(f => ({ event: f.event, actions: f.actions ?? [] }))
    if (kept !== undefined && kept.kind === 'webhook') return { ...kept, filters, enabled: draft.enabled ?? true }
    const token = randomUUID().replaceAll('-', '')
    webhookTokens[triggerId] = token
    return {
      id: triggerId, kind: 'webhook', tokenHash: `sha256:${token.length}${token.slice(0, 12)}`, tokenHint: token.slice(-4), signingSecretRef: null,
      filters, enabled: draft.enabled ?? true,
    }
  })
  const setAutopilot = (autopilot: Autopilot): Autopilot => {
    autopilots.set(autopilot.id, autopilot)
    emit('team/autopilot-changed', autopilot)
    return autopilot
  }
  const autopilotService: TeamAutopilotService = {
    list: workspaceId => [...autopilots.values()].filter(a => a.workspaceId === workspaceId),
    get: autopilotId => autopilots.get(autopilotId),
    async create(principal, workspaceId, input) {
      requireMember(principal, workspaceId)
      const webhookTokens: Record<string, string> = {}
      const triggers = mintTriggers(input.triggers, [], webhookTokens)
      const autopilot: Autopilot = {
        ...input, triggers, id: id('apl'), workspaceId, createdBy: userOf(principal) ?? fail('forbidden', 'members only'), createdAt: now(),
        status: 'active', pausedReason: null,
      }
      setAutopilot(autopilot)
      const hook = triggers.find(t => t.kind === 'webhook')
      if (hook !== undefined) {
        // One recorded delivery per webhook autopilot, so the deliveries/replay routes have data.
        deliveries.set(autopilot.id, [{
          id: id('dlv') as WebhookDelivery['id'], autopilotId: autopilot.id, triggerId: hook.id, idempotencyKey: null, event: 'ping', payload: {},
          response: 'accepted', autopilotRunId: null, receivedAt: now(),
        }])
      }
      return { autopilot, webhookTokens }
    },
    async update(principal, autopilotId, patch) {
      const autopilot = autopilots.get(autopilotId) ?? fail('not_found', 'autopilot')
      requireMember(principal, autopilot.workspaceId)
      const { triggers: drafts, ...rest } = patch
      const triggers = drafts === undefined ? autopilot.triggers : mintTriggers(drafts, autopilot.triggers, {})
      const resumed = rest.status === 'active' ? { pausedReason: null } : {}
      return setAutopilot({ ...autopilot, ...rest, ...resumed, triggers, id: autopilot.id, workspaceId: autopilot.workspaceId })
    },
    async runNow(principal, autopilotId) {
      const autopilot = autopilots.get(autopilotId) ?? fail('not_found', 'autopilot')
      requireMember(principal, autopilot.workspaceId)
      const run: AutopilotRun = {
        id: id('apr') as AutopilotRun['id'], autopilotId: autopilot.id, triggerId: null, source: 'manual', status: 'accepted', reason: null, issueId: null, runId: null, at: now(),
      }
      autopilotRuns.set(autopilotId, [...autopilotRuns.get(autopilotId) ?? [], run])
      emit('team/autopilot-run', run)
      return run
    },
    async rotateWebhookToken(principal, autopilotId, triggerId) {
      const autopilot = autopilots.get(autopilotId) ?? fail('not_found', 'autopilot')
      requireAdmin(principal, autopilot.workspaceId)
      const token = randomUUID().replaceAll('-', '')
      setAutopilot({
        ...autopilot,
        triggers: autopilot.triggers.map(t => t.id === triggerId && t.kind === 'webhook' ? { ...t, tokenHint: token.slice(-4) } : t),
      })
      return { token }
    },
    runs: autopilotId => [...autopilotRuns.get(autopilotId) ?? []].reverse(),
    async archive(principal, autopilotId) {
      return autopilotService.update(principal, autopilotId, { status: 'archived' })
    },
    async setSigningSecret(principal, autopilotId, triggerId, secret) {
      const autopilot = autopilots.get(autopilotId) ?? fail('not_found', 'autopilot')
      requireMember(principal, autopilot.workspaceId)
      const next = {
        ...autopilot,
        triggers: autopilot.triggers.map(t => t.id === triggerId && t.kind === 'webhook' ? { ...t, signingSecretRef: secret === null ? null : 'team.hmac' } : t),
      }
      return setAutopilot(next)
    },
    deliveries: autopilotId => [...deliveries.get(autopilotId) ?? []],
    async replay(principal, deliveryId) {
      const delivery = [...deliveries.values()].flat().find(d => d.id === deliveryId) ?? fail('not_found', 'delivery')
      const autopilot = autopilots.get(delivery.autopilotId) ?? fail('not_found', 'autopilot')
      requireMember(principal, autopilot.workspaceId)
      const run: AutopilotRun = {
        id: id('apr') as AutopilotRun['id'], autopilotId: autopilot.id, triggerId: delivery.triggerId, source: 'replay', status: 'accepted', reason: null,
        issueId: null, runId: null, at: now(),
      }
      autopilotRuns.set(autopilot.id, [...autopilotRuns.get(autopilot.id) ?? [], run])
      emit('team/autopilot-run', run)
      return run
    },
    nextRuns: autopilotId => Object.fromEntries((autopilots.get(autopilotId)?.triggers ?? [])
      .filter(t => t.kind === 'schedule').map(t => [t.id, '2026-10-12T01:00:00.000Z'])),
    triggerContext: () => undefined,
    async receiveWebhook() {
      return { httpStatus: 404, body: { error: { code: 'not_found', message: 'unknown webhook' } } }
    },
    previewSchedule(cron, _timeZone, count = 5) {
      if (cron.trim().split(/\s+/).length !== 5) fail('invalid', 'cron must have five fields')
      const base = Date.UTC(2026, 9, 10, 0, 0, 0)
      return Array.from({ length: count }, (_, i) => new Date(base + (i + 1) * 3_600_000).toISOString())
    },
  }

  const vcs: TeamVcsService = {
    registerProvider: () => () => {},
    connections: workspaceId => [...vcsConnections.values()].filter(c => c.workspaceId === workspaceId),
    async connect(principal, workspaceId, input) {
      requireAdmin(principal, workspaceId)
      const connection: VcsConnection = {
        id: id('vcs'), workspaceId, provider: input.provider, baseUrl: input.baseUrl, tokenRef: 'team.vcs.token', webhookSecretRef: 'team.vcs.secret',
        settings: { autoLinkPrs: true, showPrSidebar: true, mirrorCiAndMergeability: true, coAuthoredBy: false, statusOnAllMerged: 'done' },
        createdBy: userOf(principal) ?? fail('forbidden', 'members only'), createdAt: now(),
      }
      vcsConnections.set(connection.id, connection)
      return { connection, webhookUrl: `https://team.example/api/team/hooks/vcs/${connection.id}`, webhookSecret: randomUUID() }
    },
    async disconnect(principal, connectionId) {
      const connection = vcsConnections.get(connectionId) ?? fail('not_found', 'connection')
      requireAdmin(principal, connection.workspaceId)
      vcsConnections.delete(connectionId)
    },
    pullRequestsForIssue: issueId => [...pullRequests.values()].filter(pr => pr.linkedIssueIds.includes(issueId)),
    async linkManually(principal, issueId, prUrl) {
      const issue = issues.get(issueId) ?? fail('not_found', 'issue')
      requireMember(principal, issue.workspaceId)
      const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(prUrl)
      const pr: PullRequest = {
        id: id('pr') as PullRequest['id'], connectionId: [...vcsConnections.values()].find(c => c.workspaceId === issue.workspaceId)?.id ?? id('vcs'), provider: 'github', repo: match?.[1] ?? 'unknown/repo', number: Number(match?.[2] ?? 1),
        url: prUrl, title: `PR ${match?.[2] ?? 1}`, author: 'someone', branch: 'feature', state: 'open', additions: 10, deletions: 2, ci: 'pending',
        mergeable: 'clean', linkedIssueIds: [issueId], excludedIssueIds: [], updatedAt: now(),
      }
      pullRequests.set(pr.id, pr)
      emit('team/pull-request-changed', pr)
      return pr
    },
    async unlink(principal, issueId, prId) {
      const pr = pullRequests.get(prId) ?? fail('not_found', 'pull request')
      const issue = issues.get(issueId) ?? fail('not_found', 'issue')
      requireMember(principal, issue.workspaceId)
      pullRequests.set(prId, {
        ...pr, linkedIssueIds: pr.linkedIssueIds.filter(i => i !== issueId), excludedIssueIds: [...pr.excludedIssueIds, issueId],
      })
    },
    async receiveWebhook() {
      return { httpStatus: 404, body: { error: { code: 'not_found', message: 'unknown connection' } } }
    },
    async refresh(prId) {
      const pr = pullRequests.get(prId) ?? fail('not_found', 'pull request')
      const next = { ...pr, ci: 'success' as const, updatedAt: now() }
      pullRequests.set(prId, next)
      emit('team/pull-request-changed', next)
      return next
    },
    async updateSettings(principal, connectionId, patch) {
      const connection = vcsConnections.get(connectionId) ?? fail('not_found', 'connection')
      requireAdmin(principal, connection.workspaceId)
      const next = { ...connection, settings: { ...connection.settings, ...patch } } as VcsConnection
      vcsConnections.set(connectionId, next)
      return next
    },
    pullRequests: connectionId => [...pullRequests.values()].filter(pr => pr.connectionId === connectionId),
    getPullRequest: prId => pullRequests.get(prId),
    providerKinds: () => ['github', 'gitlab', 'gitea', 'forgejo'],
    webhookUrl: connectionId => `https://team.example/api/team/hooks/vcs/${connectionId}`,
    async rotateWebhookSecret(principal, connectionId) {
      const connection = vcsConnections.get(connectionId) ?? fail('not_found', 'connection')
      requireAdmin(principal, connection.workspaceId)
      return { webhookSecret: randomUUID() }
    },
    repositories(connectionId) {
      const prs = [...pullRequests.values()].filter(pr => pr.connectionId === connectionId)
      const repos = [...new Set(prs.map(pr => pr.repo))].sort()
      return repos.map((repo) => {
        const mine = prs.filter(pr => pr.repo === repo)
        return {
          connectionId, repo, url: repositoryUrlOf(mine[0]!.url, repo),
          firstSeenAt: mine[0]!.updatedAt, lastEventAt: mine.at(-1)!.updatedAt,
          pullRequestCount: mine.length, openPullRequestCount: mine.filter(pr => pr.state === 'open' || pr.state === 'draft').length,
        }
      })
    },
  }

  const channelService: TeamChannelService = {
    registerProvider: () => () => {},
    installations: workspaceId => [...channels.values()].filter(c => c.workspaceId === workspaceId),
    async install(principal, workspaceId, input) {
      requireAdmin(principal, workspaceId)
      const { secrets, ...rest } = input
      const installation: ChannelInstallation = {
        ...rest, credentialRefs: { ...rest.credentialRefs, ...Object.fromEntries(Object.keys(secrets).map(k => [k, `team.channel.${k}`])) },
        id: id('chn'), workspaceId, createdBy: userOf(principal) ?? fail('forbidden', 'members only'), createdAt: now(), enabled: true,
      }
      channels.set(installation.id, installation)
      return installation
    },
    async uninstall(principal, installationId) {
      const installation = channels.get(installationId) ?? fail('not_found', 'channel')
      requireAdmin(principal, installation.workspaceId)
      channels.delete(installationId)
    },
    getInstallation: installationId => channels.get(installationId),
    providerKinds: () => ['slack', 'lark', 'dingtalk', 'wecom', 'telegram'],
    async setEnabled(principal, installationId, enabled) {
      const installation = channels.get(installationId) ?? fail('not_found', 'channel')
      requireAdmin(principal, installation.workspaceId)
      const next = { ...installation, enabled }
      channels.set(installationId, next)
      return next
    },
    async bindUser(principal, installationId, externalUserId, userId) {
      const installation = channels.get(installationId) ?? fail('not_found', 'channel')
      requireAdmin(principal, installation.workspaceId)
      bindings.set(`${installationId}\u0000${externalUserId}`, { installationId, externalUserId, userId, boundAt: now() })
    },
    async redeemBindingCode(principal, code) {
      if (code !== 'ABCD-EFGH') fail('not_found', 'unknown or already used binding code')
      const installation = [...channels.values()][0] ?? fail('not_found', 'channel')
      requireMember(principal, installation.workspaceId)
      return { installationId: installation.id, externalUserId: 'ext_1' }
    },
    boundUser: (installationId, externalUserId) => bindings.get(`${installationId}\u0000${externalUserId}`)?.userId,
    async unbindUser(principal, installationId, externalUserId) {
      const installation = channels.get(installationId) ?? fail('not_found', 'channel')
      const key = `${installationId}\u0000${externalUserId}`
      if (bindings.get(key)?.userId !== userOf(principal)) requireAdmin(principal, installation.workspaceId)
      bindings.delete(key)
    },
    bindings(principal, installationId) {
      const installation = channels.get(installationId) ?? fail('not_found', 'channel')
      requireMember(principal, installation.workspaceId)
      const userId = userOf(principal)
      const role = userId === undefined ? undefined : roleOf(installation.workspaceId, userId)
      const all = role === 'owner' || role === 'admin'
      return [...bindings.values()].filter(b => b.installationId === installationId && (all || b.userId === userId))
    },
    async setAgent(principal, installationId, agentId) {
      const installation = channels.get(installationId) ?? fail('not_found', 'channel')
      requireAdmin(principal, installation.workspaceId)
      const agent = agents.get(agentId)
      if (agent === undefined || agent.workspaceId !== installation.workspaceId) fail('not_found', 'agent')
      if (agent.archived) fail('conflict', 'agent is archived')
      const next = { ...installation, agentId }
      channels.set(installationId, next)
      return next
    },
  }

  const addUser = (displayName: string, email = `${displayName.toLowerCase().replace(/\W+/g, '.')}@example.com`): { user: User; token: string } => {
    const user: User = { id: id('usr'), email, displayName, createdAt: now() }
    users.set(user.id, user)
    const token = `tok_${randomUUID().replaceAll('-', '')}`
    tokens.set(token, { kind: 'user', userId: user.id })
    return { user, token }
  }
  const localOwner = addUser('Local Owner', 'owner@localhost').user

  const auth: TeamAuthService = {
    async authenticate(headers) {
      const raw = headers['authorization']
      const authorization = Array.isArray(raw) ? raw[0] : raw
      const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined
      const cookieRaw = headers['cookie']
      const cookie = (Array.isArray(cookieRaw) ? cookieRaw[0] : cookieRaw)?.match(/(?:^|;\s*)dsh_team_session=([^;]+)/)?.[1]
      const token = bearer ?? cookie
      return token === undefined ? null : tokens.get(token) ?? null
    },
    getUser: userId => users.get(userId),
    async ensureLocalOwner() { return localOwner },
    async issueApiToken(userId) {
      const token = `tok_${randomUUID().replaceAll('-', '')}`
      tokens.set(token, { kind: 'user', userId })
      return { token, tokenId: id('tkn') }
    },
    async revokeApiToken() {},
    async issueDaemonToken(userId, machineLabel) {
      const token = `dmn_${randomUUID().replaceAll('-', '')}`
      tokens.set(token, { kind: 'daemon', userId, machineId: machineLabel })
      return { token }
    },
    async issueRunToken(run) {
      const token = `run_${randomUUID().replaceAll('-', '')}`
      tokens.set(token, { kind: 'agent-run', agentId: run.agentId, runId: run.id, workspaceId: run.workspaceId })
      return token
    },
    async revokeRunToken() {},
    async createUser(input) { return addUser(input.displayName, input.email).user },
    findUserByEmail: email => [...users.values()].find(u => u.email === email),
    async setPassword() {},
    async loginWithPassword() { return fail('unauthenticated', 'password login is not faked') },
    async requestMagicLink() { return null },
    async consumeMagicLink() { return fail('unauthenticated', 'magic links are not faked') },
    async logout() {},
  }

  const workspaceService: TeamWorkspaceService = {
    list: principal => [...workspaces.values()].filter(ws => principal.kind === 'agent-run' ? ws.id === principal.workspaceId : roleOf(ws.id, principal.userId) !== undefined),
    get: workspaceId => workspaces.get(workspaceId),
    async create(principal, input) {
      const userId = userOf(principal) ?? fail('forbidden', 'members only')
      if ([...workspaces.values()].some(ws => ws.slug === input.slug)) fail('conflict', 'slug already taken')
      const ws: Workspace = { ...input, id: id('wsp'), description: '', context: '', createdAt: now(), archived: false }
      workspaces.set(ws.id, ws)
      memberships.set(ws.id, [{ workspaceId: ws.id, userId, role: 'owner', joinedAt: now() }])
      labels.set(ws.id, [{ id: id('lbl'), workspaceId: ws.id, name: 'bug', color: '#d73a4a' }])
      return ws
    },
    async update(principal, workspaceId, patch) {
      const ws = workspaces.get(workspaceId) ?? fail('not_found', 'workspace')
      requireAdmin(principal, workspaceId)
      const next = { ...ws, ...patch }
      workspaces.set(workspaceId, next)
      return next
    },
    members: workspaceId => memberships.get(workspaceId) ?? [],
    roleOf,
    getBySlug: slug => [...workspaces.values()].find(ws => ws.slug === slug),
    invitations: workspaceId => invitations.filter(i => i.workspaceId === workspaceId && !i.revoked && i.acceptedAt === null),
    async acceptInvitation() {},
    async revokeInvitation(principal, invitationId) {
      const index = invitations.findIndex(i => i.id === invitationId)
      const invitation = invitations[index] ?? fail('not_found', 'invitation')
      requireAdmin(principal, invitation.workspaceId)
      invitations[index] = { ...invitation, revoked: true }
    },
    async invite(principal, workspaceId, email, role) {
      requireAdmin(principal, workspaceId)
      const invitation: Invitation = {
        id: id('inv'), workspaceId, email, role, invitedBy: userOf(principal) ?? fail('forbidden', 'members only'), createdAt: now(),
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), acceptedAt: null, revoked: false,
      }
      invitations.push(invitation)
      return { invitationId: invitation.id }
    },
    async setRole(principal, workspaceId, userId, role) {
      requireAdmin(principal, workspaceId)
      const list = memberships.get(workspaceId) ?? []
      const target = list.find(m => m.userId === userId) ?? fail('not_found', 'member')
      const actorRole = roleOf(workspaceId, userOf(principal)!)
      if ((role === 'owner' || target.role === 'owner') && actorRole !== 'owner') fail('forbidden', 'only owners can change owners')
      if (target.role === 'owner' && role !== 'owner' && list.filter(m => m.role === 'owner').length === 1) fail('conflict', 'a workspace needs an owner')
      memberships.set(workspaceId, list.map(m => m.userId === userId ? { ...m, role } : m))
    },
    async removeMember(principal, workspaceId, userId) {
      requireAdmin(principal, workspaceId)
      const list = memberships.get(workspaceId) ?? []
      const target = list.find(m => m.userId === userId) ?? fail('not_found', 'member')
      if (target.role === 'owner' && list.filter(m => m.role === 'owner').length === 1) fail('conflict', 'a workspace needs an owner')
      memberships.set(workspaceId, list.filter(m => m.userId !== userId))
    },
  }

  return {
    services: {
      teamAuth: auth, teamWorkspaces: workspaceService, teamAccess: access, teamBoard: board, teamAgents: directory, teamRuns: runQueue,
      teamDispatch: dispatcher, teamChat: chat, teamRuntimes: runtimeRegistry, teamAutopilots: autopilotService, teamVcs: vcs,
      teamChannels: channelService,
    },
    addUser,
    addRunToken(agentId, workspaceId) {
      const token = `run_${randomUUID().replaceAll('-', '')}`
      tokens.set(token, { kind: 'agent-run', agentId, runId: id('run'), workspaceId })
      return token
    },
    addWorkspace(owner, slug, prefix, extra = []) {
      const ws: Workspace = { id: id('wsp'), slug, name: slug, issuePrefix: prefix, description: '', context: '', createdAt: now(), archived: false }
      workspaces.set(ws.id, ws)
      memberships.set(ws.id, [
        { workspaceId: ws.id, userId: owner.id, role: 'owner', joinedAt: now() },
        ...extra.map(m => ({ workspaceId: ws.id, userId: m.user.id, role: m.role, joinedAt: now() })),
      ])
      labels.set(ws.id, [{ id: id('lbl'), workspaceId: ws.id, name: 'bug', color: '#d73a4a' }])
      return ws
    },
    addRuntime(workspaceId, ownerId, models = ['deepseek/deepseek-chat', 'deepseek/deepseek-reasoner']) {
      const runtime: Runtime = {
        id: id('rtm'), workspaceId, ownerId, machineId: id('mch'), machineLabel: 'build-box', provider: 'dsh', profileName: null, cliVersion: '0.2.1',
        visibility: 'private', availability: 'online', lastHeartbeatAt: now(), maxConcurrentRuns: 20, models: [...models],
      }
      runtimes.set(runtime.id, runtime)
      return runtime
    },
    localOwner,
    state: { runs, runEvents, issues },
  }
}

/** Ids helper for tests. */
export type { IssueId }
