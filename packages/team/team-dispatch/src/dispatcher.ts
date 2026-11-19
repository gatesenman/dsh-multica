/**
 * Trigger routing, assignment building, and write-back (`ctx.teamDispatch`).
 *
 * Listens to board events (`team/issue-created`, `team/issue-updated`,
 * `team/comment-created`) and run events (`team/run-changed`), turns them into
 * queue operations, renders self-contained run assignments, and writes each
 * finished run back to its trigger context exactly once.
 * @module @deepseek-ai/dsh-team-dispatch/src/dispatcher
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  AUTO_RETRYABLE_REASONS, parseMentions, RunAssignment, TeamError, isNoteComment,
} from '@deepseek-ai/dsh-team-contracts'
import type {
  Actor, AgentDefinition, AgentId, Assignee, AutopilotRunId, Comment, CommentId, Issue, IssueId, Principal, Run,
  RunTrigger, Runtime, Squad, SquadId, TeamChatService, TeamDispatcher, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { teamDispatchDomain } from './spec.ts'
import { planCommentTriggers } from './triggers.ts'
import type { PlannableComment, PlannedTrigger } from './triggers.ts'
import { renderChatPrompt, renderIssuePrompt, renderSquadProtocol, renderSystemPrompt } from './prompt.ts'
import type { NameOf } from './prompt.ts'

type RosterEntry = Parameters<typeof renderSquadProtocol>[2][number]

export interface DispatcherConfig {
  /** Base URL agents use to reach the team API (`DSH_TEAM_SERVER_URL`). */
  serverUrl?: string
}

/** One entry of `previewCommentTriggers`. */
export interface TriggerPreview {
  agentId: AgentId
  via: 'mention' | 'assignee' | 'squad-leader' | 'reply'
  blockedReason: string | null
}

const ISSUE_ACTIVE_STATUSES = new Set(['todo', 'in_progress'])

export class TeamDispatcherService extends Service implements TeamDispatcher {
  static inject = ['storageDomain', 'teamAgents', 'teamRuns', 'teamBoard', 'teamAccess', 'teamAuth', 'teamChat']

  private domain?: Domain<typeof teamDispatchDomain>
  private readonly serverUrl: string
  private tail: Promise<unknown> = Promise.resolve()
  private readonly inflight = new Set<string>()

  constructor(ctx: Context, config: DispatcherConfig = {}) {
    super(ctx, 'teamDispatch')
    this.serverUrl = config.serverUrl ?? 'http://127.0.0.1:4096'
    ctx.on('team/issue-created', (issue, actor) => this.guard('issue-created', () => this.onIssue(issue, undefined, actor)))
    ctx.on('team/issue-updated', (issue, previous, actor) => this.guard('issue-updated', () => this.onIssue(issue, previous, actor)))
    ctx.on('team/comment-created', (comment, issue) => this.guard('comment-created', () => this.onComment(comment, issue)))
    ctx.on('team/run-changed', (run, previous) => this.guard('run-changed', () => this.onRunChanged(run, previous)))
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(teamDispatchDomain)
    this.ctx.effect(() => () => domain.close(), 'teamDispatch.domainClose')
    this.domain = domain
  }

  /**
   * Resolves once every event-driven dispatch started so far has settled.
   * Event listeners are fire-and-forget; tests and shutdown paths await this.
   * @returns resolution after the dispatch chain drained.
   */
  async idle(): Promise<void> {
    let seen: Promise<unknown>
    do {
      seen = this.tail
      await seen
    } while (seen !== this.tail)
  }

  // ── triggers ───────────────────────────────────────────────────────────────

  private async onIssue(issue: Issue, previous: Issue | undefined, actor: Actor): Promise<void> {
    if (issue.assignee === null || issue.assignee.kind === 'member') return
    if (issue.status === 'backlog' || issue.status === 'done' || issue.status === 'cancelled') return
    const assigneeChanged = previous === undefined || !sameAssignee(previous.assignee, issue.assignee)
    const leftBacklog = previous !== undefined && previous.status === 'backlog'
    if (!assigneeChanged && !leftBacklog) return
    const target = this.assigneeTarget(issue.assignee, issue.workspaceId)
    if (target === null) return
    const blocked = this.blockReason(target.agentId, issue.workspaceId, principalOf(actor, issue.workspaceId))
    if (blocked !== null) {
      this.ctx.logger.info(`team-dispatch: assignment of ${issue.id} to ${target.agentId} not run (${blocked})`)
      return
    }
    const trigger: RunTrigger = target.squadId === null
      ? { kind: 'assignment', issueId: issue.id }
      : { kind: 'squad-leader', issueId: issue.id, squadId: target.squadId, commentIds: [] }
    await this.ctx.teamRuns.enqueue({ workspaceId: issue.workspaceId, agentId: target.agentId, trigger })
  }

