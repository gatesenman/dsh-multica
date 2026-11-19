/**
 * The REST route table under `/api/team/v1`. Handlers call the `ctx.team*`
 * Service Definitions only; Access is enforced inside those services, and the
 * explicit run-triggering routes additionally check `teamAccess.canRunAgent`.
 */
import {
  TEAM_CONTRACTS_VERSION,
  type AgentId, type Assignee, type AutopilotTriggerDraft, type ChannelInstallation, type ChannelInstallationId, type CommentId,
  type IssueId, type IssueStatus,
  type LabelId,
  type ProjectId, type PullRequestId, type SkillId, type UserId, type VcsConnection, type VcsConnectionId, type WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { ApiError } from './errors.ts'
import { parseLimit } from './pagination.ts'
import {
  agentIn, autopilotIn, chatIn, compact, issueIn, listPage, ok, projectIn, requireCanRun, requireUser, runIn, runtimeIn, servicePage,
  skillIn, squadIn,
} from './route-helpers.ts'
import type { RouteContext, RouteDefinition } from './router.ts'
import * as S from './schemas.ts'
import { parseBody } from './schemas.ts'
import { TEAM_SERVICE_KEYS, need, userIdOf } from './services.ts'

/** Maximum body for skill archive uploads (base64 inflates by 4/3). */
export const SKILL_ARCHIVE_MAX_BODY_BYTES = 16 * 1024 * 1024

const ws = '/workspaces/:ws'

function parseAssigneeQuery(raw: string | null): Assignee | undefined {
  if (raw === null || raw === '') return undefined
  const match = /^(member|agent|squad):(.+)$/.exec(raw)
  if (match === null) throw new ApiError('invalid', 'assignee must be member:<id>, agent:<id>, or squad:<id>')
  const [, kind, id] = match
  if (kind === 'member') return { kind, userId: id as UserId }
  if (kind === 'agent') return { kind, agentId: id as AgentId }
  return { kind: 'squad', squadId: id as never }
}

/** Assigning an agent (or a squad, whose leader runs) is a run trigger: check Access before the board call. */
function checkAssignable(ctx: RouteContext, assignee: Assignee | null | undefined): void {
  if (assignee === undefined || assignee === null) return
  if (assignee.kind === 'agent') requireCanRun(ctx, agentIn(ctx, assignee.agentId))
  if (assignee.kind === 'squad') requireCanRun(ctx, agentIn(ctx, squadIn(ctx, assignee.squadId).leaderAgentId))
}

/** Workspace settings routes (invitations) are owner/admin only. */
function requireManage(ctx: RouteContext): void {
  if (!need(ctx.services, 'teamAccess').canManageWorkspace(ctx.principal, ctx.workspace.id)) {
    throw new ApiError('forbidden', 'requires a workspace owner or admin')
  }
}

function vcsConnectionIn(ctx: RouteContext): VcsConnection {
  const id = ctx.params['connection'] as VcsConnectionId
  const connection = need(ctx.services, 'teamVcs').connections(ctx.workspace.id).find(c => c.id === id)
  if (connection === undefined) throw new ApiError('not_found', 'connection not found')
  return connection
}

function channelIn(ctx: RouteContext): ChannelInstallation {
  const id = ctx.params['installation'] as ChannelInstallationId
  const installation = need(ctx.services, 'teamChannels').installations(ctx.workspace.id).find(c => c.id === id)
  if (installation === undefined) throw new ApiError('not_found', 'channel not found')
  return installation
}

function members(ctx: RouteContext): unknown[] {
  const auth = ctx.services.teamAuth
  return need(ctx.services, 'teamWorkspaces').members(ctx.workspace.id).map((m) => {
    const user = auth?.getUser(m.userId)
    const profile = user === undefined
      ? null
      : { id: user.id, email: user.email, displayName: user.displayName, avatarUrl: user.avatarUrl ?? null }
    return { ...m, user: profile }
  })
}

/**
 * Wire trigger drafts → contract `AutopilotTriggerDraft`s. The autopilot service mints trigger ids and webhook
 * tokens (contracts v2); a client-sent `signingSecretRef` is ignored — secrets go through the signing-secret route.
 */
function triggersFromDrafts(drafts: readonly S.AutopilotTriggerDraftT[]): AutopilotTriggerDraft[] {
  return drafts.map((draft): AutopilotTriggerDraft => {
    const id = draft.id as AutopilotTriggerDraft['id']
    if (draft.kind === 'schedule') {
      return compact({ id, kind: 'schedule' as const, cron: draft.cron, timeZone: draft.timeZone, enabled: draft.enabled })
    }
    return compact({ id, kind: 'webhook' as const, filters: draft.filters, enabled: draft.enabled })
  })
}

export const TEAM_ROUTES: readonly RouteDefinition[] = [
  // ── meta ────────────────────────────────────────────────────────────────
  {
    method: 'GET', path: '/health', auth: false,
    handler: ctx => ok({
      ok: true,
      contractsVersion: TEAM_CONTRACTS_VERSION,
      services: Object.fromEntries(TEAM_SERVICE_KEYS.map(key => [key, ctx.services[key] !== undefined])),
    }),
  },
  {
    method: 'GET', path: '/me',
    handler: (ctx) => {
      const userId = userIdOf(ctx.principal)
      const user = userId === undefined ? undefined : ctx.services.teamAuth?.getUser(userId)
      return ok({ principal: ctx.principal, user: user ?? null })
    },
  },

  // ── workspaces and members ─────────────────────────────────────────────
  { method: 'GET', path: '/workspaces', handler: ctx => listPage(ctx, need(ctx.services, 'teamWorkspaces').list(ctx.principal)) },
  {
    method: 'POST', path: '/workspaces',
    handler: async (ctx) => {
      const body = parseBody(S.CreateWorkspaceBody, await ctx.body())
      return ok(await need(ctx.services, 'teamWorkspaces').create(ctx.principal, body), 201)
    },
  },
  { method: 'GET', path: ws, handler: ctx => ok(ctx.workspace) },
  {
    method: 'PATCH', path: ws,
    handler: async (ctx) => {
      const body = compact(parseBody(S.UpdateWorkspaceBody, await ctx.body()))
      return ok(await need(ctx.services, 'teamWorkspaces').update(ctx.principal, ctx.workspace.id, body))
    },
  },
  { method: 'GET', path: `${ws}/members`, handler: ctx => listPage(ctx, members(ctx)) },
  {
    method: 'POST', path: `${ws}/invitations`,
    handler: async (ctx) => {
      const body = parseBody(S.InviteBody, await ctx.body())
      return ok(await need(ctx.services, 'teamWorkspaces').invite(ctx.principal, ctx.workspace.id, body.email, body.role), 201)
    },
  },
  {
    method: 'GET', path: `${ws}/invitations`,
    handler: (ctx) => {
      requireManage(ctx)
      return listPage(ctx, need(ctx.services, 'teamWorkspaces').invitations(ctx.workspace.id))
    },
  },
  {
    method: 'DELETE', path: `${ws}/invitations/:invitation`,
    handler: async (ctx) => {
      const workspaces = need(ctx.services, 'teamWorkspaces')
      const invitationId = ctx.params['invitation'] ?? ''
      if (!workspaces.invitations(ctx.workspace.id).some(i => i.id === invitationId)) throw new ApiError('not_found', 'invitation not found')
      await workspaces.revokeInvitation(ctx.principal, invitationId)
      return ok({ ok: true })
    },
  },
  {
    method: 'PATCH', path: `${ws}/members/:user`,
    handler: async (ctx) => {
      const body = parseBody(S.SetRoleBody, await ctx.body())
      await need(ctx.services, 'teamWorkspaces').setRole(ctx.principal, ctx.workspace.id, ctx.params['user'] as UserId, body.role)
      return ok({ ok: true })
    },
  },
  {
    method: 'DELETE', path: `${ws}/members/:user`,
    handler: async (ctx) => {
      await need(ctx.services, 'teamWorkspaces').removeMember(ctx.principal, ctx.workspace.id, ctx.params['user'] as UserId)
      return ok({ ok: true })
    },
  },

  // ── issues ─────────────────────────────────────────────────────────────
  {
    method: 'GET', path: `${ws}/issues`,
    handler: (ctx) => {
      const q = ctx.url.searchParams
      const status = q.get('status')
      const query = compact({
        status: status === null || status === '' ? undefined : status.split(',') as IssueStatus[],
        assignee: parseAssigneeQuery(q.get('assignee')),
        projectId: (q.get('projectId') ?? undefined) as ProjectId | undefined,
        labelId: (q.get('labelId') ?? undefined) as LabelId | undefined,
        text: q.get('text') ?? undefined,
        cursor: q.get('cursor') ?? undefined,
        limit: parseLimit(q.get('limit')),
      })
      return servicePage(need(ctx.services, 'teamBoard').listIssues(ctx.workspace.id, query))
    },
  },
  {
    method: 'POST', path: `${ws}/issues`,
    handler: async (ctx) => {
      const body = parseBody(S.CreateIssueBody, await ctx.body())
      checkAssignable(ctx, body.assignee)
      const issue = await need(ctx.services, 'teamBoard').createIssue(ctx.principal, ctx.workspace.id, compact({
        ...body,
        projectId: body.projectId as ProjectId | null | undefined,
        parentId: body.parentId as IssueId | null | undefined,
        labelIds: body.labelIds as LabelId[] | undefined,
      }))
      return ok(issue, 201)
    },
  },
  { method: 'GET', path: `${ws}/issues/:issue`, handler: ctx => ok(issueIn(ctx)) },
  {
    method: 'PATCH', path: `${ws}/issues/:issue`,
    handler: async (ctx) => {
      const issue = issueIn(ctx)
      const body = parseBody(S.UpdateIssueBody, await ctx.body())
      checkAssignable(ctx, body.assignee)
      return ok(await need(ctx.services, 'teamBoard').updateIssue(ctx.principal, issue.id, compact({
        ...body,
        projectId: body.projectId as ProjectId | null | undefined,
        parentId: body.parentId as IssueId | null | undefined,
        labelIds: body.labelIds as LabelId[] | undefined,
      })))
    },
  },
  {
    method: 'DELETE', path: `${ws}/issues/:issue`,
    handler: async (ctx) => {
      await need(ctx.services, 'teamBoard').deleteIssue(ctx.principal, issueIn(ctx).id)
      return ok({ ok: true })
    },
  },
  { method: 'GET', path: `${ws}/issues/:issue/comments`, handler: ctx => listPage(ctx, need(ctx.services, 'teamBoard').listComments(issueIn(ctx).id)) },
  {
    method: 'POST', path: `${ws}/issues/:issue/comments`,
    handler: async (ctx) => {
      const issue = issueIn(ctx)
      const body = parseBody(S.CommentBody, await ctx.body())
      return ok(await need(ctx.services, 'teamBoard').addComment(ctx.principal, issue.id, compact({
        body: body.body, parentId: body.parentId as CommentId | null | undefined,
      })), 201)
    },
  },
  {
    method: 'POST', path: `${ws}/issues/:issue/comments/preview`,
    handler: async (ctx) => {
      const issue = issueIn(ctx)
      const body = parseBody(S.CommentBody, await ctx.body())
      const triggers = await need(ctx.services, 'teamDispatch').previewCommentTriggers(
        ctx.principal, issue.id, body.body, (body.parentId ?? null) as CommentId | null,
      )
      return ok({ triggers })
    },
  },
  { method: 'GET', path: `${ws}/issues/:issue/activity`, handler: ctx => listPage(ctx, need(ctx.services, 'teamBoard').activity(issueIn(ctx).id)) },
  {
    method: 'GET', path: `${ws}/issues/:issue/runs`,
    handler: (ctx) => {
      const issue = issueIn(ctx)
      const cursor = ctx.url.searchParams.get('cursor') ?? undefined
      return servicePage(need(ctx.services, 'teamRuns').list(compact({ workspaceId: ctx.workspace.id, issueId: issue.id, cursor })))
    },
  },
  {
    method: 'POST', path: `${ws}/issues/:issue/rerun`,
    handler: async (ctx) => {
      const issue = issueIn(ctx)
      const body = parseBody(S.RerunBody, await ctx.body())
      let agentId = body.agentId as AgentId | undefined
      if (agentId === undefined && issue.assignee?.kind === 'agent') agentId = issue.assignee.agentId
      if (agentId === undefined && issue.assignee?.kind === 'squad') agentId = squadIn(ctx, issue.assignee.squadId).leaderAgentId
      if (agentId === undefined) throw new ApiError('invalid', 'issue has no agent assignee; pass agentId')
      const agent = agentIn(ctx, agentId)
      requireCanRun(ctx, agent)
      const run = await need(ctx.services, 'teamRuns').enqueue({
        workspaceId: ctx.workspace.id, agentId: agent.id, trigger: { kind: 'assignment', issueId: issue.id },
      })
      return ok(run, 201)
    },
  },
  {
    method: 'POST', path: `${ws}/issues/:issue/subscription`,
    handler: async (ctx) => {
      const issue = issueIn(ctx)
      const body = parseBody(S.SubscribeBody, await ctx.body())
      await need(ctx.services, 'teamBoard').subscribe(ctx.principal, issue.id, body.subscribed)
      return ok({ ok: true })
    },
  },
  { method: 'GET', path: `${ws}/issues/:issue/pull-requests`, handler: ctx => listPage(ctx, need(ctx.services, 'teamVcs').pullRequestsForIssue(issueIn(ctx).id)) },
  {
    method: 'POST', path: `${ws}/issues/:issue/pull-requests`,
    handler: async (ctx) => {
      const issue = issueIn(ctx)
      const body = parseBody(S.LinkPrBody, await ctx.body())
      return ok(await need(ctx.services, 'teamVcs').linkManually(ctx.principal, issue.id, body.url), 201)
    },
  },
  {
    method: 'DELETE', path: `${ws}/issues/:issue/pull-requests/:pr`,
    handler: async (ctx) => {
      await need(ctx.services, 'teamVcs').unlink(ctx.principal, issueIn(ctx).id, (ctx.params['pr'] ?? '') as PullRequestId)
      return ok({ ok: true })
    },
  },

  // ── projects, labels, inbox ────────────────────────────────────────────
  { method: 'GET', path: `${ws}/projects`, handler: ctx => listPage(ctx, need(ctx.services, 'teamBoard').listProjects(ctx.workspace.id)) },
  {
    method: 'POST', path: `${ws}/projects`,
    handler: async (ctx) => {
      const body = compact(parseBody(S.ProjectBody, await ctx.body()))
      return ok(await need(ctx.services, 'teamBoard').createProject(ctx.principal, ctx.workspace.id, body as never), 201)
    },
  },
  { method: 'GET', path: `${ws}/projects/:project`, handler: ctx => ok(projectIn(ctx)) },
  {
    method: 'PATCH', path: `${ws}/projects/:project`,
    handler: async (ctx) => {
      const project = projectIn(ctx)
      const body = compact(parseBody(S.UpdateProjectBody, await ctx.body()))
      return ok(await need(ctx.services, 'teamBoard').updateProject(ctx.principal, project.id, body as never))
    },
  },
  { method: 'GET', path: `${ws}/labels`, handler: ctx => listPage(ctx, need(ctx.services, 'teamBoard').listLabels(ctx.workspace.id)) },
  {
    method: 'GET', path: `${ws}/inbox`,
    handler: (ctx) => {
      const userId = requireUser(ctx)
      const q = ctx.url.searchParams
      return servicePage(need(ctx.services, 'teamBoard').inbox(userId, ctx.workspace.id, compact({
        archived: q.get('archived') === null ? undefined : q.get('archived') === 'true',
        cursor: q.get('cursor') ?? undefined,
      })))
    },
  },
  {
    method: 'POST', path: `${ws}/inbox/mark`,
    handler: async (ctx) => {
      const userId = requireUser(ctx)
      const body = parseBody(S.InboxMarkBody, await ctx.body())
      await need(ctx.services, 'teamBoard').markInbox(userId, body.ids, compact({ read: body.read, archived: body.archived }))
      return ok({ ok: true })
    },
  },

  // ── agents, squads, skills ─────────────────────────────────────────────
  { method: 'GET', path: `${ws}/agents`, handler: ctx => listPage(ctx, need(ctx.services, 'teamAgents').listAgents(ctx.workspace.id, ctx.principal)) },
  {
    method: 'POST', path: `${ws}/agents`,
    handler: async (ctx) => {
      const body = parseBody(S.CreateAgentBody, await ctx.body())
      const input = {
        description: '', instructions: '', conversationStarters: [], runtimeId: null, model: null, thinkingLevel: null, skillIds: [],
        access: { mode: 'owner-only' as const }, maxConcurrentRuns: 6, envCredentialRefs: {}, extraCliArgs: [], mcpServers: [],
        ...compact(body),
      }
      return ok(await need(ctx.services, 'teamAgents').createAgent(ctx.principal, ctx.workspace.id, input as never), 201)
    },
  },
  { method: 'GET', path: `${ws}/agents/:agent`, handler: ctx => ok(agentIn(ctx)) },
  {
    method: 'PATCH', path: `${ws}/agents/:agent`,
    handler: async (ctx) => {
      const agent = agentIn(ctx)
      const body = compact(parseBody(S.UpdateAgentBody, await ctx.body()))
      return ok(await need(ctx.services, 'teamAgents').updateAgent(ctx.principal, agent.id, body as never))
    },
  },
  {
    method: 'POST', path: `${ws}/agents/:agent/archive`,
    handler: async (ctx) => {
      const agent = agentIn(ctx)
      const body = parseBody(S.ArchiveBody, await ctx.body())
      await need(ctx.services, 'teamAgents').setArchived(ctx.principal, agent.id, body.archived)
      return ok({ ok: true })
    },
  },
  { method: 'GET', path: `${ws}/squads`, handler: ctx => listPage(ctx, need(ctx.services, 'teamAgents').listSquads(ctx.workspace.id)) },
  {
    method: 'POST', path: `${ws}/squads`,
    handler: async (ctx) => {
      const body = parseBody(S.CreateSquadBody, await ctx.body())
      agentIn(ctx, body.leaderAgentId)
      return ok(await need(ctx.services, 'teamAgents').createSquad(ctx.principal, ctx.workspace.id, {
        ...body, instructions: body.instructions ?? '',
      } as never), 201)
    },
  },
  { method: 'GET', path: `${ws}/squads/:squad`, handler: ctx => ok(squadIn(ctx)) },
  {
    method: 'PATCH', path: `${ws}/squads/:squad`,
    handler: async (ctx) => {
      const squad = squadIn(ctx)
      const body = compact(parseBody(S.UpdateSquadBody, await ctx.body()))
      return ok(await need(ctx.services, 'teamAgents').updateSquad(ctx.principal, squad.id, body as never))
    },
  },
  {
    method: 'POST', path: `${ws}/squads/:squad/archive`,
    handler: async (ctx) => {
      await need(ctx.services, 'teamAgents').archiveSquad(ctx.principal, squadIn(ctx).id)
      return ok({ ok: true })
    },
  },
  { method: 'GET', path: `${ws}/skills`, handler: ctx => listPage(ctx, need(ctx.services, 'teamAgents').listSkills(ctx.workspace.id)) },
  {
    method: 'POST', path: `${ws}/skills`,
    handler: async (ctx) => {
      const body = parseBody(S.UpsertSkillBody, await ctx.body())
      if (body.id !== undefined) skillIn(ctx, body.id)
      return ok(await need(ctx.services, 'teamAgents').upsertSkill(ctx.principal, ctx.workspace.id, compact({
        id: body.id as SkillId | undefined, name: body.name, description: body.description ?? '', files: body.files, source: { kind: 'manual' as const },
      })), 201)
    },
  },
  {
    method: 'POST', path: `${ws}/skills/import`, maxBodyBytes: SKILL_ARCHIVE_MAX_BODY_BYTES,
    handler: async (ctx) => {
      const body = parseBody(S.ImportSkillBody, await ctx.body())
      const from = 'url' in body
        ? { kind: 'url' as const, url: body.url }
        : { kind: 'archive' as const, bytes: new Uint8Array(Buffer.from(body.archiveBase64, 'base64')) }
      return ok(await need(ctx.services, 'teamAgents').importSkill(ctx.principal, ctx.workspace.id, from), 201)
    },
  },
  { method: 'GET', path: `${ws}/skills/:skill`, handler: ctx => ok(skillIn(ctx)) },
  {
    method: 'POST', path: `${ws}/skills/:skill/refresh`,
    handler: async ctx => ok(await need(ctx.services, 'teamAgents').refreshSkill(ctx.principal, skillIn(ctx).id)),
  },
  {
    method: 'DELETE', path: `${ws}/skills/:skill`,
    handler: async (ctx) => {
      await need(ctx.services, 'teamAgents').deleteSkill(ctx.principal, skillIn(ctx).id)
      return ok({ ok: true })
    },
  },

  // ── runtimes and runs ──────────────────────────────────────────────────
  { method: 'GET', path: `${ws}/runtimes`, handler: ctx => listPage(ctx, need(ctx.services, 'teamRuntimes').list(ctx.workspace.id)) },
  { method: 'GET', path: `${ws}/runtimes/:runtime`, handler: ctx => ok(runtimeIn(ctx)) },
  {
    method: 'PATCH', path: `${ws}/runtimes/:runtime`,
    handler: async (ctx) => {
      const runtime = runtimeIn(ctx)
      const body = parseBody(S.RuntimeVisibilityBody, await ctx.body())
      return ok(await need(ctx.services, 'teamRuntimes').setVisibility(ctx.principal, runtime.id, body.visibility))
    },
  },
  {
    method: 'GET', path: `${ws}/runs`,
    handler: (ctx) => {
      const q = ctx.url.searchParams
      return servicePage(need(ctx.services, 'teamRuns').list(compact({
        workspaceId: ctx.workspace.id,
        issueId: (q.get('issueId') ?? undefined) as IssueId | undefined,
        agentId: (q.get('agentId') ?? undefined) as AgentId | undefined,
        chatSessionId: (q.get('chatSessionId') ?? undefined) as never,
        active: q.get('active') === null ? undefined : q.get('active') === 'true',
        cursor: q.get('cursor') ?? undefined,
      })))
    },
  },
  { method: 'GET', path: `${ws}/runs/:run`, handler: ctx => ok(runIn(ctx)) },
  {
    method: 'GET', path: `${ws}/runs/:run/events`,
    handler: (ctx) => {
      const run = runIn(ctx)
      const raw = ctx.url.searchParams.get('after')
      const afterIndex = raw === null ? undefined : Number(raw)
      if (afterIndex !== undefined && (!Number.isInteger(afterIndex) || afterIndex < -1)) throw new ApiError('invalid', 'after must be an integer')
      const events = need(ctx.services, 'teamRuns').events(run.id, compact({ afterIndex }))
      const start = afterIndex === undefined ? 0 : afterIndex + 1
      return ok({ items: events.map((event, i) => ({ index: start + i, event })) })
    },
  },
  {
    method: 'POST', path: `${ws}/runs/:run/cancel`,
    handler: async ctx => ok(await need(ctx.services, 'teamRuns').cancel(ctx.principal, runIn(ctx).id)),
  },
  {
    method: 'POST', path: `${ws}/runs/:run/retry`,
    handler: async (ctx) => {
      const run = runIn(ctx)
      requireCanRun(ctx, agentIn(ctx, run.agentId))
      return ok(await need(ctx.services, 'teamRuns').retry(ctx.principal, run.id), 201)
    },
  },
  {
    method: 'POST', path: `${ws}/runs/:run/steer`,
    handler: async (ctx) => {
      const run = runIn(ctx)
      const body = parseBody(S.SteerBody, await ctx.body())
      return ok({ delivered: await need(ctx.services, 'teamRuns').steer(ctx.principal, run.id, body.text) })
    },
  },

  // ── autopilots ─────────────────────────────────────────────────────────
  { method: 'GET', path: `${ws}/autopilots`, handler: ctx => listPage(ctx, need(ctx.services, 'teamAutopilots').list(ctx.workspace.id)) },
  {
    method: 'POST', path: `${ws}/autopilots`,
    handler: async (ctx) => {
      const body = parseBody(S.CreateAutopilotBody, await ctx.body())
      if (body.assignee.kind === 'member') throw new ApiError('invalid', 'an autopilot is assigned to an agent or a squad')
      checkAssignable(ctx, body.assignee)
      const result = await need(ctx.services, 'teamAutopilots').create(ctx.principal, ctx.workspace.id, {
        name: body.name,
        runbook: body.runbook,
        assignee: body.assignee,
        projectId: (body.projectId ?? null) as ProjectId | null,
        mode: body.mode,
        subscriberIds: (body.subscriberIds ?? []) as UserId[],
        collaboratorIds: (body.collaboratorIds ?? []) as UserId[],
        triggers: triggersFromDrafts(body.triggers),
      })
      return ok(result, 201)
    },
  },
  {
    method: 'POST', path: `${ws}/autopilots/schedule-preview`,
    handler: async (ctx) => {
      const body = parseBody(S.SchedulePreviewBody, await ctx.body())
      return ok({ nextRuns: need(ctx.services, 'teamAutopilots').previewSchedule(body.cron, body.timeZone, body.count ?? 5) })
    },
  },
  { method: 'GET', path: `${ws}/autopilots/:autopilot`, handler: ctx => ok(autopilotIn(ctx)) },
  {
    method: 'PATCH', path: `${ws}/autopilots/:autopilot`,
    handler: async (ctx) => {
      const autopilot = autopilotIn(ctx)
      const body = parseBody(S.UpdateAutopilotBody, await ctx.body())
      if (body.assignee?.kind === 'member') throw new ApiError('invalid', 'an autopilot is assigned to an agent or a squad')
      checkAssignable(ctx, body.assignee)
      const { triggers, ...rest } = body
      const patch = triggers === undefined ? compact(rest) : { ...compact(rest), triggers: triggersFromDrafts(triggers) }
      return ok(await need(ctx.services, 'teamAutopilots').update(ctx.principal, autopilot.id, patch as never))
    },
  },
  {
    method: 'POST', path: `${ws}/autopilots/:autopilot/run`,
    handler: async (ctx) => {
      const autopilot = autopilotIn(ctx)
      checkAssignable(ctx, autopilot.assignee)
      return ok(await need(ctx.services, 'teamAutopilots').runNow(ctx.principal, autopilot.id), 201)
    },
  },
  {
    method: 'POST', path: `${ws}/autopilots/:autopilot/triggers/:trigger/rotate`,
    handler: async (ctx) => {
      const autopilot = autopilotIn(ctx)
      const trigger = autopilot.triggers.find(t => t.id === ctx.params['trigger'])
      if (trigger === undefined || trigger.kind !== 'webhook') throw new ApiError('not_found', 'webhook trigger not found')
      return ok(await need(ctx.services, 'teamAutopilots').rotateWebhookToken(ctx.principal, autopilot.id, trigger.id))
    },
  },
  { method: 'GET', path: `${ws}/autopilots/:autopilot/runs`, handler: ctx => listPage(ctx, need(ctx.services, 'teamAutopilots').runs(autopilotIn(ctx).id)) },
  { method: 'GET', path: `${ws}/autopilots/:autopilot/next-runs`, handler: ctx => ok(need(ctx.services, 'teamAutopilots').nextRuns(autopilotIn(ctx).id)) },
  {
    method: 'POST', path: `${ws}/autopilots/:autopilot/archive`,
    handler: async ctx => ok(await need(ctx.services, 'teamAutopilots').archive(ctx.principal, autopilotIn(ctx).id)),
  },
  {
    method: 'PUT', path: `${ws}/autopilots/:autopilot/triggers/:trigger/signing-secret`,
    handler: async (ctx) => {
      const autopilot = autopilotIn(ctx)
      const trigger = autopilot.triggers.find(t => t.id === ctx.params['trigger'])
      if (trigger === undefined || trigger.kind !== 'webhook') throw new ApiError('not_found', 'webhook trigger not found')
      const body = parseBody(S.SigningSecretBody, await ctx.body())
      return ok(await need(ctx.services, 'teamAutopilots').setSigningSecret(ctx.principal, autopilot.id, trigger.id, body.secret))
    },
  },
  {
    method: 'GET', path: `${ws}/autopilots/:autopilot/deliveries`,
    handler: ctx => listPage(ctx, need(ctx.services, 'teamAutopilots').deliveries(autopilotIn(ctx).id)),
  },
  {
    method: 'POST', path: `${ws}/autopilots/:autopilot/deliveries/:delivery/replay`,
    handler: async (ctx) => {
      const autopilots = need(ctx.services, 'teamAutopilots')
      const autopilot = autopilotIn(ctx)
      const delivery = autopilots.deliveries(autopilot.id).find(d => d.id === ctx.params['delivery'])
      if (delivery === undefined) throw new ApiError('not_found', 'delivery not found')
      checkAssignable(ctx, autopilot.assignee)
      return ok(await autopilots.replay(ctx.principal, delivery.id), 201)
    },
  },

  // ── integrations: Git hosts and IM channels ────────────────────────────
  { method: 'GET', path: `${ws}/vcs/providers`, handler: ctx => listPage(ctx, need(ctx.services, 'teamVcs').providerKinds()) },
  { method: 'GET', path: `${ws}/vcs/connections`, handler: ctx => listPage(ctx, need(ctx.services, 'teamVcs').connections(ctx.workspace.id)) },
  {
    method: 'POST', path: `${ws}/vcs/connections`,
    handler: async (ctx) => {
      const body = parseBody(S.VcsConnectBody, await ctx.body())
      return ok(await need(ctx.services, 'teamVcs').connect(ctx.principal, ctx.workspace.id, body), 201)
    },
  },
  {
    method: 'DELETE', path: `${ws}/vcs/connections/:connection`,
    handler: async (ctx) => {
      const vcs = need(ctx.services, 'teamVcs')
      const id = ctx.params['connection'] as VcsConnectionId
      if (!vcs.connections(ctx.workspace.id).some(c => c.id === id)) throw new ApiError('not_found', 'connection not found')
      await vcs.disconnect(ctx.principal, id)
      return ok({ ok: true })
    },
  },
  {
    method: 'PATCH', path: `${ws}/vcs/connections/:connection`,
    handler: async (ctx) => {
      const vcs = need(ctx.services, 'teamVcs')
      const id = ctx.params['connection'] as VcsConnectionId
      if (!vcs.connections(ctx.workspace.id).some(c => c.id === id)) throw new ApiError('not_found', 'connection not found')
      const body = compact(parseBody(S.VcsSettingsBody, await ctx.body()))
      return ok(await vcs.updateSettings(ctx.principal, id, body))
    },
  },
  {
    method: 'GET', path: `${ws}/vcs/connections/:connection/webhook`,
    handler: ctx => ok({ webhookUrl: need(ctx.services, 'teamVcs').webhookUrl(vcsConnectionIn(ctx).id) }),
  },
  {
    method: 'POST', path: `${ws}/vcs/connections/:connection/webhook/rotate`,
    handler: async (ctx) => {
      const vcs = need(ctx.services, 'teamVcs')
      const connection = vcsConnectionIn(ctx)
      const { webhookSecret } = await vcs.rotateWebhookSecret(ctx.principal, connection.id)
      return ok({ webhookUrl: vcs.webhookUrl(connection.id), webhookSecret })
    },
  },
  {
    method: 'GET', path: `${ws}/vcs/connections/:connection/repositories`,
    handler: ctx => listPage(ctx, need(ctx.services, 'teamVcs').repositories(vcsConnectionIn(ctx).id)),
  },
  {
    method: 'GET', path: `${ws}/vcs/connections/:connection/pull-requests`,
    handler: ctx => listPage(ctx, need(ctx.services, 'teamVcs').pullRequests(vcsConnectionIn(ctx).id)),
  },
  {
    method: 'POST', path: `${ws}/pull-requests/:pr/refresh`,
    handler: async (ctx) => {
      const vcs = need(ctx.services, 'teamVcs')
      const pr = vcs.getPullRequest((ctx.params['pr'] ?? '') as PullRequestId)
      const inWorkspace = pr !== undefined && vcs.connections(ctx.workspace.id).some(c => c.id === pr.connectionId)
      if (pr === undefined || !inWorkspace) throw new ApiError('not_found', 'pull request not found')
      return ok(await vcs.refresh(pr.id))
    },
  },
  { method: 'GET', path: `${ws}/channels/providers`, handler: ctx => listPage(ctx, need(ctx.services, 'teamChannels').providerKinds()) },
  { method: 'GET', path: `${ws}/channels`, handler: ctx => listPage(ctx, need(ctx.services, 'teamChannels').installations(ctx.workspace.id)) },
  {
    method: 'POST', path: `${ws}/channels`,
    handler: async (ctx) => {
      const body = parseBody(S.ChannelInstallBody, await ctx.body())
      agentIn(ctx, body.agentId)
      return ok(await need(ctx.services, 'teamChannels').install(ctx.principal, ctx.workspace.id, {
        provider: body.provider,
        agentId: body.agentId as AgentId,
        credentialRefs: body.credentialRefs ?? {},
        settings: body.settings ?? {},
        secrets: body.secrets,
      }), 201)
    },
  },
  {
    method: 'DELETE', path: `${ws}/channels/:installation`,
    handler: async (ctx) => {
      const channels = need(ctx.services, 'teamChannels')
      const id = ctx.params['installation'] as ChannelInstallationId
      if (!channels.installations(ctx.workspace.id).some(c => c.id === id)) throw new ApiError('not_found', 'channel not found')
      await channels.uninstall(ctx.principal, id)
      return ok({ ok: true })
    },
  },

  {
    method: 'PATCH', path: `${ws}/channels/:installation`,
    handler: async (ctx) => {
      const channels = need(ctx.services, 'teamChannels')
      const id = ctx.params['installation'] as ChannelInstallationId
      if (!channels.installations(ctx.workspace.id).some(c => c.id === id)) throw new ApiError('not_found', 'channel not found')
      const body = parseBody(S.ChannelUpdateBody, await ctx.body())
      let installation: ChannelInstallation | undefined
      if (body.agentId !== undefined) {
        const agent = agentIn(ctx, body.agentId)
        installation = await channels.setAgent(ctx.principal, id, agent.id)
      }
      if (body.enabled !== undefined) installation = await channels.setEnabled(ctx.principal, id, body.enabled)
      return ok(installation)
    },
  },
  {
    method: 'POST', path: `${ws}/channels/bindings/redeem`,
    handler: async (ctx) => {
      requireUser(ctx)
      const body = parseBody(S.RedeemBindingBody, await ctx.body())
      // The service checks the redeemer is a member of the code's installation workspace.
      return ok(await need(ctx.services, 'teamChannels').redeemBindingCode(ctx.principal, body.code))
    },
  },

  {
    method: 'POST', path: `${ws}/channels/:installation/bindings`,
    handler: async (ctx) => {
      const installation = channelIn(ctx)
      const body = parseBody(S.BindUserBody, await ctx.body())
      if (need(ctx.services, 'teamWorkspaces').roleOf(ctx.workspace.id, body.userId as UserId) === undefined) {
        throw new ApiError('invalid', 'userId is not a member of this workspace')
      }
      await need(ctx.services, 'teamChannels').bindUser(ctx.principal, installation.id, body.externalUserId, body.userId as UserId)
      return ok({ ok: true }, 201)
    },
  },
  {
    method: 'GET', path: `${ws}/channels/:installation/bindings`,
    handler: ctx => listPage(ctx, need(ctx.services, 'teamChannels').bindings(ctx.principal, channelIn(ctx).id)),
  },
  {
    method: 'DELETE', path: `${ws}/channels/:installation/bindings/:external`,
    handler: async (ctx) => {
      const installation = channelIn(ctx)
      await need(ctx.services, 'teamChannels').unbindUser(ctx.principal, installation.id, ctx.params['external'] ?? '')
      return ok({ ok: true })
    },
  },

  // ── private chat ───────────────────────────────────────────────────────
  {
    method: 'GET', path: `${ws}/chats`,
    handler: (ctx) => {
      requireUser(ctx)
      return listPage(ctx, need(ctx.services, 'teamChat').list(ctx.principal, ctx.workspace.id))
    },
  },
  {
    method: 'POST', path: `${ws}/chats`,
    handler: async (ctx) => {
      requireUser(ctx)
      const body = parseBody(S.CreateChatBody, await ctx.body())
      requireCanRun(ctx, agentIn(ctx, body.agentId))
      return ok(await need(ctx.services, 'teamChat').create(ctx.principal, ctx.workspace.id, body.agentId as AgentId, compact({
        projectId: body.projectId as ProjectId | null | undefined, title: body.title,
      })), 201)
    },
  },
  { method: 'GET', path: `${ws}/chats/:chat`, handler: ctx => ok(chatIn(ctx)) },
  {
    method: 'PATCH', path: `${ws}/chats/:chat`,
    handler: async (ctx) => {
      const chat = chatIn(ctx)
      const { projectId, ...rest } = parseBody(S.UpdateChatBody, await ctx.body())
      const project = projectId === null || projectId === undefined ? projectId : projectIn(ctx, projectId).id
      const patch = compact({ ...rest, projectId: project })
      return ok(await need(ctx.services, 'teamChat').update(ctx.principal, chat.id, patch))
    },
  },
  { method: 'GET', path: `${ws}/chats/:chat/messages`, handler: ctx => listPage(ctx, need(ctx.services, 'teamChat').messages(chatIn(ctx).id)) },
  {
    method: 'POST', path: `${ws}/chats/:chat/messages`,
    handler: async (ctx) => {
      const chat = chatIn(ctx)
      requireCanRun(ctx, agentIn(ctx, chat.agentId))
      const body = parseBody(S.ChatSendBody, await ctx.body())
      return ok(await need(ctx.services, 'teamChat').send(ctx.principal, chat.id, body.text, body.attachmentIds), 201)
    },
  },
  {
    method: 'POST', path: `${ws}/chats/:chat/clear`,
    handler: async (ctx) => {
      await need(ctx.services, 'teamChat').clearContext(ctx.principal, chatIn(ctx).id)
      return ok({ ok: true })
    },
  },
]

/** Workspace id type guard for tests and the SSE filter. */
export type { WorkspaceId }
