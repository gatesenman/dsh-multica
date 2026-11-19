/**
 * Contracts v3 routes: VCS webhook-secret rotation and repository list, channel binding list and agent switch, and
 * re-pointing a chat's project.
 */
/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call,
   typescript/no-unsafe-return -- JSON response bodies are asserted structurally. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startHarness, type Harness, type Json } from './harness.ts'

let h: Harness
let owner: string
let mia: string
let miaId: string
let adaId: string
let W: string
let other: string
const post = async (path: string, body: unknown, token = owner): Promise<Json> => {
  const r = await h.call(token, 'POST', `${W}${path}`, body)
  if (r.status >= 300) throw new Error(`${path}: ${JSON.stringify(r.json)}`)
  return r.json
}

beforeAll(async () => {
  h = await startHarness()
  const a = h.team.addUser('Ada')
  const m = h.team.addUser('Mia')
  owner = a.token
  mia = m.token
  miaId = m.user.id
  adaId = a.user.id
  W = `/workspaces/${h.team.addWorkspace(a.user, 'acme', 'ACME', [{ user: m.user, role: 'member' }]).id}`
  other = `/workspaces/${h.team.addWorkspace(a.user, 'other', 'OTH').id}`
})
afterAll(async () => { await h?.close() })

describe('VCS (v3)', () => {
  it('rotates a webhook secret for admins only and lists repositories with counts', async () => {
    const { connection, webhookSecret } = await post('/vcs/connections', { provider: 'github', baseUrl: 'https://api.github.com', token: 't' })
    const denied = await h.call(mia, 'POST', `${W}/vcs/connections/${connection.id}/webhook/rotate`)
    expect(denied.status).toBe(403)
    const rotated = await h.call(owner, 'POST', `${W}/vcs/connections/${connection.id}/webhook/rotate`)
    expect(rotated.status).toBe(200)
    expect(rotated.json.webhookUrl).toBe(`https://team.example/api/team/hooks/vcs/${connection.id}`)
    expect(rotated.json.webhookSecret).not.toBe(webhookSecret)
    expect((await h.call(owner, 'POST', `${W}/vcs/connections/vcs_missing/webhook/rotate`)).status).toBe(404)

    const issue = await post('/issues', { title: 'x' })
    await post(`/issues/${issue.id}/pull-requests`, { url: 'https://github.com/acme/web/pull/1' })
    await post(`/issues/${issue.id}/pull-requests`, { url: 'https://github.com/acme/web/pull/2' })
    const repos = await h.call(mia, 'GET', `${W}/vcs/connections/${connection.id}/repositories`)
    expect(repos.status).toBe(200)
    expect(repos.json.items).toMatchObject([{ repo: 'acme/web', url: 'https://github.com/acme/web', pullRequestCount: 2, openPullRequestCount: 2 }])
  })
})

describe('channels (v3)', () => {
  it('lists bindings (all for admins, own for members) and switches the agent', async () => {
    const builder = await post('/agents', { name: 'Builder', provider: 'dsh', access: { mode: 'workspace' } })
    const reviewer = await post('/agents', { name: 'Reviewer', provider: 'dsh', access: { mode: 'workspace' } })
    const foreign = (await h.call(owner, 'POST', `${other}/agents`, { name: 'Far', provider: 'dsh' })).json
    const channel = await post('/channels', { provider: 'slack', agentId: builder.id, secrets: { botToken: 'x' } })
    await post(`/channels/${channel.id}/bindings`, { externalUserId: 'U1', userId: miaId })
    await post(`/channels/${channel.id}/bindings`, { externalUserId: 'U2', userId: adaId })
    const all = await h.call(owner, 'GET', `${W}/channels/${channel.id}/bindings`)
    expect(all.json.items.map((b: Json) => [b.externalUserId, b.userId])).toEqual([['U1', miaId], ['U2', adaId]])
    const own = await h.call(mia, 'GET', `${W}/channels/${channel.id}/bindings`)
    expect(own.json.items.map((b: Json) => b.externalUserId)).toEqual(['U1'])

    expect((await h.call(mia, 'PATCH', `${W}/channels/${channel.id}`, { agentId: reviewer.id })).status).toBe(403)
    expect((await h.call(owner, 'PATCH', `${W}/channels/${channel.id}`, { agentId: foreign.id })).status).toBe(404)
    expect((await h.call(owner, 'PATCH', `${W}/channels/${channel.id}`, {})).status).toBe(400)
    const switched = await h.call(owner, 'PATCH', `${W}/channels/${channel.id}`, { agentId: reviewer.id, enabled: false })
    expect(switched.status).toBe(200)
    expect(switched.json).toMatchObject({ agentId: reviewer.id, enabled: false })
  })
})

describe('chats (v3)', () => {
  it('re-points a chat project and clears it', async () => {
    const agent = await post('/agents', { name: 'Helper', provider: 'dsh', access: { mode: 'workspace' } })
    const project = await post('/projects', { name: 'Launch' })
    const foreign = (await h.call(owner, 'POST', `${other}/projects`, { name: 'Far' })).json
    const chat = await post('/chats', { agentId: agent.id })
    expect((await h.call(owner, 'PATCH', `${W}/chats/${chat.id}`, { projectId: foreign.id })).status).toBe(404)
    const set = await h.call(owner, 'PATCH', `${W}/chats/${chat.id}`, { projectId: project.id })
    expect(set.json.projectId).toBe(project.id)
    const cleared = await h.call(owner, 'PATCH', `${W}/chats/${chat.id}`, { projectId: null })
    expect(cleared.json.projectId).toBeNull()
  })
})
