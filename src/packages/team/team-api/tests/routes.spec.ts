/**
 * Route contract tests: every route in TEAM_ROUTES requires authentication
 * (except health), rejects non-members with 403, and answers its documented
 * success status for a member over the in-memory fakes.
 */
/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call,
   typescript/no-unsafe-return, typescript/no-unsafe-argument -- JSON response bodies are asserted structurally. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEAM_ROUTES } from '../src/routes.ts'
import { startHarness, type Harness, type Json } from './harness.ts'

interface Sample {
  readonly path: string
  readonly body?: unknown
  readonly status: number
  /** Destructive samples run last. */
  readonly late?: boolean
}

let h: Harness
let owner: string
let outsider: string
const samples = new Map<string, Sample>()

beforeAll(async () => {
  h = await startHarness()
  const a = h.team.addUser('Ada')
  const o = h.team.addUser('Oscar')
  const m = h.team.addUser('Mia')
  owner = a.token
  outsider = o.token
  const ws = h.team.addWorkspace(a.user, 'acme', 'ACME', [{ user: m.user, role: 'member' }])
  h.team.addWorkspace(o.user, 'other', 'OTH')
  const runtime = h.team.addRuntime(ws.id, a.user.id)
  const W = `/workspaces/${ws.id}`
  const post = async (path: string, body: unknown): Promise<Json> => {
    const r = await h.call(owner, 'POST', `${W}${path}`, body)
    if (r.status >= 300) throw new Error(`${path}: ${JSON.stringify(r.json)}`)
    return r.json
  }
  const agent = await post('/agents', { name: 'Builder', provider: 'dsh', access: { mode: 'workspace' } })
  const agent2 = await post('/agents', { name: 'Archivist', provider: 'dsh' })
  const squad = await post('/squads', { name: 'Core', leaderAgentId: agent.id, members: [{ kind: 'agent', agentId: agent.id, role: 'lead' }] })
  const skill = await post('/skills', { name: 'review', files: { 'SKILL.md': '# review' } })
  const skill2 = await post('/skills', { name: 'drop-me', files: { 'SKILL.md': '# x' } })
  const project = await post('/projects', { name: 'Launch' })
  const issue = await post('/issues', { title: 'First', assignee: { kind: 'agent', agentId: agent.id } })
  const doomed = await post('/issues', { title: 'Delete me' })
  const comment = await post(`/issues/${issue.id}/comments`, { body: 'hello' })
  const pr = await post(`/issues/${issue.id}/pull-requests`, { url: 'https://github.com/acme/app/pull/7' })
  const runs = await h.call(owner, 'GET', `${W}/issues/${issue.id}/runs`)
  const run = runs.json.items[0]
  const { autopilot } = await post('/autopilots', {
    name: 'Nightly', runbook: 'Triage', assignee: { kind: 'agent', agentId: agent.id }, mode: 'create_issue',
    triggers: [{ kind: 'schedule', cron: '0 9 * * 1', timeZone: 'Asia/Shanghai' }, { kind: 'webhook' }],
  })
  const webhook = autopilot.triggers.find((t: { kind: string }) => t.kind === 'webhook')
  const conn = await post('/vcs/connections', { provider: 'github', baseUrl: 'https://api.github.com', token: 'ghp_x' })
  const channel = await post('/channels', { provider: 'telegram', agentId: agent.id, secrets: { botToken: 'x' } })
  const linked = await post(`/issues/${issue.id}/pull-requests`, { url: 'https://github.com/acme/app/pull/9' })
  const urlSkill = await post('/skills/import', { url: 'https://github.com/acme/skills/tree/main/refreshable' })
  const delivery = (await h.call(owner, 'GET', `${W}/autopilots/${autopilot.id}/deliveries`)).json.items[0]
  const chat = await post('/chats', { agentId: agent.id })
  const invitation = await post('/invitations', { email: 'revoke@example.com', role: 'member' })
  const { run: failedRun } = await post(`/chats/${chat.id}/messages`, { text: 'fail please' })
  await h.team.services.teamRuns.fail(failedRun.id, 'timeout', 'boom')
  void comment

  const s = (method: string, path: string, sample: Sample): void => { samples.set(`${method} ${path}`, sample) }
  s('GET', '/health', { path: '/health', status: 200 })
  s('GET', '/me', { path: '/me', status: 200 })
  s('GET', '/workspaces', { path: '/workspaces', status: 200 })
  s('POST', '/workspaces', { path: '/workspaces', body: { slug: 'newco', name: 'NewCo', issuePrefix: 'NEW' }, status: 201 })
  s('GET', '/workspaces/:ws', { path: W, status: 200 })
  s('PATCH', '/workspaces/:ws', { path: W, body: { description: 'd' }, status: 200 })
  s('GET', '/workspaces/:ws/members', { path: `${W}/members`, status: 200 })
  s('POST', '/workspaces/:ws/invitations', { path: `${W}/invitations`, body: { email: 'x@example.com', role: 'member' }, status: 201 })
  s('GET', '/workspaces/:ws/invitations', { path: `${W}/invitations`, status: 200 })
  s('DELETE', '/workspaces/:ws/invitations/:invitation', { path: `${W}/invitations/${invitation.invitationId}`, status: 200, late: true })
  s('PATCH', '/workspaces/:ws/members/:user', { path: `${W}/members/${m.user.id}`, body: { role: 'admin' }, status: 200 })
  s('DELETE', '/workspaces/:ws/members/:user', { path: `${W}/members/${m.user.id}`, status: 200, late: true })
  s('GET', '/workspaces/:ws/issues', { path: `${W}/issues?status=todo,in_progress&limit=10`, status: 200 })
  s('POST', '/workspaces/:ws/issues', { path: `${W}/issues`, body: { title: 'Another', priority: 'high' }, status: 201 })
  s('GET', '/workspaces/:ws/issues/:issue', { path: `${W}/issues/ACME-1`, status: 200 })
  s('PATCH', '/workspaces/:ws/issues/:issue', { path: `${W}/issues/${issue.id}`, body: { status: 'in_progress' }, status: 200 })
  s('DELETE', '/workspaces/:ws/issues/:issue', { path: `${W}/issues/${doomed.id}`, status: 200, late: true })
  s('GET', '/workspaces/:ws/issues/:issue/comments', { path: `${W}/issues/${issue.id}/comments`, status: 200 })
  s('POST', '/workspaces/:ws/issues/:issue/comments', { path: `${W}/issues/${issue.id}/comments`, body: { body: 'more' }, status: 201 })
  s('POST', '/workspaces/:ws/issues/:issue/comments/preview', {
    path: `${W}/issues/${issue.id}/comments/preview`, body: { body: `[@Builder](mention://agent/${agent.id})` }, status: 200,
  })
  s('GET', '/workspaces/:ws/issues/:issue/activity', { path: `${W}/issues/${issue.id}/activity`, status: 200 })
  s('GET', '/workspaces/:ws/issues/:issue/runs', { path: `${W}/issues/${issue.id}/runs`, status: 200 })
  s('POST', '/workspaces/:ws/issues/:issue/rerun', { path: `${W}/issues/${issue.id}/rerun`, body: {}, status: 201 })
  s('POST', '/workspaces/:ws/issues/:issue/subscription', { path: `${W}/issues/${issue.id}/subscription`, body: { subscribed: true }, status: 200 })
  s('GET', '/workspaces/:ws/issues/:issue/pull-requests', { path: `${W}/issues/${issue.id}/pull-requests`, status: 200 })
  s('POST', '/workspaces/:ws/issues/:issue/pull-requests', {
    path: `${W}/issues/${issue.id}/pull-requests`, body: { url: 'https://github.com/acme/app/pull/8' }, status: 201,
  })
  s('DELETE', '/workspaces/:ws/issues/:issue/pull-requests/:pr', { path: `${W}/issues/${issue.id}/pull-requests/${pr.id}`, status: 200, late: true })
  s('GET', '/workspaces/:ws/projects', { path: `${W}/projects`, status: 200 })
  s('POST', '/workspaces/:ws/projects', { path: `${W}/projects`, body: { name: 'P2', resources: [{ kind: 'git', url: 'https://x/y.git' }] }, status: 201 })
  s('GET', '/workspaces/:ws/projects/:project', { path: `${W}/projects/${project.id}`, status: 200 })
  s('PATCH', '/workspaces/:ws/projects/:project', { path: `${W}/projects/${project.id}`, body: { status: 'in_progress' }, status: 200 })
  s('GET', '/workspaces/:ws/labels', { path: `${W}/labels`, status: 200 })
  s('GET', '/workspaces/:ws/inbox', { path: `${W}/inbox`, status: 200 })
  s('POST', '/workspaces/:ws/inbox/mark', { path: `${W}/inbox/mark`, body: { ids: ['x'], read: true }, status: 200 })
  s('GET', '/workspaces/:ws/agents', { path: `${W}/agents`, status: 200 })
  s('POST', '/workspaces/:ws/agents', { path: `${W}/agents`, body: { name: 'Third', provider: 'claude-code', model: 'sonnet' }, status: 201 })
  s('GET', '/workspaces/:ws/agents/:agent', { path: `${W}/agents/${agent.id}`, status: 200 })
  s('PATCH', '/workspaces/:ws/agents/:agent', { path: `${W}/agents/${agent.id}`, body: { runtimeId: runtime.id, model: 'deepseek/deepseek-chat' }, status: 200 })
  s('POST', '/workspaces/:ws/agents/:agent/archive', { path: `${W}/agents/${agent2.id}/archive`, body: { archived: true }, status: 200, late: true })
  s('GET', '/workspaces/:ws/squads', { path: `${W}/squads`, status: 200 })
  s('POST', '/workspaces/:ws/squads', { path: `${W}/squads`, body: { name: 'S2', leaderAgentId: agent.id, members: [] }, status: 201 })
  s('GET', '/workspaces/:ws/squads/:squad', { path: `${W}/squads/${squad.id}`, status: 200 })
  s('PATCH', '/workspaces/:ws/squads/:squad', { path: `${W}/squads/${squad.id}`, body: { instructions: 'route' }, status: 200 })
  s('POST', '/workspaces/:ws/squads/:squad/archive', { path: `${W}/squads/${squad.id}/archive`, status: 200, late: true })
  s('GET', '/workspaces/:ws/skills', { path: `${W}/skills`, status: 200 })
  s('POST', '/workspaces/:ws/skills', { path: `${W}/skills`, body: { name: 'lint', files: { 'SKILL.md': '# lint' } }, status: 201 })
  s('POST', '/workspaces/:ws/skills/import', { path: `${W}/skills/import`, body: { url: 'https://github.com/acme/skills/tree/main/deploy' }, status: 201 })
  s('GET', '/workspaces/:ws/skills/:skill', { path: `${W}/skills/${skill.id}`, status: 200 })
  s('DELETE', '/workspaces/:ws/skills/:skill', { path: `${W}/skills/${skill2.id}`, status: 200, late: true })
  s('GET', '/workspaces/:ws/runtimes', { path: `${W}/runtimes`, status: 200 })
  s('GET', '/workspaces/:ws/runtimes/:runtime', { path: `${W}/runtimes/${runtime.id}`, status: 200 })
  s('PATCH', '/workspaces/:ws/runtimes/:runtime', { path: `${W}/runtimes/${runtime.id}`, body: { visibility: 'public' }, status: 200 })
  s('GET', '/workspaces/:ws/runs', { path: `${W}/runs?active=true`, status: 200 })
  s('GET', '/workspaces/:ws/runs/:run', { path: `${W}/runs/${run.id}`, status: 200 })
  s('GET', '/workspaces/:ws/runs/:run/events', { path: `${W}/runs/${run.id}/events`, status: 200 })
  s('POST', '/workspaces/:ws/runs/:run/cancel', { path: `${W}/runs/${run.id}/cancel`, status: 200, late: true })
  s('POST', '/workspaces/:ws/runs/:run/retry', { path: `${W}/runs/${failedRun.id}/retry`, status: 201 })
  s('POST', '/workspaces/:ws/runs/:run/steer', { path: `${W}/runs/${run.id}/steer`, body: { text: 'focus' }, status: 200 })
  s('GET', '/workspaces/:ws/autopilots', { path: `${W}/autopilots`, status: 200 })
  s('POST', '/workspaces/:ws/autopilots', {
    path: `${W}/autopilots`, status: 201,
    body: { name: 'A2', runbook: 'x', assignee: { kind: 'agent', agentId: agent.id }, mode: 'run_only', triggers: [] },
  })
  s('POST', '/workspaces/:ws/autopilots/schedule-preview', {
    path: `${W}/autopilots/schedule-preview`, body: { cron: '0 9 * * 1', timeZone: 'Asia/Shanghai', count: 3 }, status: 200,
  })
  s('GET', '/workspaces/:ws/autopilots/:autopilot', { path: `${W}/autopilots/${autopilot.id}`, status: 200 })
  s('PATCH', '/workspaces/:ws/autopilots/:autopilot', { path: `${W}/autopilots/${autopilot.id}`, body: { status: 'paused' }, status: 200 })
  s('POST', '/workspaces/:ws/autopilots/:autopilot/run', { path: `${W}/autopilots/${autopilot.id}/run`, status: 201 })
  s('POST', '/workspaces/:ws/autopilots/:autopilot/triggers/:trigger/rotate', {
    path: `${W}/autopilots/${autopilot.id}/triggers/${webhook.id}/rotate`, status: 200,
  })
  s('GET', '/workspaces/:ws/autopilots/:autopilot/runs', { path: `${W}/autopilots/${autopilot.id}/runs`, status: 200 })
  s('GET', '/workspaces/:ws/autopilots/:autopilot/next-runs', { path: `${W}/autopilots/${autopilot.id}/next-runs`, status: 200 })
  s('POST', '/workspaces/:ws/autopilots/:autopilot/archive', { path: `${W}/autopilots/${autopilot.id}/archive`, status: 200, late: true })
  s('PUT', '/workspaces/:ws/autopilots/:autopilot/triggers/:trigger/signing-secret', {
    path: `${W}/autopilots/${autopilot.id}/triggers/${webhook.id}/signing-secret`, body: { secret: 'shh-very-secret' }, status: 200,
  })
  s('GET', '/workspaces/:ws/autopilots/:autopilot/deliveries', { path: `${W}/autopilots/${autopilot.id}/deliveries`, status: 200 })
  s('POST', '/workspaces/:ws/autopilots/:autopilot/deliveries/:delivery/replay', {
    path: `${W}/autopilots/${autopilot.id}/deliveries/${delivery.id}/replay`, status: 201,
  })
  s('POST', '/workspaces/:ws/skills/:skill/refresh', { path: `${W}/skills/${urlSkill.id}/refresh`, status: 200 })
  s('PATCH', '/workspaces/:ws/vcs/connections/:connection', {
    path: `${W}/vcs/connections/${conn.connection.id}`, body: { statusOnAllMerged: 'in_review' }, status: 200,
  })
  s('POST', '/workspaces/:ws/pull-requests/:pr/refresh', { path: `${W}/pull-requests/${linked.id}/refresh`, status: 200 })
  s('PATCH', '/workspaces/:ws/channels/:installation', { path: `${W}/channels/${channel.id}`, body: { enabled: false }, status: 200 })
  s('POST', '/workspaces/:ws/channels/bindings/redeem', { path: `${W}/channels/bindings/redeem`, body: { code: 'ABCD-EFGH' }, status: 200 })
  s('GET', '/workspaces/:ws/vcs/providers', { path: `${W}/vcs/providers`, status: 200 })
  s('GET', '/workspaces/:ws/vcs/connections/:connection/webhook', { path: `${W}/vcs/connections/${conn.connection.id}/webhook`, status: 200 })
  s('GET', '/workspaces/:ws/vcs/connections/:connection/pull-requests', {
    path: `${W}/vcs/connections/${conn.connection.id}/pull-requests`, status: 200,
  })
  s('POST', '/workspaces/:ws/vcs/connections/:connection/webhook/rotate', {
    path: `${W}/vcs/connections/${conn.connection.id}/webhook/rotate`, status: 200,
  })
  s('GET', '/workspaces/:ws/vcs/connections/:connection/repositories', {
    path: `${W}/vcs/connections/${conn.connection.id}/repositories`, status: 200,
  })
  s('GET', '/workspaces/:ws/channels/:installation/bindings', { path: `${W}/channels/${channel.id}/bindings`, status: 200 })
  s('GET', '/workspaces/:ws/channels/providers', { path: `${W}/channels/providers`, status: 200 })
  s('POST', '/workspaces/:ws/channels/:installation/bindings', {
    path: `${W}/channels/${channel.id}/bindings`, body: { externalUserId: 'U42', userId: a.user.id }, status: 201,
  })
  s('DELETE', '/workspaces/:ws/channels/:installation/bindings/:external', { path: `${W}/channels/${channel.id}/bindings/U42`, status: 200 })
  s('GET', '/workspaces/:ws/vcs/connections', { path: `${W}/vcs/connections`, status: 200 })
  s('POST', '/workspaces/:ws/vcs/connections', {
    path: `${W}/vcs/connections`, body: { provider: 'gitea', baseUrl: 'https://gitea.example.com', token: 't' }, status: 201,
  })
  s('DELETE', '/workspaces/:ws/vcs/connections/:connection', { path: `${W}/vcs/connections/${conn.connection.id}`, status: 200, late: true })
  s('GET', '/workspaces/:ws/channels', { path: `${W}/channels`, status: 200 })
  s('POST', '/workspaces/:ws/channels', { path: `${W}/channels`, body: { provider: 'slack', agentId: agent.id, secrets: { botToken: 'x' } }, status: 201 })
  s('DELETE', '/workspaces/:ws/channels/:installation', { path: `${W}/channels/${channel.id}`, status: 200, late: true })
  s('GET', '/workspaces/:ws/chats', { path: `${W}/chats`, status: 200 })
  s('POST', '/workspaces/:ws/chats', { path: `${W}/chats`, body: { agentId: agent.id, title: 'Q' }, status: 201 })
  s('GET', '/workspaces/:ws/chats/:chat', { path: `${W}/chats/${chat.id}`, status: 200 })
  s('PATCH', '/workspaces/:ws/chats/:chat', { path: `${W}/chats/${chat.id}`, body: { pinned: true }, status: 200 })
  s('GET', '/workspaces/:ws/chats/:chat/messages', { path: `${W}/chats/${chat.id}/messages`, status: 200 })
  s('POST', '/workspaces/:ws/chats/:chat/messages', { path: `${W}/chats/${chat.id}/messages`, body: { text: 'hi' }, status: 201 })
  s('POST', '/workspaces/:ws/chats/:chat/clear', { path: `${W}/chats/${chat.id}/clear`, status: 200 })
})

