/** Shared lookups for route handlers: every entity read is checked against the `:ws` workspace. */
import type {
  AgentDefinition, AgentId, Autopilot, AutopilotId, ChatSession, ChatSessionId, Issue, IssueId, Page, Project, ProjectId, Run, RunId,
  Runtime, RuntimeId, Skill, SkillId, Squad, SquadId, UserId,
} from '@deepseek-ai/dsh-team-contracts'
import { ApiError } from './errors.ts'
import { paginate, parseLimit } from './pagination.ts'
import type { RouteContext } from './router.ts'
import { need, userIdOf } from './services.ts'

/** Drop `undefined` members so optional inputs satisfy `exactOptionalPropertyTypes` service signatures. */
export type Compact<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K]
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>
}

export function compact<T extends object>(value: T): Compact<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Compact<T>
}

function notFound(kind: string): never {
  throw new ApiError('not_found', `${kind} not found`)
}

const ISSUE_KEY = /^[A-Za-z0-9]{1,10}-\d{1,9}$/

/** Resolve `:issue` (id or `PREFIX-123`) inside the route workspace. */
export function issueIn(ctx: RouteContext, ref = ctx.params['issue'] ?? ''): Issue {
  const board = need(ctx.services, 'teamBoard')
  const byKey = ISSUE_KEY.test(ref) ? board.getIssueByKey(ctx.workspace.id, ref.toUpperCase()) : undefined
  const issue = byKey ?? board.getIssue(ref as IssueId)
  if (issue === undefined || issue.workspaceId !== ctx.workspace.id) notFound('issue')
  return issue
}

export function projectIn(ctx: RouteContext, id = ctx.params['project'] ?? ''): Project {
  const project = need(ctx.services, 'teamBoard').getProject(id as ProjectId)
  if (project === undefined || project.workspaceId !== ctx.workspace.id) notFound('project')
  return project
}

/** Resolve an agent in the workspace that the principal may see. */
export function agentIn(ctx: RouteContext, id = ctx.params['agent'] ?? ''): AgentDefinition {
  const agent = need(ctx.services, 'teamAgents').getAgent(id as AgentId)
  if (agent === undefined || agent.workspaceId !== ctx.workspace.id) notFound('agent')
  const access = need(ctx.services, 'teamAccess')
  if (!access.canViewAgent(ctx.principal, agent)) notFound('agent')
  return agent
}

export function squadIn(ctx: RouteContext, id = ctx.params['squad'] ?? ''): Squad {
  const squad = need(ctx.services, 'teamAgents').getSquad(id as SquadId)
  if (squad === undefined || squad.workspaceId !== ctx.workspace.id) notFound('squad')
  return squad
}

export function skillIn(ctx: RouteContext, id = ctx.params['skill'] ?? ''): Skill {
  const skill = need(ctx.services, 'teamAgents').getSkill(id as SkillId)
  if (skill === undefined || skill.workspaceId !== ctx.workspace.id) notFound('skill')
  return skill
}

export function runtimeIn(ctx: RouteContext, id = ctx.params['runtime'] ?? ''): Runtime {
  const runtime = need(ctx.services, 'teamRuntimes').get(id as RuntimeId)
  if (runtime === undefined || runtime.workspaceId !== ctx.workspace.id) notFound('runtime')
  return runtime
}

export function runIn(ctx: RouteContext, id = ctx.params['run'] ?? ''): Run {
  const run = need(ctx.services, 'teamRuns').get(id as RunId)
  if (run === undefined || run.workspaceId !== ctx.workspace.id) notFound('run')
  return run
}

export function autopilotIn(ctx: RouteContext, id = ctx.params['autopilot'] ?? ''): Autopilot {
  const autopilot = need(ctx.services, 'teamAutopilots').get(id as AutopilotId)
  if (autopilot === undefined || autopilot.workspaceId !== ctx.workspace.id) notFound('autopilot')
  return autopilot
}

/** Private chats are visible to their owner only. */
export function chatIn(ctx: RouteContext, id = ctx.params['chat'] ?? ''): ChatSession {
  const chat = need(ctx.services, 'teamChat').get(id as ChatSessionId)
  if (chat === undefined || chat.workspaceId !== ctx.workspace.id || chat.ownerId !== userIdOf(ctx.principal)) notFound('chat')
  return chat
}

/** Routes that only a human member may call (inbox, chat, membership). */
export function requireUser(ctx: RouteContext): UserId {
  const userId = userIdOf(ctx.principal)
  if (userId === undefined) throw new ApiError('forbidden', 'this route requires a member token')
  return userId
}

/** Agent Access gate for explicit run-triggering routes; services enforce it again inside their operations. */
export function requireCanRun(ctx: RouteContext, agent: AgentDefinition): void {
  if (!need(ctx.services, 'teamAccess').canRunAgent(ctx.principal, agent)) {
    throw new ApiError('forbidden', `you are not allowed to run agent ${agent.name}`)
  }
}

/** Paginate a complete array with `?cursor=&limit=`. */
export function listPage<T>(ctx: RouteContext, items: readonly T[]): { json: Page<T> } {
  return { json: paginate(items, ctx.url.searchParams.get('cursor'), parseLimit(ctx.url.searchParams.get('limit'))) }
}

/** Trim a service page to `?limit=` (services own their cursors). */
export function servicePage<T>(page: Page<T>): { json: Page<T> } {
  return { json: { items: page.items, nextCursor: page.nextCursor } }
}

export function ok<T>(json: T, status = 200): { status: number; json: T } {
  return { status, json }
}