  private async onComment(comment: Comment, issue: Issue): Promise<void> {
    const principal = principalOf(comment.author, issue.workspaceId)
    for (const plan of this.plan(comment, issue)) {
      if (this.blockReason(plan.agentId, issue.workspaceId, principal) !== null) continue
      const commentIds = [comment.id] as [CommentId, ...CommentId[]]
      const trigger: RunTrigger = plan.via === 'squad-leader' && plan.squadId !== null
        ? { kind: 'squad-leader', issueId: issue.id, squadId: plan.squadId, commentIds }
        : plan.via === 'mention'
          ? { kind: 'mention', issueId: issue.id, commentIds }
          : { kind: 'reply', issueId: issue.id, commentIds }
      await this.ctx.teamRuns.enqueue({ workspaceId: issue.workspaceId, agentId: plan.agentId, trigger })
    }
  }

  async previewCommentTriggers(
    principal: Principal, issueId: IssueId, body: string, parentId: CommentId | null,
  ): Promise<readonly TriggerPreview[]> {
    const issue = this.ctx.teamBoard.getIssue(issueId)
    if (issue === undefined) throw new TeamError('not_found', `issue ${issueId} not found`)
    const draft: PlannableComment = {
      author: actorOf(principal), body, mentions: parseMentions(body), isNote: isNoteComment(body), parentId,
    }
    return this.plan(draft, issue).map(plan => ({
      agentId: plan.agentId, via: plan.via, blockedReason: this.blockReason(plan.agentId, issue.workspaceId, principal),
    }))
  }

  private plan(comment: PlannableComment, issue: Issue): PlannedTrigger[] {
    const board = this.ctx.teamBoard
    let comments: readonly Comment[] | undefined
    return planCommentTriggers(comment, issue, {
      getSquad: id => this.ctx.teamAgents.getSquad(id),
      getAgent: id => this.ctx.teamAgents.getAgent(id),
      getComment: (id) => {
        comments ??= board.listComments(issue.id)
        return comments.find(c => c.id === id)
      },
    })
  }

  /** Why a trigger would not run, or null when it would. */
  private blockReason(agentId: AgentId, workspaceId: WorkspaceId, principal: Principal | null): string | null {
    const agent = this.ctx.teamAgents.getAgent(agentId)
    if (agent === undefined || agent.workspaceId !== workspaceId) return 'agent_not_found'
    if (agent.archived) return 'agent_archived'
    if (principal !== null && !this.ctx.teamAccess.canRunAgent(principal, agent)) return 'access_denied'
    return null
  }

  private assigneeTarget(assignee: Assignee, workspaceId: WorkspaceId): { agentId: AgentId; squadId: SquadId | null } | null {
    if (assignee.kind === 'agent') return { agentId: assignee.agentId, squadId: null }
    if (assignee.kind === 'squad') {
      const squad = this.ctx.teamAgents.getSquad(assignee.squadId)
      if (squad === undefined || squad.archived || squad.workspaceId !== workspaceId) return null
      return { agentId: squad.leaderAgentId, squadId: squad.id }
    }
    return null
  }

  // ── assignment ─────────────────────────────────────────────────────────────