afterAll(async () => { await h?.close() })

const routeKeys = TEAM_ROUTES.map(r => `${r.method} ${r.path}`)

describe('route table', () => {
  it('has a contract sample for every route', () => {
    expect(routeKeys.filter(key => !samples.has(key))).toEqual([])
    expect(new Set(routeKeys).size).toBe(routeKeys.length)
  })
})

describe.each(routeKeys)('%s', (key) => {
  const [method] = key.split(' ') as [string]
  const route = TEAM_ROUTES.find(r => `${r.method} ${r.path}` === key)!

  it('requires authentication', async () => {
    const sample = samples.get(key)!
    const r = await h.call(null, method, sample.path, sample.body)
    if (route.auth === false) expect(r.status).toBe(200)
    else {
      expect(r.status).toBe(401)
      expect(r.json.error.code).toBe('unauthenticated')
    }
  })

  it.runIf(route.path.startsWith('/workspaces/:ws'))('rejects non-members with 403', async () => {
    const sample = samples.get(key)!
    const r = await h.call(outsider, method, sample.path, sample.body)
    expect(r.status).toBe(403)
    expect(r.json.error.code).toBe('forbidden')
  })
})

describe('member success paths', () => {
  it('answers each route with its documented status (destructive routes last)', async () => {
    const ordered = [...samples.entries()].sort(([, a], [, b]) => Number(a.late ?? false) - Number(b.late ?? false))
    const failures: string[] = []
    for (const [key, sample] of ordered) {
      const [method] = key.split(' ') as [string]
      const r = await h.call(owner, method, sample.path, sample.body)
      if (r.status !== sample.status) failures.push(`${key} → ${r.status} ${JSON.stringify(r.json)}`)
    }
    expect(failures).toEqual([])
  })
})
