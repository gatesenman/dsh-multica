/** The work graph: issues, projects, comments, labels, subscriptions, inbox. */
import { z } from 'zod'
import { Actor } from './workspace.ts'
import { AgentId, CommentId, InboxItemId, IssueId, LabelId, ProjectId, SquadId, UserId, WorkspaceId } from './ids.ts'

/** Built-in statuses; boards and filters work on the concrete status. */
export const IssueStatus = z.enum(['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'])
export type IssueStatus = z.infer<typeof IssueStatus>

/** Lifecycle categories used for progress, inbox auto-archive, and retry fallbacks. */
export const IssueStatusCategory = z.enum(['unstarted', 'started', 'done', 'closed'])
export type IssueStatusCategory = z.infer<typeof IssueStatusCategory>

export const ISSUE_STATUS_CATEGORY: Readonly<Record<IssueStatus, IssueStatusCategory>> = {
  backlog: 'unstarted',
  todo: 'unstarted',
  in_progress: 'started',
  in_review: 'started',
  blocked: 'started',
  done: 'done',
  cancelled: 'closed',
}

export const Priority = z.enum(['urgent', 'high', 'medium', 'low', 'none'])
export type Priority = z.infer<typeof Priority>

/** An issue or autopilot assignee. Assigning an agent or squad enqueues a run unless status is `backlog`. */
export const Assignee = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('member'), userId: UserId }),
  z.object({ kind: z.literal('agent'), agentId: AgentId }),
  z.object({ kind: z.literal('squad'), squadId: SquadId }),
])
export type Assignee = z.infer<typeof Assignee>

export const Issue = z.object({
  id: IssueId,
  workspaceId: WorkspaceId,
  /** Per-workspace monotonically increasing number, rendered `${issuePrefix}-${number}`. */
  number: z.number().int().positive(),
  title: z.string().min(1).max(512),
  description: z.string().max(256_000).default(''),
  status: IssueStatus,
  priority: Priority.default('none'),
  assignee: Assignee.nullable().default(null),
  projectId: ProjectId.nullable().default(null),
  parentId: IssueId.nullable().default(null),
  labelIds: z.array(LabelId).default([]),
  /** Custom per-workspace properties; values are JSON scalars. */
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  dueDate: z.iso.date().nullable().default(null),
  createdBy: Actor,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** Board ordering key within a status column (fractional index string). */
  position: z.string().min(1),
})
export type Issue = z.infer<typeof Issue>

export const ProjectStatus = z.enum(['planned', 'in_progress', 'paused', 'completed', 'cancelled'])
export type ProjectStatus = z.infer<typeof ProjectStatus>

/** Execution resources a project binds: a Git repo the runtime can check out, or a local directory on one machine. */
export const ProjectResource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('git'), url: z.string().min(1), ref: z.string().optional() }),
  z.object({ kind: z.literal('local-directory'), machineId: z.string().min(1), path: z.string().min(1) }),
])
export type ProjectResource = z.infer<typeof ProjectResource>

export const Project = z.object({
  id: ProjectId,
  workspaceId: WorkspaceId,
  name: z.string().min(1).max(256),
  description: z.string().max(64_000).default(''),
  status: ProjectStatus.default('planned'),
  priority: Priority.default('none'),
  lead: z.union([
    z.object({ kind: z.literal('member'), userId: UserId }),
    z.object({ kind: z.literal('agent'), agentId: AgentId }),
  ]).nullable().default(null),
  resources: z.array(ProjectResource).default([]),
  startDate: z.iso.date().nullable().default(null),
  targetDate: z.iso.date().nullable().default(null),
  createdAt: z.iso.datetime(),
})
export type Project = z.infer<typeof Project>

export const Label = z.object({
  id: LabelId,
  workspaceId: WorkspaceId,
  name: z.string().min(1).max(64),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
})
export type Label = z.infer<typeof Label>

/** A resolved mention inside a comment or description; see `mention.ts` for the markdown form. */
export const Mention = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('member'), userId: UserId }),
  z.object({ kind: z.literal('agent'), agentId: AgentId }),
  z.object({ kind: z.literal('squad'), squadId: SquadId }),
  z.object({ kind: z.literal('issue'), issueId: IssueId }),
  z.object({ kind: z.literal('all') }),
])
export type Mention = z.infer<typeof Mention>

export const Comment = z.object({
  id: CommentId,
  issueId: IssueId,
  workspaceId: WorkspaceId,
  /** Thread parent; replies route to the agent that authored the parent (see dispatch rules). */
  parentId: CommentId.nullable().default(null),
  author: Actor,
  body: z.string().min(1).max(256_000),
  mentions: z.array(Mention).default([]),
  /** `/note` comments never trigger agents. */
  isNote: z.boolean().default(false),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().nullable().default(null),
})
export type Comment = z.infer<typeof Comment>

/** One immutable timeline entry on an issue (status change, assignment, run started, PR linked, ...). */
export const ActivityEntry = z.object({
  id: z.string().min(1),
  issueId: IssueId,
  actor: Actor,
  kind: z.string().min(1),
  data: z.record(z.string(), z.unknown()).default({}),
  at: z.iso.datetime(),
})
export type ActivityEntry = z.infer<typeof ActivityEntry>

export const InboxReason = z.enum([
  'assigned', 'unassigned', 'comment', 'mention', 'status', 'priority_or_dates', 'reaction',
  'agent_run_failed', 'quick_create_result', 'autopilot_issue_created', 'autopilot_paused',
])
export type InboxReason = z.infer<typeof InboxReason>

/** Inbox items are for members only; agents never read the inbox. */
export const InboxItem = z.object({
  id: InboxItemId,
  workspaceId: WorkspaceId,
  userId: UserId,
  issueId: IssueId.nullable(),
  reason: InboxReason,
  summary: z.string().max(1024),
  read: z.boolean().default(false),
  archived: z.boolean().default(false),
  at: z.iso.datetime(),
})
export type InboxItem = z.infer<typeof InboxItem>