  async buildAssignment(run: Run, runtime: Runtime): Promise<RunAssignment> {
    const agent = this.ctx.teamAgents.getAgent(run.agentId)
    if (agent === undefined) throw new TeamError('not_found', `agent ${run.agentId} not found`)
    const skills = agent.skillIds.map(id => this.ctx.teamAgents.getSkill(id)).filter(s => s !== undefined)
    const workspace = this.ctx.get('teamWorkspaces')?.get(run.workspaceId)
    const trigger = this.rootTrigger(run)
    const issueId = issueIdOf(trigger)
    const issue = issueId === null ? undefined : this.ctx.teamBoard.getIssue(issueId)
    const squad = this.leadSquad(agent, trigger, issue)
    const squadProtocol = squad === undefined ? null : this.squadSection(squad, agent)
    const system = renderSystemPrompt({ agent, workspace, skills, squadProtocol })
    let user: string
    let projectId = issue?.projectId ?? null

    if (trigger.kind === 'chat') {
      const chat = this.chat().get(trigger.chatSessionId)
      if (chat === undefined) throw new TeamError('not_found', `chat ${trigger.chatSessionId} not found`)
      projectId = chat.projectId
      const upto = this.chat().messages(chat.id).find(m => m.id === trigger.messageId)?.index
      const visible = this.chat().visibleMessages(chat.id, upto)
      user = renderChatPrompt(visible, this.nameOf, projectId === null ? undefined : this.ctx.teamBoard.getProject(projectId))
    } else if (issue !== undefined) {
      const prefix = workspace?.issuePrefix ?? 'ISSUE'
      user = renderIssuePrompt({
        issueKey: `${prefix}-${issue.number}`,
        issue,
        project: issue.projectId === null ? undefined : this.ctx.teamBoard.getProject(issue.projectId),
        comments: this.ctx.teamBoard.listComments(issue.id),
        highlight: new Set(commentIdsOf(trigger)),
        reason: reasonText(trigger),
        nameOf: this.nameOf,
        ...(trigger.kind === 'autopilot' ? { runbook: this.runbookOf(run.workspaceId, trigger.autopilotRunId) ?? '' } : {}),
      })
    } else if (trigger.kind === 'autopilot') {
      const runbook = this.runbookOf(run.workspaceId, trigger.autopilotRunId)
      user = `An autopilot started this run. Follow the runbook.\n\n## Runbook\n\n${runbook ?? '(runbook unavailable)'}`
    } else {
      throw new TeamError('not_found', `run ${run.id}: trigger context is gone`)
    }

    const project = projectId === null ? undefined : this.ctx.teamBoard.getProject(projectId)
    let workdir: RunAssignment['workdir'] = { kind: 'fresh' }
    if (run.workdir !== null) {
      workdir = { kind: 'reuse', path: run.workdir }
    } else if (project !== undefined) {
      const local = project.resources.find(r => r.kind === 'local-directory' && r.machineId === runtime.machineId)
      const git = project.resources.find(r => r.kind === 'git')
      if (local !== undefined && local.kind === 'local-directory') workdir = { kind: 'local-directory', path: local.path }
      else if (git !== undefined && git.kind === 'git') workdir = git.ref === undefined ? { kind: 'git', url: git.url } : { kind: 'git', url: git.url, ref: git.ref }
    }
    const runToken = await this.ctx.teamAuth.issueRunToken(run)
    return RunAssignment.parse({ run, agent, skills, prompt: { system, user }, runToken, serverUrl: this.serverUrl, workdir })
  }

  /** The squad the agent leads in this run's context, if any. */
  private leadSquad(agent: AgentDefinition, trigger: RunTrigger, issue: Issue | undefined): Squad | undefined {
    const candidates: SquadId[] = []
    if (trigger.kind === 'squad-leader') candidates.push(trigger.squadId as SquadId)
    if (issue?.assignee?.kind === 'squad') candidates.push(issue.assignee.squadId)
    for (const id of candidates) {
      const squad = this.ctx.teamAgents.getSquad(id)
      if (squad !== undefined && !squad.archived && squad.leaderAgentId === agent.id) return squad
    }
    return undefined
  }

  private squadSection(squad: Squad, leader: AgentDefinition): string {
    const roster = squad.members.flatMap((m): RosterEntry[] => {
      if (m.kind === 'agent') {
        const a = this.ctx.teamAgents.getAgent(m.agentId)
        if (a === undefined || a.archived) return []
        return [{ label: a.name, mention: { kind: 'agent' as const, agentId: a.id }, role: m.role, human: false }]
      }
      const user = this.ctx.teamAuth.getUser(m.userId)
      return [{ label: user?.displayName ?? 'member', mention: { kind: 'member' as const, userId: m.userId }, role: m.role, human: true }]
    })
    return renderSquadProtocol(squad, leader, roster)
  }

