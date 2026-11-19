/** Agent Access (403), TeamError → HTTP mapping, pagination, CSRF, body limits, and local-owner mode. */
/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call,
   typescript/no-unsafe-return, typescript/no-unsafe-argument -- JSON response bodies are asserted structurally. */
import { afterEach, describe, expect, it } from 'vitest'
import { TEAM_ERROR_STATUS } from '../src/errors.ts'
import { startHarness, type Harness } from './harness.ts'

let h: Harness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

async function scenario() {
  h = await startHarness()
  const owner = h.team.addUser('Owner')
  const member = h.team.addUser('Member')
  const ws = h.team.addWorkspace(owner.user, 'acme', 'ACME', [{ user: member.user, role: 'admin' }])
  const W = `/workspaces/${ws.id}`
  const priv = (await h.call(owner.token, 'POST', `${W}/agents`, { name: 'Private', provider: 'dsh' })).json
  const open = (await h.call(owner.token, 'POST', `${W}/agents`, { name: 'Open', provider: 'dsh', access: { mode: 'workspace' } })).json
  return { h, owner, member, ws, W, priv, open }
}

describe('Agent Access', () => {
  it('returns 403 when an admin assigns an owner-only agent, and creates no run', async () => {
    const { h, member, W, priv } = await scenario()
    const r = await h.call(member.token, 'POST', `${W}/issues`, { title: 'x', assignee: { kind: 'agent', agentId: priv.id } })
    expect(r.status).toBe(403)
    expect(r.json.error.code).toBe('forbidden')
    expect(h.team.state.runs.size).toBe(0)
    expect(h.team.state.issues.size).toBe(0)
  })

  it('returns 403 for reassigning, rerunning, chatting with, and retrying an owner-only agent', async () => {
    const { h, owner, member, W, priv } = await scenario()
    const issue = (await h.call(member.token, 'POST', `${W}/issues`, { title: 'x' })).json
    expect((await h.call(member.token, 'PATCH', `${W}/issues/${issue.id}`, { assignee: { kind: 'agent', agentId: priv.id } })).status).toBe(403)
    expect((await h.call(member.token, 'POST', `${W}/issues/${issue.id}/rerun`, { agentId: priv.id })).status).toBe(403)
    expect((await h.call(member.token, 'POST', `${W}/chats`, { agentId: priv.id })).status).toBe(403)
    const assigned = (await h.call(owner.token, 'PATCH', `${W}/issues/${issue.id}`, { assignee: { kind: 'agent', agentId: priv.id } })).json
    expect(assigned.assignee.agentId).toBe(priv.id)
    const run = [...h.team.state.runs.values()][0]!
    await h.team.services.teamRuns.fail(run.id, 'timeout', 'x')
    expect((await h.call(member.token, 'POST', `${W}/runs/${run.id}/retry`)).status).toBe(403)
    expect((await h.call(owner.token, 'POST', `${W}/runs/${run.id}/retry`)).status).toBe(201)
  })

  it('lets any member run a workspace-access agent: assignment enqueues exactly one run', async () => {
    const { h, member, W, open } = await scenario()
    const issue = (await h.call(member.token, 'POST', `${W}/issues`, { title: 'go', assignee: { kind: 'agent', agentId: open.id } })).json
    const runs = (await h.call(member.token, 'GET', `${W}/issues/${issue.id}/runs`)).json
    expect(runs.items).toHaveLength(1)
    expect(runs.items[0]).toMatchObject({ agentId: open.id, status: 'queued', trigger: { kind: 'assignment', issueId: issue.id } })
  })

  it('previews mention triggers with the Access block reason', async () => {
    const { h, member, W, priv, open } = await scenario()
    const issue = (await h.call(member.token, 'POST', `${W}/issues`, { title: 'x' })).json
    const body = `[@Private](mention://agent/${priv.id}) and [@Open](mention://agent/${open.id})`
    const r = await h.call(member.token, 'POST', `${W}/issues/${issue.id}/comments/preview`, { body })
    expect(r.json.triggers).toEqual([
      { agentId: priv.id, via: 'mention', blockedReason: 'Access does not allow you to run this agent' },
      { agentId: open.id, via: 'mention', blockedReason: null },
    ])
  })

  it('confines an agent-run token to its workspace and keeps it out of member-only routes', async () => {
    const { h, owner, W, ws, open } = await scenario()
    const other = h.team.addWorkspace(owner.user, 'other', 'OTH')
    const runToken = h.team.addRunToken(open.id, ws.id)
    expect((await h.call(runToken, 'POST', `${W}/issues`, { title: 'by agent' })).status).toBe(201)
    expect((await h.call(runToken, 'GET', `/workspaces/${other.id}/issues`)).status).toBe(403)
    expect((await h.call(runToken, 'GET', `${W}/inbox`)).status).toBe(403)
  })
})

