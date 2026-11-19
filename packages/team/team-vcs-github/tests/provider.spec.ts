import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { FakeHost, connection, fixture } from '../../team-vcs/tests/provider-fixtures.ts'
import { GitHubVcsProvider, githubMergeable } from '../src/provider.ts'

const dir = join(import.meta.dirname, 'fixtures')
const conn = connection('github', 'https://api.github.com')
const signal = new AbortController().signal

describe('GitHub X-Hub-Signature-256 verification (recorded fixtures)', () => {
  it('accepts the recorded signed pull_request delivery and normalizes it', async () => {
    const { body, headers } = fixture(dir, 'pull_request.opened')
    const parsed = await new GitHubVcsProvider(new FakeHost().env()).parseWebhook(conn, headers, body)
    expect(parsed).toEqual({
      pr: {
        provider: 'github', repo: 'acme/widgets', number: 42, url: 'https://github.com/acme/widgets/pull/42',
        title: 'DSH-7 Fix login redirect', author: 'octo-dev', branch: 'dsh-7-login', state: 'open',
        additions: 12, deletions: 3, ci: 'unknown', mergeable: 'clean',
      },
      body: 'Speeds up the redirect.\n\nRelated to DSH-9\nCloses DSH-8',
    })
  })

  it('maps a merged close to state merged', async () => {
    const { body, headers } = fixture(dir, 'pull_request.closed-merged')
    expect((await new GitHubVcsProvider(new FakeHost().env()).parseWebhook(conn, headers, body))?.pr.state).toBe('merged')
  })

  it('rejects a tampered body, a wrong secret, and a missing or sha1 signature', async () => {
    const { body, headers } = fixture(dir, 'pull_request.opened')
    const provider = new GitHubVcsProvider(new FakeHost().env())
    const tampered = new Uint8Array(body)
    tampered[10] = tampered[10]! ^ 1
    await expect(provider.parseWebhook(conn, headers, tampered)).rejects.toMatchObject({ code: 'unauthenticated' })
    const wrong = new GitHubVcsProvider(new FakeHost().env({ TEAM_VCS_TEST_TOKEN: 't', TEAM_VCS_TEST_WEBHOOK_SECRET: 'other-secret' }))
    await expect(wrong.parseWebhook(conn, headers, body)).rejects.toMatchObject({ code: 'unauthenticated' })
    const { 'x-hub-signature-256': _sig, ...unsigned } = headers
    await expect(provider.parseWebhook(conn, unsigned, body)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(provider.parseWebhook(conn, { ...unsigned, 'x-hub-signature': 'sha1=00' }, body)).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('verifies but ignores non-pull_request events (ping)', async () => {
    const { body, headers } = fixture(dir, 'ping')
    expect(await new GitHubVcsProvider(new FakeHost().env()).parseWebhook(conn, headers, body)).toBeNull()
  })

  it('fails as unavailable when the webhook secret is not stored', async () => {
    const { body, headers } = fixture(dir, 'ping')
    await expect(new GitHubVcsProvider(new FakeHost().env({})).parseWebhook(conn, headers, body)).rejects.toMatchObject({ code: 'unavailable' })
  })
})

describe('GitHub REST (fake host, no network)', () => {
  it('verifies the token with GET /user and a Bearer header', async () => {
    const host = new FakeHost().on('https://api.github.com/user', { login: 'octo-dev' })
    await new GitHubVcsProvider(host.env()).verifyConnection(conn, signal)
    expect(host.requests[0]).toMatchObject({ url: 'https://api.github.com/user', headers: { authorization: 'Bearer tok-123' } })
    const denied = new FakeHost().on('https://api.github.com/user', { message: 'Bad credentials' }, 401)
    await expect(new GitHubVcsProvider(denied.env()).verifyConnection(conn, signal)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('refreshes state, mergeability, and CI from check runs + combined status', async () => {
    const base = 'https://api.github.com/repos/acme/widgets'
    const host = new FakeHost()
      .on(`${base}/pulls/42`, { number: 42, html_url: 'https://github.com/acme/widgets/pull/42', state: 'open', mergeable_state: 'dirty', head: { sha: 's1' }, additions: 5, deletions: 1 })
      .on(`${base}/commits/s1/check-runs?per_page=100`, { check_runs: [{ status: 'completed', conclusion: 'success' }, { status: 'in_progress', conclusion: null }] })
      .on(`${base}/commits/s1/status`, { state: 'success', statuses: [{ state: 'success' }] })
    const pr = { repo: 'acme/widgets', number: 42 } as never
    expect(await new GitHubVcsProvider(host.env()).refresh(conn, pr, signal))
      .toEqual({ state: 'open', ci: 'pending', mergeable: 'conflicting', additions: 5, deletions: 1 })
    host.on(`${base}/commits/s1/check-runs?per_page=100`, { check_runs: [{ status: 'completed', conclusion: 'failure' }] })
    expect((await new GitHubVcsProvider(host.env()).refresh(conn, pr, signal)).ci).toBe('failure')
  })

  it('fetches a PR by web URL for manual linking, only on its own host', async () => {
    const host = new FakeHost().on('https://api.github.com/repos/acme/widgets/pulls/7', {
      number: 7, html_url: 'https://github.com/acme/widgets/pull/7', state: 'open', title: 't', head: { ref: 'b' }, user: { login: 'u' },
    })
    const provider = new GitHubVcsProvider(host.env())
    expect((await provider.fetchPullRequest(conn, 'https://github.com/acme/widgets/pull/7', signal))?.pr.number).toBe(7)
    expect(await provider.fetchPullRequest(conn, 'https://gitlab.com/acme/widgets/pull/7', signal)).toBeNull()
    expect(await provider.fetchPullRequest(conn, 'not a url', signal)).toBeNull()
  })

  it('maps mergeable_state', () => {
    expect(['clean', 'unstable', 'dirty', 'blocked', 'behind', 'unknown', undefined].map(githubMergeable))
      .toEqual(['clean', 'clean', 'conflicting', 'blocked', 'blocked', 'unknown', 'unknown'])
  })
})
