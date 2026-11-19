/**
 * `ctx.teamBoard`: the work graph over the `team_board` storage domain.
 *
 * Every mutation runs on one serial queue (so per-workspace numbering,
 * CAS checks, and subscription merges never interleave), writes durably, and
 * only then emits its `team/*` events in write order. Access is enforced in
 * each operation: members of the workspace (any role) and run tokens of that
 * workspace may write; daemons may not.
 * @module @deepseek-ai/dsh-team-board/src/board
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  ISSUE_STATUS_CATEGORY, IssueStatus as IssueStatusSchema, Label as LabelSchema, Project as ProjectSchema, TeamError,
  isNoteComment, parseMentions,
  type ActivityEntry, type Actor, type Assignee, type Autopilot, type Comment, type CommentId, type InboxItem, type InboxReason, type Issue,
  type IssueId, type IssueQuery, type IssueStatus, type Label, type LabelId, type Mention, type Page, type Principal,
  type Project, type ProjectId, type Run, type TeamBoardService, type UserId, type WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { keyBetween, POSITION_RE } from './fractional.ts'
import { boardDomainSpec, storedIssue, subscriptionKey, type SubscriptionRecord } from './spec.ts'
import type {
  IssueMove, IssueWriteOptions, ProjectProgress, StoredInboxItem, StoredIssue, SubscriptionReason, TeamBoardExtension,
} from './types.ts'

/** Statuses that hand an issue back to a person; run-failure inbox entries archive on entry. `blocked` is excluded on purpose. */
export const HAND_BACK_STATUSES: ReadonlySet<IssueStatus> = new Set(['in_review', 'done', 'cancelled'])

/** Default and maximum page sizes. */
export const ISSUE_PAGE_DEFAULT = 100
export const ISSUE_PAGE_MAX = 500
export const INBOX_PAGE_SIZE = 50

const STATUS_ORDER: readonly IssueStatus[] = IssueStatusSchema.options

type Emit = () => void
type IssuePatch = Parameters<TeamBoardService['updateIssue']>[2]

/** Serial job runner (one board-wide mutation lane). */
class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job)
    this.tail = next.catch(() => {})
    return next
  }
}

function pageOf<T>(items: readonly T[], cursor: string | undefined, limit: number): Page<T> {
  const start = cursor === undefined ? 0 : Number.parseInt(cursor, 10)
  if (!Number.isInteger(start) || start < 0) throw new TeamError('invalid', 'invalid cursor')
  const slice = items.slice(start, start + limit)
  const end = start + slice.length
  return { items: slice, nextCursor: end < items.length ? String(end) : null }
}

const sameAssignee = (a: Assignee | null, b: Assignee | null): boolean => JSON.stringify(a) === JSON.stringify(b)
const memberOf = (assignee: Assignee | null): UserId | undefined => assignee?.kind === 'member' ? assignee.userId : undefined
const strip = ({ revision: _revision, ...issue }: StoredIssue): Issue => issue

/** The board service (`ctx.teamBoard`). */
export class TeamBoard extends Service implements TeamBoardService, TeamBoardExtension {
  static inject = ['storageDomain', 'teamWorkspaces']

  private domain?: Domain<typeof boardDomainSpec>
  private readonly serial = new SerialQueue()

  constructor(ctx: Context) {
    super(ctx, 'teamBoard')
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(boardDomainSpec)
    this.ctx.effect(() => () => domain.close(), 'teamBoard.domainClose')
    this.domain = domain
    this.ctx.on('team/run-changed', (run, previous) => {
      if (run.status !== 'failed' || previous?.status === 'failed') return
      this.onRunFailed(run).catch((error: unknown) => this.ctx.logger.warn(error))
    })
    this.ctx.on('team/autopilot-changed', (autopilot) => {
      if (autopilot.status !== 'paused' || !autopilot.pausedReason?.startsWith('auto-paused')) return
      this.onAutopilotAutoPaused(autopilot).catch((error: unknown) => this.ctx.logger.warn(error))
    })
  }

  // ── plumbing ──────────────────────────────────────────────────────────────