  private runbookOf(workspaceId: WorkspaceId, autopilotRunId: AutopilotRunId): string | undefined {
    const autopilots = this.ctx.get('teamAutopilots')
    if (autopilots === undefined) return undefined
    if (typeof autopilots.triggerContext === 'function') {
      const context = autopilots.triggerContext(autopilotRunId)
      if (context !== undefined) return context.autopilot.workspaceId === workspaceId ? context.autopilot.runbook : undefined
    }
    for (const ap of autopilots.list(workspaceId)) {
      if (autopilots.runs(ap.id).some(r => r.id === autopilotRunId)) return ap.runbook
    }
    return undefined
  }

  private readonly nameOf: NameOf = (actor) => {
    switch (actor.kind) {
      case 'member': return this.ctx.teamAuth.getUser(actor.userId)?.displayName ?? 'member'
      case 'agent': return this.ctx.teamAgents.getAgent(actor.agentId)?.name ?? 'agent'
      case 'system': return `system (${actor.source})`
    }
  }

  // ── write-back ─────────────────────────────────────────────────────────────

  private async onRunChanged(run: Run, previous: Run | undefined): Promise<void> {
    if (run.status === 'running' && previous?.status !== 'running') {
      const issueId = issueIdOf(this.rootTrigger(run))
      const issue = issueId === null ? undefined : this.ctx.teamBoard.getIssue(issueId)
      if (issue !== undefined && issue.status === 'todo') {
        await this.ctx.teamBoard.updateIssue(runPrincipal(run), issue.id, { status: 'in_progress' })
      }
      return
    }
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') await this.writeBack(run)
  }

  async writeBack(run: Run): Promise<void> {
    if (run.status !== 'completed' && run.status !== 'failed' && run.status !== 'cancelled') {
      throw new TeamError('conflict', `run ${run.id} is ${run.status}; only finished runs are written back`)
    }
    // Idempotent: one write-back per run, durable across restarts.
    if (this.writebacks().get(run.id) !== undefined || this.inflight.has(run.id)) return
    this.inflight.add(run.id)
    try {
      await this.applyWriteBack(run)
      await this.writebacks().put(run.id, { runId: run.id, status: run.status, at: new Date().toISOString() })
    } finally {
      this.inflight.delete(run.id)
    }
  }

  private async applyWriteBack(run: Run): Promise<void> {
    const trigger = this.rootTrigger(run)
    const retrying = run.status === 'failed' && run.failureReason !== null
      && AUTO_RETRYABLE_REASONS.has(run.failureReason) && run.attempt < run.maxAttempts
    if (retrying) return // the retry attempt writes back instead
    const author: Actor = { kind: 'agent', agentId: run.agentId, runId: run.id }

    if (trigger.kind === 'chat') {
      if (run.status === 'completed') {
        await this.chat().appendReply(trigger.chatSessionId, author, run.resultSummary?.trim() || '(no reply)', run.id)
      } else if (run.status === 'failed') {
        await this.chat().appendReply(trigger.chatSessionId, { kind: 'system', source: 'team-dispatch' },
          `The run failed (${run.failureReason ?? 'unknown'}): ${run.failureMessage ?? ''}`.trim(), run.id)
      }
      return
    }

    const issueId = issueIdOf(trigger)
    if (issueId !== null && run.status === 'completed') {
      const issue = this.ctx.teamBoard.getIssue(issueId)
      if (issue !== undefined) {
        const body = run.resultSummary?.trim() || 'Run completed without a summary.'
        await this.ctx.teamBoard.addComment(runPrincipal(run), issue.id, { body, parentId: this.replyParent(trigger, issue.id) })
        const delegating = parseMentions(body).some(m => m.kind === 'agent' || m.kind === 'squad')
        const othersActive = this.ctx.teamRuns.list({ workspaceId: run.workspaceId, issueId: issue.id, active: true }).items
          .some(r => r.id !== run.id)
        const current = this.ctx.teamBoard.getIssue(issue.id)
        // On a squad issue only the leader hands the issue to review; member results go back to the leader.
        const squadMember = current?.assignee?.kind === 'squad'
          && this.ctx.teamAgents.getSquad(current.assignee.squadId)?.leaderAgentId !== run.agentId
        if (current !== undefined && ISSUE_ACTIVE_STATUSES.has(current.status) && !delegating && !othersActive && !squadMember) {
          await this.ctx.teamBoard.updateIssue(runPrincipal(run), issue.id, { status: 'in_review' })
        }
      }
    } else if (issueId !== null && run.status === 'failed') {
      await this.ctx.teamBoard.recordActivity({
        issueId, actor: author, kind: 'agent_run_failed', data: { runId: run.id, reason: run.failureReason, message: run.failureMessage },
      })
    }
    // Autopilot runs: team-autopilot derives the AutopilotRun outcome from `team/run-changed` itself
    // (CONTRACT-REQUESTS WS-D-4), so write-back has nothing to report for them.
  }

