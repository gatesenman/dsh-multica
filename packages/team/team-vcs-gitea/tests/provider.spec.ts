import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { FakeHost, connection, fixture } from '../../team-vcs/tests/provider-fixtures.ts'
import { GiteaVcsProvider, giteaStatusCi } from '../src/provider.ts'

const dir = join(import.meta.dirname, 'fixtures')
const gitea = connection('gitea', 'https://git.example.org')
const forgejo = connection('forgejo', 'https://git.example.org')
const signal = new AbortController().signal

describe('Gitea X-Gitea-Signature verification (recorded fixtures)', () => {
  it('accepts the recorded pull_request delivery and normalizes it', async () => {
    const { body, headers } = fixture(dir, 'gitea.pull_request.opened')
    expect(await new GiteaVcsProvider('gitea', new FakeHost().env()).parseWebhook(gitea, headers, body)).toEqual({
      pr: {
        provider: 'gitea', repo: 'acme/infra', number: 3, url: 'https://git.example.org/acme/infra/pulls/3',
        title: 'Add healthcheck', author: 'tea-dev', branch: 'dsh-30-health', state: 'open', additions: 40, deletions: 0,
        ci: 'unknown', mergeable: 'clean',
      },
      body: 'resolves: DSH-31',
    })
  })

  it('rejects tampering and a prefixed (GitHub-style) signature', async () => {
    const { body, headers } = fixture(dir, 'gitea.pull_request.opened')
    const provider = new GiteaVcsProvider('gitea', new FakeHost().env())
    const tampered = new TextEncoder().encode(new TextDecoder().decode(body).replace('Add healthcheck', 'Add healthcheck!'))
    await expect(provider.parseWebhook(gitea, headers, tampered)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(provider.parseWebhook(gitea, { ...headers, 'x-gitea-signature': `sha256=${headers['x-gitea-signature']!}` }, body))
      .rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('verifies but ignores non-PR events', async () => {
    const { body, headers } = fixture(dir, 'gitea.issue_comment')
    expect(await new GiteaVcsProvider('gitea', new FakeHost().env()).parseWebhook(gitea, headers, body)).toBeNull()
  })
})

describe('Forgejo X-Forgejo-Signature verification (recorded fixtures)', () => {
  it('accepts the recorded Forgejo delivery as kind forgejo, merged', async () => {
    const { body, headers } = fixture(dir, 'forgejo.pull_request.closed')
    expect((await new GiteaVcsProvider('forgejo', new FakeHost().env()).parseWebhook(forgejo, headers, body))?.pr)
      .toMatchObject({ provider: 'forgejo', state: 'merged', mergeable: 'unknown' })
  })

  it('prefers X-Forgejo-Signature over the compatibility header', async () => {
    const { body, headers } = fixture(dir, 'forgejo.pull_request.closed')
    await expect(new GiteaVcsProvider('forgejo', new FakeHost().env()).parseWebhook(forgejo, { ...headers, 'x-forgejo-signature': '00'.repeat(32) }, body))
      .rejects.toMatchObject({ code: 'unauthenticated' })
    // Without the Forgejo header, the Gitea-compatible one is checked.
    const { 'x-forgejo-signature': _s, ...compat } = headers
    await expect(new GiteaVcsProvider('forgejo', new FakeHost().env()).parseWebhook(forgejo, compat, body)).resolves.not.toBeNull()
  })
})

describe('Gitea/Forgejo REST (fake host, no network)', () => {
  it('verifies with `Authorization: token` on /api/v1/user', async () => {
    const host = new FakeHost().on('https://git.example.org/api/v1/user', { login: 'tea-dev' })
    await new GiteaVcsProvider('forgejo', host.env()).verifyConnection(forgejo, signal)
    expect(host.requests[0]?.headers['authorization']).toBe('token tok-123')
  })

  it('refreshes from the pull and its combined status', async () => {
    const api = 'https://git.example.org/api/v1/repos/acme/infra'
    const host = new FakeHost()
      .on(`${api}/pulls/3`, { number: 3, html_url: 'https://git.example.org/acme/infra/pulls/3', state: 'open', mergeable: false, head: { sha: 'f00' }, additions: 1, deletions: 2 })
      .on(`${api}/commits/f00/status`, { state: 'warning', statuses: [{ status: 'warning' }] })
    expect(await new GiteaVcsProvider('gitea', host.env()).refresh(gitea, { repo: 'acme/infra', number: 3 } as never, signal))
      .toEqual({ state: 'open', ci: 'neutral', mergeable: 'conflicting', additions: 1, deletions: 2 })
    expect(giteaStatusCi({ state: 'success', statuses: [] })).toBe('unknown')
  })

  it('fetches by web URL on its own host only', async () => {
    const host = new FakeHost().on('https://git.example.org/api/v1/repos/acme/infra/pulls/4', {
      number: 4, html_url: 'https://git.example.org/acme/infra/pulls/4', state: 'open', title: 'WIP: thing',
    })
    const provider = new GiteaVcsProvider('gitea', host.env())
    expect((await provider.fetchPullRequest(gitea, 'https://git.example.org/acme/infra/pulls/4', signal))?.pr.state).toBe('draft')
    expect(await provider.fetchPullRequest(gitea, 'https://codeberg.org/acme/infra/pulls/4', signal)).toBeNull()
  })
})