  private get d(): Domain<typeof boardDomainSpec> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team board storage is not open')
    return this.domain
  }

  /**
   * Run one mutation exclusively; emit its buffered events only after every
   * write in it is durable.
   */
  private async mutate<T>(job: (emits: Emit[]) => Promise<T>): Promise<T> {
    const emits: Emit[] = []
    const result = await this.serial.run(() => job(emits))
    for (const emit of emits) {
      try {
        emit()
      } catch (error) {
        this.ctx.logger.warn(error)
      }
    }
    return result
  }

  private now(): string { return new Date().toISOString() }

  private actorFor(principal: Principal, workspaceId: WorkspaceId): Actor {
    if (!this.ctx.teamWorkspaces.get(workspaceId)) throw new TeamError('not_found', 'unknown workspace')
    switch (principal.kind) {
      case 'agent-run':
        if (principal.workspaceId !== workspaceId) throw new TeamError('forbidden', 'run token is bound to another workspace')
        return { kind: 'agent', agentId: principal.agentId, runId: principal.runId }
      case 'user':
        if (this.ctx.teamWorkspaces.roleOf(workspaceId, principal.userId) === undefined) {
          throw new TeamError('forbidden', 'not a member of this workspace')
        }
        return { kind: 'member', userId: principal.userId }
      case 'daemon':
        throw new TeamError('forbidden', 'daemon tokens cannot change the board')
    }
  }

  private isMember(workspaceId: WorkspaceId, userId: UserId): boolean {
    return this.ctx.teamWorkspaces.roleOf(workspaceId, userId) !== undefined
  }

  private requireIssue(issueId: IssueId): StoredIssue {
    const issue = this.d.table('issues').get(issueId)
    if (!issue) throw new TeamError('not_found', 'unknown issue')
    return issue
  }

  private column(workspaceId: WorkspaceId, status: IssueStatus, excluding?: IssueId): StoredIssue[] {
    const out: StoredIssue[] = []
    for (const [, issue] of this.d.table('issues').entries()) {
      if (issue.workspaceId === workspaceId && issue.status === status && issue.id !== excluding) out.push(issue)
    }
    return out.sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.number - b.number))
  }

  private endOfColumn(workspaceId: WorkspaceId, status: IssueStatus, excluding?: IssueId): string {
    const column = this.column(workspaceId, status, excluding)
    return keyBetween(column.at(-1)?.position ?? null, null)
  }

  private validateRefs(workspaceId: WorkspaceId, principal: Principal, input: {
    assignee?: Assignee | null | undefined
    projectId?: ProjectId | null | undefined
    parentId?: IssueId | null | undefined
    labelIds?: readonly LabelId[] | undefined
  }, self?: IssueId): void {
    const { assignee, projectId, parentId, labelIds } = input
    if (assignee) this.validateAssignee(workspaceId, principal, assignee)
    if (projectId) {
      const project = this.d.table('projects').get(projectId)
      if (!project || project.workspaceId !== workspaceId) throw new TeamError('invalid', 'unknown project')
    }
    if (parentId) {
      let cursor: IssueId | null = parentId
      for (let depth = 0; cursor !== null; depth++) {
        if (cursor === self) throw new TeamError('invalid', 'an issue cannot be its own ancestor')
        const parent = this.d.table('issues').get(cursor)
        if (!parent || parent.workspaceId !== workspaceId) throw new TeamError('invalid', 'unknown parent issue')
        if (depth > 64) throw new TeamError('invalid', 'sub-issue nesting too deep')
        cursor = parent.parentId
      }
    }
    for (const labelId of labelIds ?? []) {
      const label = this.d.table('labels').get(labelId)
      if (!label || label.workspaceId !== workspaceId) throw new TeamError('invalid', `unknown label ${labelId}`)
    }
  }

  private validateAssignee(workspaceId: WorkspaceId, principal: Principal, assignee: Assignee): void {
    switch (assignee.kind) {
      case 'member':
        if (!this.isMember(workspaceId, assignee.userId)) throw new TeamError('invalid', 'assignee is not a workspace member')
        return
      case 'agent': {
        const agents = this.ctx.get('teamAgents')
        if (!agents) return
        const agent = agents.getAgent(assignee.agentId)
        if (!agent || agent.workspaceId !== workspaceId || agent.archived) throw new TeamError('invalid', 'unknown or archived agent')
        // Assigning an agent starts its work: the Access decision is made here.
        const access = this.ctx.get('teamAccess')
        if (access && !access.canRunAgent(principal, agent)) throw new TeamError('forbidden', 'you do not have Access to run this agent')
        return
      }
      case 'squad': {
        const agents = this.ctx.get('teamAgents')
        if (!agents) return
        const squad = agents.getSquad(assignee.squadId)
        if (!squad || squad.workspaceId !== workspaceId || squad.archived) throw new TeamError('invalid', 'unknown or archived squad')
        return
      }
    }
  }

  // ── activity ──────────────────────────────────────────────────────────────

  private async appendActivity(
    emits: Emit[], issueId: IssueId, actor: Actor, kind: string, data: Record<string, unknown> = {},
  ): Promise<ActivityEntry> {
    const entry: ActivityEntry = { id: `act_${randomUUID()}`, issueId, actor, kind, data, at: this.now() }
    await this.d.table('activity').put(entry.id, entry)
    emits.push(() => this.ctx.emit('team/activity', entry))
    return entry
  }

  // ── subscriptions and inbox ───────────────────────────────────────────────

  private async autoSubscribe(issue: Issue, userId: UserId, reason: SubscriptionReason): Promise<void> {
    if (!this.isMember(issue.workspaceId, userId)) return
    const key = subscriptionKey(issue.id, userId)
    // An explicit choice (subscribe or unsubscribe) is never overridden by an automatic rule.
    if (this.d.table('subscriptions').get(key)) return
    await this.d.table('subscriptions').put(key, {
      issueId: issue.id, userId, workspaceId: issue.workspaceId, subscribed: true, reason, at: this.now(),
    })
  }

  subscribers(issueId: IssueId): readonly UserId[] {
    const out: UserId[] = []
    for (const [, sub] of this.d.table('subscriptions').entries()) {
      if (sub.issueId === issueId && sub.subscribed) out.push(sub.userId as UserId)
    }
    return out.sort()
  }

  /**
   * Notify members. One unarchived entry per (member, issue): later events
   * merge into it (latest reason and summary, unread again).
   */
  private async notify(
    emits: Emit[], issue: Issue, recipients: Iterable<UserId>, reason: InboxReason, summary: string, actor: Actor | null,
  ): Promise<void> {
    const actorUser = actor?.kind === 'member' ? actor.userId : undefined
    const done = new Set<UserId>()
    for (const userId of recipients) {
      if (done.has(userId) || userId === actorUser || !this.isMember(issue.workspaceId, userId)) continue
      done.add(userId)
      const at = this.now()
      const existing = this.findOpenInboxItem(userId, issue.id)
      const item: StoredInboxItem = existing
        ? {
          ...existing, reason, summary: summary.slice(0, 1024), read: false, at,
          reasons: existing.reasons.includes(reason) ? existing.reasons : [...existing.reasons, reason],
          mergedCount: existing.mergedCount + 1,
        }
        : {
          id: `inb_${randomUUID()}` as InboxItem['id'], workspaceId: issue.workspaceId, userId, issueId: issue.id, reason,
          summary: summary.slice(0, 1024), read: false, archived: false, at, reasons: [reason], mergedCount: 1,
        }
      await this.d.table('inbox').put(item.id, item)
      emits.push(() => this.ctx.emit('team/inbox-item', item))
    }
  }

  private findOpenInboxItem(userId: UserId, issueId: IssueId): StoredInboxItem | undefined {
    for (const [, item] of this.d.table('inbox').entries()) {
      if (item.userId === userId && item.issueId === issueId && !item.archived) return item
    }
    return undefined
  }

  private async archiveRunFailures(emits: Emit[], issueId: IssueId): Promise<void> {
    for (const [id, item] of this.d.table('inbox').entries()) {
      if (item.issueId !== issueId || item.archived) continue
      if (!item.reasons.every(reason => reason === 'agent_run_failed')) continue
      const next = { ...item, archived: true }
      await this.d.table('inbox').put(id, next)
      emits.push(() => this.ctx.emit('team/inbox-item', next))
    }
  }

  private mentionedMembers(workspaceId: WorkspaceId, mentions: readonly Mention[]): UserId[] {
    const out = new Set<UserId>()
    for (const mention of mentions) {
      if (mention.kind === 'member' && this.isMember(workspaceId, mention.userId)) out.add(mention.userId)
      if (mention.kind === 'all') for (const member of this.ctx.teamWorkspaces.members(workspaceId)) out.add(member.userId)
    }
    return [...out]
  }

  /** Auto-pause notice for the autopilot's creator and collaborators (not tied to an issue, so never merged). */
  private async onAutopilotAutoPaused(autopilot: Autopilot): Promise<void> {
    await this.mutate(async (emits) => {
      const recipients = new Set<UserId>([autopilot.createdBy, ...autopilot.collaboratorIds])
      for (const userId of recipients) {
        if (!this.isMember(autopilot.workspaceId, userId)) continue
        const item: StoredInboxItem = {
          id: `inb_${randomUUID()}` as InboxItem['id'], workspaceId: autopilot.workspaceId, userId, issueId: null,
          reason: 'autopilot_paused', summary: `Autopilot "${autopilot.name}" ${autopilot.pausedReason ?? 'paused'}`.slice(0, 1024),
          read: false, archived: false, at: this.now(), reasons: ['autopilot_paused'], mergedCount: 1,
        }
        await this.d.table('inbox').put(item.id, item)
        emits.push(() => this.ctx.emit('team/inbox-item', item))
      }
    })
  }

  private async onRunFailed(run: Run): Promise<void> {
    const trigger = run.trigger
    const issueId = 'issueId' in trigger ? trigger.issueId : null
    if (!issueId) return
    await this.mutate(async (emits) => {
      const issue = this.d.table('issues').get(issueId)
      if (!issue) return
      await this.notify(emits, issue, this.subscribers(issue.id), 'agent_run_failed',
        `${this.issueKey(issue)}: agent run failed${run.failureReason ? ` (${run.failureReason})` : ''}`, null)
    })
  }

  // ── issues ────────────────────────────────────────────────────────────────

  issueKey(issue: Issue): string {
    const prefix = this.ctx.teamWorkspaces.get(issue.workspaceId)?.issuePrefix ?? 'ISSUE'
    return `${prefix}-${issue.number}`
  }

  createIssue(principal: Principal, workspaceId: WorkspaceId, input: Parameters<TeamBoardService['createIssue']>[2]): Promise<Issue> {
    return this.mutate(async (emits) => {
      const actor = this.actorFor(principal, workspaceId)
      this.validateRefs(workspaceId, principal, input)
      const status = input.status ?? 'backlog'
      const counter = this.d.table('counters').get(workspaceId)
      const number = (counter?.last ?? 0) + 1
      const now = this.now()
      const parsed = storedIssue.safeParse({
        id: `iss_${randomUUID()}`, workspaceId, number, title: input.title, description: input.description ?? '',
        status, priority: input.priority ?? 'none', assignee: input.assignee ?? null, projectId: input.projectId ?? null,
        parentId: input.parentId ?? null, labelIds: [...new Set(input.labelIds ?? [])], properties: {}, dueDate: null,
        createdBy: actor, createdAt: now, updatedAt: now, position: this.endOfColumn(workspaceId, status), revision: 1,
      })
      if (!parsed.success) throw new TeamError('invalid', `invalid issue: ${parsed.error.issues.map(i => i.path.join('.') || i.message).join(', ')}`)
      const issue = parsed.data as StoredIssue
      // Counter first: a crash between the two writes leaves a gap, never a duplicate number.
      await this.d.table('counters').put(workspaceId, { last: number })
      await this.d.table('issues').put(issue.id, issue)
      const plain = strip(issue)
      emits.push(() => this.ctx.emit('team/issue-created', plain, actor))
      await this.appendActivity(emits, issue.id, actor, 'created', { number, status })

      if (actor.kind === 'member') await this.autoSubscribe(plain, actor.userId, 'creator')
      const assigneeUser = memberOf(plain.assignee)
      if (assigneeUser) {
        await this.autoSubscribe(plain, assigneeUser, 'assignee')
        await this.notify(emits, plain, [assigneeUser], 'assigned', `${this.issueKey(plain)} was assigned to you: ${plain.title}`, actor)
      }
      const mentioned = this.mentionedMembers(workspaceId, parseMentions(plain.description))
      for (const userId of mentioned) await this.autoSubscribe(plain, userId, 'mentioned')
      await this.notify(emits, plain, mentioned, 'mention', `You were mentioned in ${this.issueKey(plain)}: ${plain.title}`, actor)
      return plain
    })
  }

  updateIssue(principal: Principal, issueId: IssueId, patch: IssuePatch, options: IssueWriteOptions = {}): Promise<Issue> {
    return this.mutate(emits => this.updateLocked(emits, principal, issueId, patch, options))
  }

  private async updateLocked(
    emits: Emit[], principal: Principal, issueId: IssueId, patch: IssuePatch, options: IssueWriteOptions,
  ): Promise<Issue> {
    const current = this.requireIssue(issueId)
    const actor = this.actorFor(principal, current.workspaceId)
    if (options.expectedRevision !== undefined && options.expectedRevision !== current.revision) {
      throw new TeamError('conflict', `issue changed since revision ${options.expectedRevision} (now ${current.revision})`)
    }
    this.validateRefs(current.workspaceId, principal, {
      assignee: patch.assignee !== undefined && !sameAssignee(patch.assignee, current.assignee) ? patch.assignee : undefined,
      projectId: patch.projectId, parentId: patch.parentId, labelIds: patch.labelIds,
    }, issueId)
    if (patch.position !== undefined && !POSITION_RE.test(patch.position)) throw new TeamError('invalid', 'invalid board position')
    const status = patch.status ?? current.status
    const position = patch.position
      ?? (status !== current.status ? this.endOfColumn(current.workspaceId, status, issueId) : current.position)
    const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined))
    const parsed = storedIssue.safeParse({
      ...current, ...defined,
      ...patch.labelIds === undefined ? {} : { labelIds: [...new Set(patch.labelIds)] },
      status, position, updatedAt: this.now(), revision: current.revision + 1,
      id: current.id, workspaceId: current.workspaceId, number: current.number, createdBy: current.createdBy, createdAt: current.createdAt,
    })
    if (!parsed.success) throw new TeamError('invalid', `invalid issue patch: ${parsed.error.issues.map(i => i.path.join('.') || i.message).join(', ')}`)
    const next = parsed.data as StoredIssue
    await this.d.table('issues').put(issueId, next)
    const before = strip(current)
    const after = strip(next)
    emits.push(() => this.ctx.emit('team/issue-updated', after, before, actor))
    await this.recordChanges(emits, before, after, actor)
    return after
  }

  private async recordChanges(emits: Emit[], before: Issue, after: Issue, actor: Actor): Promise<void> {
    const key = this.issueKey(after)
    const subscribers = (): UserId[] => [...this.subscribers(after.id)]
    if (before.title !== after.title) await this.appendActivity(emits, after.id, actor, 'title_changed', { from: before.title, to: after.title })
    if (before.description !== after.description) {
      await this.appendActivity(emits, after.id, actor, 'description_changed')
      const old = new Set(this.mentionedMembers(after.workspaceId, parseMentions(before.description)))
      const fresh = this.mentionedMembers(after.workspaceId, parseMentions(after.description)).filter(userId => !old.has(userId))
      for (const userId of fresh) await this.autoSubscribe(after, userId, 'mentioned')
      await this.notify(emits, after, fresh, 'mention', `You were mentioned in ${key}: ${after.title}`, actor)
    }
    if (!sameAssignee(before.assignee, after.assignee)) {
      await this.appendActivity(emits, after.id, actor, 'assignee_changed', { from: before.assignee, to: after.assignee })
      const previousUser = memberOf(before.assignee)
      const nextUser = memberOf(after.assignee)
      if (nextUser) {
        await this.autoSubscribe(after, nextUser, 'assignee')
        await this.notify(emits, after, [nextUser], 'assigned', `${key} was assigned to you: ${after.title}`, actor)
      }
      if (previousUser) await this.notify(emits, after, [previousUser], 'unassigned', `${key} was moved away from you: ${after.title}`, actor)
      const others = subscribers().filter(userId => userId !== nextUser && userId !== previousUser)
      await this.notify(emits, after, others, 'assigned', `${key} assignee changed`, actor)
    }
    if (before.status !== after.status) {
      await this.appendActivity(emits, after.id, actor, 'status_changed', { from: before.status, to: after.status })
      // Archive stale failure notices before the status notice can merge into them.
      if (HAND_BACK_STATUSES.has(after.status)) await this.archiveRunFailures(emits, after.id)
      await this.notify(emits, after, subscribers(), 'status', `${key} moved to ${after.status}`, actor)
      if (after.parentId) {
        const parent = this.d.table('issues').get(after.parentId)
        if (parent) {
          await this.notify(emits, strip(parent), this.subscribers(parent.id), 'status',
            `Sub-issue ${key} moved to ${after.status}`, actor)
        }
      }
    }
    if (before.priority !== after.priority || before.dueDate !== after.dueDate) {
      await this.appendActivity(emits, after.id, actor, before.priority !== after.priority ? 'priority_changed' : 'due_date_changed', {
        from: before.priority !== after.priority ? before.priority : before.dueDate,
        to: before.priority !== after.priority ? after.priority : after.dueDate,
      })
      await this.notify(emits, after, subscribers(), 'priority_or_dates', `${key} priority or dates changed`, actor)
    }
    if (JSON.stringify(before.labelIds) !== JSON.stringify(after.labelIds)) {
      await this.appendActivity(emits, after.id, actor, 'labels_changed', { from: before.labelIds, to: after.labelIds })
    }
    if (before.parentId !== after.parentId) await this.appendActivity(emits, after.id, actor, 'parent_changed', { from: before.parentId, to: after.parentId })
    if (before.projectId !== after.projectId) await this.appendActivity(emits, after.id, actor, 'project_changed', { from: before.projectId, to: after.projectId })
    if (JSON.stringify(before.properties) !== JSON.stringify(after.properties)) {
      await this.appendActivity(emits, after.id, actor, 'properties_changed', { from: before.properties, to: after.properties })
    }
  }

  moveIssue(principal: Principal, issueId: IssueId, move: IssueMove): Promise<Issue> {
    return this.mutate(async (emits) => {
      const current = this.requireIssue(issueId)
      const status = move.status ?? current.status
      const column = this.column(current.workspaceId, status, issueId)
      const indexOf = (id: IssueId): number => {
        const at = column.findIndex(issue => issue.id === id)
        if (at === -1) throw new TeamError('invalid', 'neighbour is not in the target column')
        return at
      }
      const positionAt = (at: number): string | null => column[at]?.position ?? null
      let low: string | null
      let high: string | null
      if (move.afterId) {
        const at = indexOf(move.afterId)
        low = positionAt(at)
        high = positionAt(move.beforeId ? indexOf(move.beforeId) : at + 1)
      } else if (move.beforeId) {
        const at = indexOf(move.beforeId)
        high = positionAt(at)
        low = positionAt(at - 1)
      } else {
        low = column.at(-1)?.position ?? null
        high = null
      }
      // Equal neighbours can arise from concurrent moves elsewhere; fall back to just above the lower one.
      const position = low !== null && high !== null && low >= high ? keyBetween(low, null) : keyBetween(low, high)
      return this.updateLocked(emits, principal, issueId, { status, position },
        move.expectedRevision === undefined ? {} : { expectedRevision: move.expectedRevision })
    })
  }

  deleteIssue(principal: Principal, issueId: IssueId): Promise<void> {
    return this.mutate(async (emits) => {
      const issue = this.requireIssue(issueId)
      const actor = this.actorFor(principal, issue.workspaceId)
      const role = principal.kind === 'user' ? this.ctx.teamWorkspaces.roleOf(issue.workspaceId, principal.userId) : undefined
      const isCreator = actor.kind === 'member' && issue.createdBy.kind === 'member' && issue.createdBy.userId === actor.userId
      if (!(role === 'owner' || role === 'admin' || isCreator)) throw new TeamError('forbidden', 'only the creator, owners, and admins delete issues')
      for (const child of this.listSubIssues(issueId)) {
        const stored = this.requireIssue(child.id)
        const next: StoredIssue = { ...stored, parentId: null, updatedAt: this.now(), revision: stored.revision + 1 }
        await this.d.table('issues').put(child.id, next)
        emits.push(() => this.ctx.emit('team/issue-updated', strip(next), strip(stored), actor))
      }
      for (const table of ['comments', 'activity', 'inbox', 'subscriptions'] as const) {
        for (const [key, record] of this.d.table(table).entries()) {
          if ((record as { issueId: string | null }).issueId === issueId) await this.d.table(table).delete(key)
        }
      }
      await this.d.table('issues').delete(issueId)
      const plain = strip(issue)
      emits.push(() => this.ctx.emit('team/issue-deleted', plain, actor))
    })
  }

  getIssue(issueId: IssueId): Issue | undefined {
    const issue = this.d.table('issues').get(issueId)
    return issue && strip(issue)
  }

  /**
   * Stored revision of an issue (the CAS token for `expectedRevision`).
   * @param issueId - Issue id.
   * @returns the revision, or undefined when absent.
   */
  revisionOf(issueId: IssueId): number | undefined {
    return this.d.table('issues').get(issueId)?.revision
  }

  getIssueByKey(workspaceId: WorkspaceId, key: string): Issue | undefined {
    const match = /^([A-Za-z0-9]{1,10})-(\d{1,9})$/.exec(key.trim())
    const workspace = this.ctx.teamWorkspaces.get(workspaceId)
    if (!match || !workspace || match[1]?.toUpperCase() !== workspace.issuePrefix) return undefined
    const number = Number(match[2])
    for (const [, issue] of this.d.table('issues').entries()) {
      if (issue.workspaceId === workspaceId && issue.number === number) return strip(issue)
    }
    return undefined
  }

  listIssues(workspaceId: WorkspaceId, query: IssueQuery = {}): Page<Issue> {
    const text = query.text?.trim().toLowerCase()
    const statuses = query.status ? new Set(query.status) : undefined
    const items: StoredIssue[] = []
    for (const [, issue] of this.d.table('issues').entries()) {
      if (issue.workspaceId !== workspaceId) continue
      if (statuses && !statuses.has(issue.status)) continue
      if (query.assignee && !sameAssignee(issue.assignee, query.assignee)) continue
      if (query.projectId && issue.projectId !== query.projectId) continue
      if (query.labelId && !issue.labelIds.includes(query.labelId)) continue
      if (text && !issue.title.toLowerCase().includes(text) && !issue.description.toLowerCase().includes(text)
        && this.issueKey(issue).toLowerCase() !== text) continue
      items.push(issue)
    }
    items.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
      || (a.position < b.position ? -1 : a.position > b.position ? 1 : 0) || a.number - b.number)
    const limit = Math.min(Math.max(query.limit ?? ISSUE_PAGE_DEFAULT, 1), ISSUE_PAGE_MAX)
    return pageOf(items.map(strip), query.cursor, limit)
  }

  listSubIssues(issueId: IssueId): readonly Issue[] {
    const out: Issue[] = []
    for (const [, issue] of this.d.table('issues').entries()) if (issue.parentId === issueId) out.push(strip(issue))
    return out.sort((a, b) => a.number - b.number)
  }

  // ── comments ──────────────────────────────────────────────────────────────

  addComment(principal: Principal, issueId: IssueId, input: { body: string; parentId?: CommentId | null }): Promise<Comment> {
    return this.mutate(async (emits) => {
      const stored = this.requireIssue(issueId)
      const issue = strip(stored)
      const author = this.actorFor(principal, issue.workspaceId)
      if (input.parentId) {
        const parent = this.d.table('comments').get(input.parentId)
        if (!parent || parent.issueId !== issueId) throw new TeamError('invalid', 'reply target is not a comment on this issue')
      }
      const body = input.body.trim()
      if (body.length === 0 || body.length > 256_000) throw new TeamError('invalid', 'comment body must be 1–256000 characters')
      const comment: Comment = {
        id: `cmt_${randomUUID()}` as CommentId, issueId, workspaceId: issue.workspaceId, parentId: input.parentId ?? null,
        author, body, mentions: parseMentions(body), isNote: isNoteComment(body), createdAt: this.now(), editedAt: null,
      }
      await this.d.table('comments').put(comment.id, comment)
      emits.push(() => this.ctx.emit('team/comment-created', comment, issue))
      if (author.kind === 'member') await this.autoSubscribe(issue, author.userId, 'commenter')
      const key = this.issueKey(issue)
      const mentioned = this.mentionedMembers(issue.workspaceId, comment.mentions)
      await this.notify(emits, issue, mentioned, 'mention', `You were mentioned on ${key}: ${issue.title}`, author)
      const mentionedSet = new Set(mentioned)
      await this.notify(emits, issue, this.subscribers(issueId).filter(userId => !mentionedSet.has(userId)), 'comment',
        `New comment on ${key}: ${issue.title}`, author)
      return comment
    })
  }

  listComments(issueId: IssueId): readonly Comment[] {
    const out: Comment[] = []
    for (const [, comment] of this.d.table('comments').entries()) if (comment.issueId === issueId) out.push(comment)
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  getComment(commentId: string): Comment | undefined {
    return this.d.table('comments').get(commentId)
  }

  // ── activity ──────────────────────────────────────────────────────────────

  activity(issueId: IssueId): readonly ActivityEntry[] {
    const out: ActivityEntry[] = []
    for (const [, entry] of this.d.table('activity').entries()) if (entry.issueId === issueId) out.push(entry)
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  }

  recordActivity(entry: Omit<ActivityEntry, 'id' | 'at'>): Promise<ActivityEntry> {
    return this.mutate(async (emits) => {
      this.requireIssue(entry.issueId)
      if (entry.kind.length === 0) throw new TeamError('invalid', 'activity kind is required')
      return this.appendActivity(emits, entry.issueId, entry.actor, entry.kind, entry.data ?? {})
    })
  }

  // ── projects ──────────────────────────────────────────────────────────────

  createProject(principal: Principal, workspaceId: WorkspaceId, input: Partial<Project> & { name: string }): Promise<Project> {
    return this.mutate(async () => {
      this.actorFor(principal, workspaceId)
      const parsed = ProjectSchema.safeParse({ ...input, id: `prj_${randomUUID()}`, workspaceId, createdAt: this.now() })
      if (!parsed.success) throw new TeamError('invalid', `invalid project: ${parsed.error.issues.map(i => i.path.join('.') || i.message).join(', ')}`)
      if (parsed.data.lead?.kind === 'member' && !this.isMember(workspaceId, parsed.data.lead.userId)) {
        throw new TeamError('invalid', 'project lead is not a workspace member')
      }
      await this.d.table('projects').put(parsed.data.id, parsed.data)
      return parsed.data
    })
  }

  updateProject(principal: Principal, projectId: ProjectId, patch: Partial<Project>): Promise<Project> {
    return this.mutate(async () => {
      const current = this.d.table('projects').get(projectId)
      if (!current) throw new TeamError('not_found', 'unknown project')
      this.actorFor(principal, current.workspaceId)
      const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined))
      const parsed = ProjectSchema.safeParse({
        ...current, ...defined, id: current.id, workspaceId: current.workspaceId, createdAt: current.createdAt,
      })
      if (!parsed.success) throw new TeamError('invalid', `invalid project patch: ${parsed.error.issues.map(i => i.path.join('.') || i.message).join(', ')}`)
      await this.d.table('projects').put(projectId, parsed.data)
      return parsed.data
    })
  }

  getProject(projectId: ProjectId): Project | undefined {
    return this.d.table('projects').get(projectId)
  }

  listProjects(workspaceId: WorkspaceId): readonly Project[] {
    const out: Project[] = []
    for (const [, project] of this.d.table('projects').entries()) if (project.workspaceId === workspaceId) out.push(project)
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  projectProgress(projectId: ProjectId): ProjectProgress {
    const byCategory = { unstarted: 0, started: 0, done: 0, closed: 0 }
    let total = 0
    for (const [, issue] of this.d.table('issues').entries()) {
      if (issue.projectId !== projectId) continue
      total++
      byCategory[ISSUE_STATUS_CATEGORY[issue.status]]++
    }
    const countable = total - byCategory.closed
    return { total, byCategory, ratio: countable === 0 ? 0 : byCategory.done / countable }
  }

  // ── labels ────────────────────────────────────────────────────────────────

  listLabels(workspaceId: WorkspaceId): readonly Label[] {
    const out: Label[] = []
    for (const [, label] of this.d.table('labels').entries()) if (label.workspaceId === workspaceId) out.push(label)
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  createLabel(principal: Principal, workspaceId: WorkspaceId, input: Pick<Label, 'name' | 'color'>): Promise<Label> {
    return this.mutate(async () => {
      this.actorFor(principal, workspaceId)
      const parsed = LabelSchema.safeParse({ id: `lbl_${randomUUID()}`, workspaceId, name: input.name.trim(), color: input.color })
      if (!parsed.success) throw new TeamError('invalid', 'invalid label')
      if (this.listLabels(workspaceId).some(label => label.name.toLowerCase() === parsed.data.name.toLowerCase())) {
        throw new TeamError('conflict', `label '${parsed.data.name}' exists`)
      }
      await this.d.table('labels').put(parsed.data.id, parsed.data)
      return parsed.data
    })
  }

  deleteLabel(principal: Principal, labelId: LabelId): Promise<void> {
    return this.mutate(async (emits) => {
      const label = this.d.table('labels').get(labelId)
      if (!label) throw new TeamError('not_found', 'unknown label')
      const actor = this.actorFor(principal, label.workspaceId)
      for (const [id, issue] of this.d.table('issues').entries()) {
        if (!issue.labelIds.includes(labelId)) continue
        const next: StoredIssue = {
          ...issue, labelIds: issue.labelIds.filter(l => l !== labelId), updatedAt: this.now(), revision: issue.revision + 1,
        }
        await this.d.table('issues').put(id, next)
        emits.push(() => this.ctx.emit('team/issue-updated', strip(next), strip(issue), actor))
      }
      await this.d.table('labels').delete(labelId)
    })
  }

  // ── subscriptions and inbox (public) ──────────────────────────────────────

  subscribe(principal: Principal, issueId: IssueId, subscribed: boolean): Promise<void> {
    return this.mutate(async () => {
      const issue = this.requireIssue(issueId)
      const actor = this.actorFor(principal, issue.workspaceId)
      if (actor.kind !== 'member') throw new TeamError('forbidden', 'only members subscribe; agents never use the inbox')
      const record: SubscriptionRecord = {
        issueId, userId: actor.userId, workspaceId: issue.workspaceId, subscribed, reason: 'manual', at: this.now(),
      }
      await this.d.table('subscriptions').put(subscriptionKey(issueId, actor.userId), record)
    })
  }

  inbox(userId: UserId, workspaceId: WorkspaceId, options: { archived?: boolean; cursor?: string } = {}): Page<InboxItem> {
    if (!this.isMember(workspaceId, userId)) return { items: [], nextCursor: null }
    const archived = options.archived ?? false
    const items: StoredInboxItem[] = []
    for (const [, item] of this.d.table('inbox').entries()) {
      if (item.userId === userId && item.workspaceId === workspaceId && item.archived === archived) items.push(item)
    }
    items.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    return pageOf<InboxItem>(items, options.cursor, INBOX_PAGE_SIZE)
  }

  markInbox(userId: UserId, itemIds: readonly string[], patch: { read?: boolean; archived?: boolean }): Promise<void> {
    return this.mutate(async () => {
      const items = itemIds.map((id) => {
        const item = this.d.table('inbox').get(id)
        if (!item) throw new TeamError('not_found', `unknown inbox item ${id}`)
        if (item.userId !== userId) throw new TeamError('forbidden', 'inbox items belong to their member')
        return item
      })
      for (const item of items) {
        const id = item.id
        await this.d.table('inbox').put(id, {
          ...item,
          ...patch.read === undefined ? {} : { read: patch.read },
          ...patch.archived === undefined ? {} : { archived: patch.archived },
        })
      }
    })
  }
}
