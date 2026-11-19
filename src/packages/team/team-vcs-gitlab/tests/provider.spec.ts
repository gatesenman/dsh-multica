import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { FakeHost, connection, fixture } from '../../team-vcs/tests/provider-fixtures.ts'
import { GitLabVcsProvider, gitlabApiBase, gitlabMergeable, gitlabPipelineCi } from '../src/provider.ts'

const dir = join(import.meta.dirname, 'fixtures')
const conn = connection('gitlab', 'https://gitlab.example.com')
const signal = new AbortController().signal

describe('GitLab X-Gitlab-Token verification (recorded fixtures)', () => {
  it('accepts the recorded Merge Request Hook and normalizes it', async () => {
    const { body, headers } = fixture(dir, 'merge_request.open')
    expect(await new GitLabVcsProvider(new FakeHost().env()).parseWebhook(conn, headers, body)).toEqual({
      pr: {
        provider: 'gitlab', repo: 'acme/backend/api', number: 5,
        url: 'https://gitlab.example.com/acme/backend/api/-/merge_requests/5', title: 'Draft: rework sessions',
        author: 'lab-dev', branch: 'feature/sessions', state: 'draft', additions: null, deletions: null,
        ci: 'pending', mergeable: 'blocked',
      },
      body: 'Fixes DSH-21 and mentions DSH-22.',
    })
  })

  it('maps a merge action to state merged with pipeline success', async () => {
    const { body, headers } = fixture(dir, 'merge_request.merge')
    expect((await new GitLabVcsProvider(new FakeHost().env()).parseWebhook(conn, headers, body))?.pr)
      .toMatchObject({ state: 'merged', ci: 'success' })
  })

  it('rejects a wrong or missing token', async () => {
    const { body, headers } = fixture(dir, 'merge_request.open')
    const provider = new GitLabVcsProvider(new FakeHost().env())
    await expect(provider.parseWebhook(conn, { ...headers, 'x-gitlab-token': 'guess' }, body)).rejects.toMatchObject({ code: 'unauthenticated' })
    const { 'x-gitlab-token': _t, ...missing } = headers
    await expect(provider.parseWebhook(conn, missing, body)).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('verifies but ignores other hooks (push)', async () => {
    const { body, headers } = fixture(dir, 'push')
    expect(await new GitLabVcsProvider(new FakeHost().env()).parseWebhook(conn, headers, body)).toBeNull()
  })
})

describe('GitLab REST (fake host, no network)', () => {
  it('verifies with PRIVATE-TOKEN on /api/v4/user', async () => {
    const host = new FakeHost().on('https://gitlab.example.com/api/v4/user', { username: 'lab-dev' })
    await new GitLabVcsProvider(host.env()).verifyConnection(conn, signal)
    expect(host.requests[0]?.headers['private-token']).toBe('tok-123')
    expect(gitlabApiBase('https://gitlab.example.com/api/v4/')).toBe('https://gitlab.example.com/api/v4')
  })

  it('refreshes a merge request through the URL-encoded project path', async () => {
    const host = new FakeHost().on('https://gitlab.example.com/api/v4/projects/acme%2Fbackend%2Fapi/merge_requests/5', {
      iid: 5, web_url: 'https://gitlab.example.com/acme/backend/api/-/merge_requests/5', state: 'opened',
      detailed_merge_status: 'mergeable', head_pipeline: { status: 'failed' },
    })
    expect(await new GitLabVcsProvider(host.env()).refresh(conn, { repo: 'acme/backend/api', number: 5 } as never, signal))
      .toEqual({ state: 'open', ci: 'failure', mergeable: 'clean', additions: null, deletions: null })
  })

  it('fetches by web URL (nested groups) and refuses foreign hosts', async () => {
    const host = new FakeHost().on('https://gitlab.example.com/api/v4/projects/acme%2Fbackend%2Fapi/merge_requests/9', {
      iid: 9, web_url: 'https://gitlab.example.com/acme/backend/api/-/merge_requests/9', state: 'merged', title: 'x',
    })
    const provider = new GitLabVcsProvider(host.env())
    expect((await provider.fetchPullRequest(conn, 'https://gitlab.example.com/acme/backend/api/-/merge_requests/9', signal))?.pr)
      .toMatchObject({ repo: 'acme/backend/api', number: 9, state: 'merged' })
    expect(await provider.fetchPullRequest(conn, 'https://gitlab.com/acme/backend/api/-/merge_requests/9', signal)).toBeNull()
  })

  it('maps merge and pipeline statuses', () => {
    expect(gitlabMergeable('conflict', undefined)).toBe('conflicting')
    expect(gitlabMergeable(undefined, 'can_be_merged')).toBe('clean')
    expect(gitlabMergeable('ci_must_pass', undefined)).toBe('blocked')
    expect(gitlabMergeable('checking', undefined)).toBe('unknown')
    expect(['success', 'failed', 'canceled', 'running', undefined].map(gitlabPipelineCi)).toEqual(['success', 'failure', 'neutral', 'pending', 'unknown'])
  })
})
