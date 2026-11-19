import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { PullRequestId, VcsConnectionId } from '@deepseek-ai/dsh-team-contracts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { VCS_ACTIVITY, VCS_WEBHOOK_MAX_BYTES } from '../src/index.ts'
import type { ParsedPullRequest } from '../src/index.ts'
import { ADMIN, MEMBER, OUTSIDER, WS, boot, prBody, user } from './harness.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function connected(config: { publicBaseUrl?: string } = {}, pool?: MemoryMediaPool) {
  const env = await boot(pool, config)
  contexts.push(env.ctx)
  const result = await env.service.connect(user(ADMIN), WS, { provider: 'github', baseUrl: 'https://api.github.com/', token: ' ghp_x ' })
  const secret = result.webhookSecret
  const hook = (body: Uint8Array, headers: Record<string, string> = {}) =>
    env.service.receiveWebhook(result.connection.id, { 'x-test-secret': secret, ...headers }, body)
  return { ...env, ...result, hook }
}

describe('connect / disconnect', () => {
  it('stores token and generated webhook secret as credentials, never in the record', async () => {
    const env = await connected({ publicBaseUrl: 'https://team.example.com/' })
    expect(env.connection).toMatchObject({ provider: 'github', baseUrl: 'https://api.github.com', workspaceId: WS })
    expect(env.webhookUrl).toBe(`https://team.example.com/api/team/hooks/vcs/${env.connection.id}`)
    expect(env.webhookSecret).toMatch(/^[0-9a-f]{64}$/)
    expect(env.fakes.secrets.get(env.connection.tokenRef)).toBe('ghp_x')
    expect(env.fakes.secrets.get(env.connection.webhookSecretRef)).toBe(env.webhookSecret)
    expect(JSON.stringify(env.service.connections(WS))).not.toContain('ghp_x')
    expect(JSON.stringify(env.service.connections(WS))).not.toContain(env.webhookSecret)
    await env.service.disconnect(user(ADMIN), env.connection.id)
    expect(env.fakes.secrets.size).toBe(0)
    expect(env.service.connections(WS)).toEqual([])
  })

  it('defaults the webhook URL to the listener origin', async () => {
    const env = await connected()
    expect(env.webhookUrl).toBe(`http://127.0.0.1:3080/api/team/hooks/vcs/${env.connection.id}`)
  })

  it('rolls credentials back when token verification fails', async () => {
    const env = await boot()
    contexts.push(env.ctx)
    env.github.verifyError = new Error('Bad credentials')
    await expect(env.service.connect(user(ADMIN), WS, { provider: 'github', baseUrl: 'https://api.github.com', token: 't' }))
      .rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('Bad credentials') as unknown })
    expect(env.fakes.secrets.size).toBe(0)
    expect(env.service.connections(WS)).toEqual([])
  })

  it('requires a workspace admin, a registered provider, and an http(s) base URL', async () => {
    const env = await boot()
    contexts.push(env.ctx)
    await expect(env.service.connect(user(MEMBER), WS, { provider: 'github', baseUrl: 'https://api.github.com', token: 't' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(env.service.connect(user(ADMIN), WS, { provider: 'gitlab', baseUrl: 'https://gitlab.com', token: 't' })).rejects.toMatchObject({ code: 'invalid' })
    await expect(env.service.connect(user(ADMIN), WS, { provider: 'github', baseUrl: 'ftp://x', token: 't' })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('provider registration is exclusive per kind and disposable', async () => {
    const env = await boot()
    contexts.push(env.ctx)
    expect(() => env.service.registerProvider(env.github)).toThrow(/already registered/)
    expect(env.service.providerKinds()).toEqual(['github'])
  })
})

describe('webhook response matrix', () => {
  it('404 unknown connection, 401 bad signature, 400 bad payload, 413 too large, 200 ignored/accepted', async () => {
    const env = await connected()
    expect((await env.service.receiveWebhook('nope' as VcsConnectionId, {}, prBody())).httpStatus).toBe(404)
    expect((await env.hook(prBody(), { 'x-test-secret': 'wrong' })).httpStatus).toBe(401)
    expect((await env.hook(new TextEncoder().encode('{'))).httpStatus).toBe(400)
    expect((await env.hook(new Uint8Array(VCS_WEBHOOK_MAX_BYTES + 1))).httpStatus).toBe(413)
    expect(await env.hook(new TextEncoder().encode('{"ignore":true}'))).toEqual({ httpStatus: 200, body: { status: 'ignored', pullRequestId: null } })
    expect(await env.hook(prBody())).toMatchObject({ httpStatus: 200, body: { status: 'accepted' } })
  })

  it('503 when the connection provider is not installed', async () => {
    const env = await connected()
    // The provider plugin unloading removes it from the registry (HMR disposal).
    env.unregisterGithub()
    expect(env.service.providerKinds()).toEqual([])
    expect((await env.hook(prBody())).httpStatus).toBe(503)
    env.service.registerProvider(env.github)
    expect((await env.hook(prBody())).httpStatus).toBe(200)
  })
})

describe('auto-linking rules', () => {
  it('links keys in branch and title (any case) and after closing keywords, never bare body mentions', async () => {
    const env = await connected()
    await env.hook(prBody({ branch: 'dsh-1-login', title: 'Dsh-2: tidy' }, 'Related to DSH-3.\nFixes DSH-4\nCloses DSH-99'))
    const [pr] = env.service.pullRequests(env.connection.id)
    expect(pr?.linkedIssueIds).toEqual(['issue-1', 'issue-2', 'issue-4'])
    expect(env.service.pullRequestsForIssue('issue-3' as never)).toEqual([])
    expect(env.fakes.activity.filter(a => a.kind === VCS_ACTIVITY.linked).map(a => a.issueId)).toEqual(['issue-1', 'issue-2', 'issue-4'])
    expect(env.fakes.activity[0]).toMatchObject({ actor: { kind: 'system', source: 'team-vcs' }, data: { manual: false, number: 42 } })
  })

  it('does not link identifiers glued to other words or numbers', async () => {
    const env = await connected()
    await env.hook(prBody({ branch: 'xdsh-1', title: 'DSH-12x DSH-1' }))
    expect(env.service.pullRequests(env.connection.id)[0]?.linkedIssueIds).toEqual(['issue-1'])
  })

  it('respects the autoLinkPrs setting', async () => {
    const env = await connected()
    await env.service.updateSettings(user(ADMIN), env.connection.id, { autoLinkPrs: false })
    await env.hook(prBody({ title: 'DSH-1' }))
    expect(env.service.pullRequests(env.connection.id)[0]?.linkedIssueIds).toEqual([])
    await expect(env.service.updateSettings(user(MEMBER), env.connection.id, { autoLinkPrs: true })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(env.service.updateSettings(user(ADMIN), env.connection.id, { statusOnAllMerged: 'shipped' })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('manual unlink excludes the issue from future auto-linking; manual link lifts the exclusion', async () => {
    const env = await connected()
    await env.hook(prBody({ title: 'DSH-1' }))
    const prId = env.service.pullRequests(env.connection.id)[0]!.id
    await env.service.unlink(user(MEMBER), 'issue-1' as never, prId)
    await env.hook(prBody({ title: 'DSH-1 (edited)' }))
    expect(env.service.getPullRequest(prId)).toMatchObject({ linkedIssueIds: [], excludedIssueIds: ['issue-1'] })
    const relinked = await env.service.linkManually(user(MEMBER), 'issue-1' as never, 'https://github.com/acme/widgets/pull/42/')
    expect(relinked).toMatchObject({ linkedIssueIds: ['issue-1'], excludedIssueIds: [] })
    expect(env.fakes.activity.map(a => [a.kind, a.actor.kind])).toEqual([
      [VCS_ACTIVITY.linked, 'system'], [VCS_ACTIVITY.unlinked, 'member'], [VCS_ACTIVITY.linked, 'member'],
    ])
    await expect(env.service.unlink(user(OUTSIDER), 'issue-1' as never, prId)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(env.service.unlink(user(MEMBER), 'issue-2' as never, prId)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('manual link fetches an unseen PR through the provider; unknown URLs are not_found', async () => {
    const env = await connected()
    const url = 'https://github.com/acme/widgets/pull/7'
    env.github.fetchable.set(url, JSON.parse(new TextDecoder().decode(prBody({ number: 7, url, title: 'no key' }))) as ParsedPullRequest)
    const pr = await env.service.linkManually({ kind: 'agent-run', agentId: 'a1' as never, runId: 'r1', workspaceId: WS }, 'issue-2' as never, url)
    expect(pr).toMatchObject({ number: 7, linkedIssueIds: ['issue-2'] })
    expect(env.fakes.activity.at(-1)).toMatchObject({ actor: { kind: 'agent', agentId: 'a1', runId: 'r1' }, data: { manual: true } })
    await expect(env.service.linkManually(user(MEMBER), 'issue-2' as never, 'https://github.com/acme/widgets/pull/8')).rejects.toMatchObject({ code: 'not_found' })
    await expect(env.service.linkManually(user(MEMBER), 'issue-2' as never, 'nope')).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('merge → status automation', () => {
  it('moves the issue to statusOnAllMerged only when every live linked PR merged', async () => {
    const env = await connected()
    await env.hook(prBody({ number: 1, title: 'DSH-1 part one' }))
    await env.hook(prBody({ number: 2, title: 'DSH-1 part two' }))
    await env.hook(prBody({ number: 3, title: 'DSH-1 abandoned' }))
    await env.hook(prBody({ number: 3, title: 'DSH-1 abandoned', state: 'closed' }))
    await env.hook(prBody({ number: 1, title: 'DSH-1 part one', state: 'merged' }))
    expect(env.fakes.updates).toEqual([]) // PR 2 still open
    await env.hook(prBody({ number: 2, title: 'DSH-1 part two', state: 'merged' }))
    expect(env.fakes.updates).toEqual([{ principal: user(ADMIN), issueId: 'issue-1', patch: { status: 'done' } }])
    expect(env.fakes.activity.filter(a => a.kind === VCS_ACTIVITY.allMerged)).toMatchObject([{ issueId: 'issue-1', data: { from: 'in_progress', to: 'done' } }])
    expect(env.fakes.activity.filter(a => a.kind === VCS_ACTIVITY.state).map(a => a.data['to'])).toEqual(['closed', 'merged', 'merged'])
    // A redelivered merge does not move the issue again.
    await env.hook(prBody({ number: 2, title: 'DSH-1 part two', state: 'merged' }))
    expect(env.fakes.updates).toHaveLength(1)
  })

  it('honors a custom status, null (leave alone), and never reopens done/cancelled issues', async () => {
    const env = await connected()
    await env.service.updateSettings(user(ADMIN), env.connection.id, { statusOnAllMerged: 'in_review' })
    await env.hook(prBody({ number: 1, title: 'DSH-1', state: 'merged' }))
    expect(env.fakes.updates.map(u => u.patch)).toEqual([{ status: 'in_review' }])
    await env.service.updateSettings(user(ADMIN), env.connection.id, { statusOnAllMerged: null })
    await env.hook(prBody({ number: 2, title: 'DSH-2', state: 'merged' }))
    expect(env.fakes.updates).toHaveLength(1)
    await env.service.updateSettings(user(ADMIN), env.connection.id, { statusOnAllMerged: 'done' })
    env.fakes.issues.set('issue-3' as never, { ...env.fakes.issues.get('issue-3' as never)!, status: 'cancelled' })
    await env.hook(prBody({ number: 3, title: 'DSH-3', state: 'merged' }))
    expect(env.fakes.updates).toHaveLength(1)
  })

  it('a manual link of an already merged PR applies the rule', async () => {
    const env = await connected()
    await env.hook(prBody({ number: 9, title: 'no key', state: 'merged' }))
    await env.service.linkManually(user(MEMBER), 'issue-4' as never, 'https://github.com/acme/widgets/pull/42')
    expect(env.fakes.updates).toMatchObject([{ issueId: 'issue-4', patch: { status: 'done' } }])
  })
})

describe('CI + mergeability refresh', () => {
  it('refreshes in the background after a webhook and merges the snapshot', async () => {
    const env = await connected()
    env.github.refreshResult = { state: 'open', ci: 'failure', mergeable: 'conflicting', additions: 10, deletions: 2 }
    const events: string[] = []
    env.ctx.on('team/pull-request-changed', (pr) => { events.push(pr.ci) })
    const answer = await env.hook(prBody({ title: 'DSH-1' }))
    await env.service.whenIdle()
    const prId = (answer.body as { pullRequestId: PullRequestId }).pullRequestId
    expect(env.service.getPullRequest(prId)).toMatchObject({ ci: 'failure', mergeable: 'conflicting', additions: 10 })
    expect(events).toEqual(['unknown', 'failure'])
    // A later webhook without CI info keeps the mirrored values.
    env.github.refreshResult = null
    await env.hook(prBody({ title: 'DSH-1 v2' }))
    await env.service.whenIdle()
    expect(env.service.getPullRequest(prId)).toMatchObject({ ci: 'failure', mergeable: 'conflicting', title: 'DSH-1 v2' })
  })

  it('a refresh that observes the merge applies the status rule', async () => {
    const env = await connected()
    await env.service.updateSettings(user(ADMIN), env.connection.id, { mirrorCiAndMergeability: false })
    const answer = await env.hook(prBody({ title: 'DSH-2' }))
    expect(env.github.refreshCalls).toBe(0)
    env.github.refreshResult = { state: 'merged', ci: 'success', mergeable: 'unknown', additions: 1, deletions: 1 }
    await env.service.refresh((answer.body as { pullRequestId: PullRequestId }).pullRequestId)
    expect(env.fakes.updates).toMatchObject([{ issueId: 'issue-2', patch: { status: 'done' } }])
  })
})

describe('persistence', () => {
  it('keeps connections and PR links across a restart', async () => {
    const pool = new MemoryMediaPool()
    const first = await connected({}, pool)
    await first.hook(prBody({ title: 'DSH-1' }))
    await first.service.whenIdle()
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)
    const second = await boot(pool)
    contexts.push(second.ctx)
    expect(second.service.connections(WS).map(c => c.id)).toEqual([first.connection.id])
    expect(second.service.pullRequestsForIssue('issue-1' as never)).toHaveLength(1)
  })
})

describe('webhook secret rotation (contracts v3)', () => {
  it('mints a new secret; the old one stops verifying immediately; admins only', async () => {
    const env = await connected()
    const oldSecret = env.webhookSecret
    await expect(env.service.rotateWebhookSecret(user(MEMBER), env.connection.id)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(env.service.rotateWebhookSecret(user(ADMIN), 'nope' as VcsConnectionId)).rejects.toMatchObject({ code: 'not_found' })
    const { webhookSecret } = await env.service.rotateWebhookSecret(user(ADMIN), env.connection.id)
    expect(webhookSecret).toMatch(/^[0-9a-f]{64}$/)
    expect(webhookSecret).not.toBe(oldSecret)
    expect(env.fakes.secrets.get(env.connection.webhookSecretRef)).toBe(webhookSecret)
    expect(JSON.stringify(env.service.connections(WS))).not.toContain(webhookSecret)
    expect((await env.hook(prBody(), { 'x-test-secret': oldSecret })).httpStatus).toBe(401)
    expect((await env.hook(prBody(), { 'x-test-secret': webhookSecret })).httpStatus).toBe(200)
    // The connection keeps its id, settings, and pull requests.
    expect(env.service.connections(WS).map(c => c.id)).toEqual([env.connection.id])
    expect(env.service.pullRequests(env.connection.id)).toHaveLength(1)
  })
})

describe('repositories (contracts v3)', () => {
  it('records each repository a PR event names, with counts, and keeps it after its PRs are gone', async () => {
    const pool = new MemoryMediaPool()
    const env = await connected({}, pool)
    expect(env.service.repositories(env.connection.id)).toEqual([])
    await env.hook(prBody())
    await env.hook(prBody({ number: 43, url: 'https://github.com/acme/widgets/pull/43', state: 'merged' }))
    await env.hook(prBody({ repo: 'acme/api', number: 1, url: 'https://github.com/acme/api/pull/1', state: 'draft' }))
    await env.service.whenIdle()
    const repos = env.service.repositories(env.connection.id)
    expect(repos.map(r => [r.repo, r.url, r.pullRequestCount, r.openPullRequestCount])).toEqual([
      ['acme/api', 'https://github.com/acme/api', 1, 1],
      ['acme/widgets', 'https://github.com/acme/widgets', 2, 1],
    ])
    for (const r of repos) {
      expect(r.connectionId).toBe(env.connection.id)
      expect(r.lastEventAt).not.toBeNull()
      expect(Date.parse(r.firstSeenAt)).toBeLessThanOrEqual(Date.parse(r.lastEventAt ?? ''))
    }

    // Survives a restart (durable rows, not a PR projection).
    await env.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(env.ctx), 1)
    const second = await boot(pool)
    contexts.push(second.ctx)
    expect(second.service.repositories(env.connection.id).map(r => r.repo)).toEqual(['acme/api', 'acme/widgets'])

    await second.service.disconnect(user(ADMIN), env.connection.id)
    expect(second.service.repositories(env.connection.id)).toEqual([])
  })
})