  /** Agent replies to mention/reply triggers go into the triggering comment's thread. */
  private replyParent(trigger: RunTrigger, issueId: IssueId): CommentId | null {
    if (trigger.kind !== 'mention' && trigger.kind !== 'reply') return null
    const first = trigger.commentIds[0]
    const comment = this.ctx.teamBoard.listComments(issueId).find(c => c.id === first)
    if (comment === undefined) return null
    return comment.parentId ?? comment.id
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /** Follow `retry` triggers back to the original context. */
  private rootTrigger(run: Run): RunTrigger {
    let trigger = run.trigger
    for (let hops = 0; trigger.kind === 'retry' && hops < 32; hops++) {
      const previous = this.ctx.teamRuns.get(trigger.previousRunId)
      if (previous === undefined) break
      trigger = previous.trigger
    }
    return trigger
  }

  private chat(): TeamChatService {
    return this.ctx.teamChat
  }

  private writebacks() {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team-dispatch is not initialized')
    return this.domain.table('writebacks')
  }

  /** Chain event-driven work so ordering is deterministic and failures are logged, not thrown into the emitter. */
  private guard(event: string, task: () => Promise<void>): void {
    const next = this.tail.then(task).catch((error: unknown) => {
      this.ctx.logger.warn(`team-dispatch: ${event} handling failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    this.tail = next
  }
}

function issueIdOf(trigger: RunTrigger): IssueId | null {
  switch (trigger.kind) {
    case 'assignment': case 'mention': case 'reply': case 'squad-leader': return trigger.issueId
    case 'autopilot': return trigger.issueId
    default: return null
  }
}

function commentIdsOf(trigger: RunTrigger): readonly CommentId[] {
  return trigger.kind === 'mention' || trigger.kind === 'reply' || trigger.kind === 'squad-leader' ? trigger.commentIds : []
}

function reasonText(trigger: RunTrigger): string {
  switch (trigger.kind) {
    case 'assignment': return 'You were assigned this issue. Work on it.'
    case 'mention': return 'You were mentioned in the comments marked [new]. Respond to them.'
    case 'reply': return 'There are new comments for you, marked [new]. Respond to them.'
    case 'squad-leader': return trigger.commentIds.length === 0
      ? 'Your squad was assigned this issue. Plan the work and delegate.'
      : 'There are new comments on your squad\'s issue, marked [new]. Decide the next step.'
    case 'autopilot': return 'An autopilot started this run for the issue below. Follow the runbook.'
    default: return 'Work on the issue below.'
  }
}

function sameAssignee(a: Assignee | null, b: Assignee | null): boolean {
  if (a === null || b === null) return a === b
  if (a.kind !== b.kind) return false
  switch (a.kind) {
    case 'member': return a.userId === (b as typeof a).userId
    case 'agent': return a.agentId === (b as typeof a).agentId
    case 'squad': return a.squadId === (b as typeof a).squadId
  }
}

/** The principal an actor acts as; `system` actors are trusted dispatch sources (no Access check). */
export function principalOf(actor: Actor, workspaceId: WorkspaceId): Principal | null {
  switch (actor.kind) {
    case 'member': return { kind: 'user', userId: actor.userId }
    case 'agent': return { kind: 'agent-run', agentId: actor.agentId, runId: actor.runId ?? '', workspaceId }
    case 'system': return null
  }
}

/** The actor a principal writes as. */
export function actorOf(principal: Principal): Actor {
  switch (principal.kind) {
    case 'user': return { kind: 'member', userId: principal.userId }
    case 'agent-run': return { kind: 'agent', agentId: principal.agentId, runId: principal.runId }
    case 'daemon': return { kind: 'member', userId: principal.userId }
  }
}

function runPrincipal(run: Run): Principal {
  return { kind: 'agent-run', agentId: run.agentId, runId: run.id, workspaceId: run.workspaceId }
}