describe('error mapping', () => {
  it('maps every TeamError code to its documented status', () => {
    expect(TEAM_ERROR_STATUS).toEqual({
      invalid: 400, unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 409, rate_limited: 429, unavailable: 503,
    })
  })

  it('answers 409 conflict, 400 invalid, 404 not_found, and 405 with the error envelope', async () => {
    const { h, owner, W } = await scenario()
    const dup = await h.call(owner.token, 'POST', '/workspaces', { slug: 'acme2', name: 'x', issuePrefix: 'X' })
    expect(dup.status).toBe(201)
    expect((await h.call(owner.token, 'POST', '/workspaces', { slug: 'acme2', name: 'x', issuePrefix: 'X' })).json).toEqual({
      error: { code: 'conflict', message: 'slug already taken' },
    })
    const bad = await h.call(owner.token, 'POST', `${W}/issues`, { title: '' })
    expect(bad.status).toBe(400)
    expect(bad.json.error.message).toMatch(/^title:/)
    expect((await h.call(owner.token, 'GET', `${W}/issues/ACME-999`)).status).toBe(404)
    expect((await h.call(owner.token, 'GET', '/workspaces/nope')).status).toBe(404)
    expect((await h.call(owner.token, 'PUT', '/workspaces')).status).toBe(405)
    expect((await h.call(owner.token, 'GET', '/unknown')).status).toBe(404)
  })

  it('answers 503 when a provider is missing while health keeps reporting', async () => {
    const { h, owner, W } = await scenario()
    ;(h.team.services as { teamVcs?: unknown }).teamVcs = undefined
    const r = await h.call(owner.token, 'GET', `${W}/vcs/connections`)
    expect(r.status).toBe(503)
    expect(r.json.error.code).toBe('unavailable')
    const health = await h.call(null, 'GET', '/health')
    expect(health.json.services.teamVcs).toBe(false)
    expect(health.json.services.teamBoard).toBe(true)
  })
})

describe('pagination', () => {
  it('pages array results with opaque cursors and validates limit', async () => {
    const { h, owner, W } = await scenario()
    for (let i = 0; i < 5; i++) await h.call(owner.token, 'POST', `${W}/projects`, { name: `P${i}` })
    const first = await h.call(owner.token, 'GET', `${W}/projects?limit=2`)
    expect(first.json.items.map((p: { name: string }) => p.name)).toEqual(['P0', 'P1'])
    const second = await h.call(owner.token, 'GET', `${W}/projects?limit=2&cursor=${first.json.nextCursor}`)
    expect(second.json.items.map((p: { name: string }) => p.name)).toEqual(['P2', 'P3'])
    const third = await h.call(owner.token, 'GET', `${W}/projects?limit=2&cursor=${second.json.nextCursor}`)
    expect(third.json).toMatchObject({ items: [{ name: 'P4' }], nextCursor: null })
    expect((await h.call(owner.token, 'GET', `${W}/projects?limit=0`)).status).toBe(400)
    expect((await h.call(owner.token, 'GET', `${W}/projects?cursor=garbage`)).status).toBe(400)
  })

  it('passes service cursors through for issues', async () => {
    const { h, owner, W } = await scenario()
    for (let i = 0; i < 3; i++) await h.call(owner.token, 'POST', `${W}/issues`, { title: `I${i}` })
    const first = await h.call(owner.token, 'GET', `${W}/issues?limit=2`)
    expect(first.json.items).toHaveLength(2)
    const next = await h.call(owner.token, 'GET', `${W}/issues?limit=2&cursor=${first.json.nextCursor}`)
    expect(next.json).toMatchObject({ items: [{ title: 'I2' }], nextCursor: null })
  })
})

describe('request guards', () => {
  it('rejects cross-origin writes and non-JSON bodies', async () => {
    const { h, owner, W } = await scenario()
    const cross = await h.call(owner.token, 'POST', `${W}/issues`, { title: 'x' }, { origin: 'https://evil.example' })
    expect(cross.status).toBe(403)
    const same = await h.call(owner.token, 'POST', `${W}/issues`, { title: 'x' }, { origin: new URL(h.base).origin })
    expect(same.status).toBe(201)
    const plain = await fetch(`${h.base}${W}/issues`, { method: 'POST', headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'text/plain' }, body: '{}' })
    expect(plain.status).toBe(400)
  })

  it('caps request bodies', async () => {
    h = await startHarness({ maxBodyBytes: 2048 })
    const owner = h.team.addUser('Owner')
    const ws = h.team.addWorkspace(owner.user, 'acme', 'ACME')
    const r = await h.call(owner.token, 'POST', `/workspaces/${ws.id}/issues`, { title: 'x', description: 'y'.repeat(4096) })
    expect(r.status).toBe(400)
    expect(r.json.error.message).toBe('request body exceeds 2048 bytes')
  })

  it('local-owner mode authenticates credential-less loopback requests as the local owner only', async () => {
    h = await startHarness({ localOwner: true })
    const me = await h.call(null, 'GET', '/me')
    expect(me.status).toBe(200)
    expect(me.json.user.id).toBe(h.team.localOwner.id)
    // A presented but invalid credential never falls back.
    expect((await h.call('bogus', 'GET', '/me')).status).toBe(401)
  })
})

describe('local-owner operator gate', () => {
  it('treats a request the operator gate admits as the local owner, and never a bearer request', async () => {
    h = await startHarness({ localOwner: true, operator: req => req.headers.cookie === 'dsh-auth-x=ok' })
    const viaCookie = await h.call(null, 'GET', '/me', undefined, { cookie: 'dsh-auth-x=ok' })
    expect(viaCookie.json.user.id).toBe(h.team.localOwner.id)
    expect((await h.call(null, 'GET', '/me', undefined, { cookie: 'dsh-auth-x=bad' })).status).toBe(401)
  })
})
