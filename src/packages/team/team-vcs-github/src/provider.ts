/** GitHub (github.com and GitHub Enterprise Server) provider: PAT + repository webhook. */
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import type { CiState, PullRequest, VcsConnection } from '@deepseek-ai/dsh-team-contracts'
import {
  bool, combineCi, constantTimeEqual, count, getJson, headerValue, hmacSha256Hex, isRecord, joinUrl, num, obj,
  parseJsonObject, requireCredential, str,
} from '@deepseek-ai/dsh-team-vcs'
import type { ParsedPullRequest, ProviderEnv, TeamVcsProviderExtension, VcsHeaders } from '@deepseek-ai/dsh-team-vcs'

type Snapshot = Pick<PullRequest, 'state' | 'ci' | 'mergeable' | 'additions' | 'deletions'>

/** Map GitHub's `mergeable_state` onto the contract's mergeability. */
export function githubMergeable(state: string | undefined): PullRequest['mergeable'] {
  switch (state) {
    case 'clean':
    case 'unstable':
    case 'has_hooks':
      return 'clean'
    case 'dirty':
      return 'conflicting'
    case 'blocked':
    case 'behind':
    case 'draft':
      return 'blocked'
    default:
      return 'unknown'
  }
}

/** Normalize one GitHub pull request object (REST or webhook shape). */
export function mapGitHubPull(pull: Record<string, unknown>, repoFullName: string): ParsedPullRequest {
  const merged = bool(pull, 'merged') === true || typeof pull['merged_at'] === 'string'
  const state: PullRequest['state'] = merged ? 'merged'
    : str(pull, 'state') === 'closed' ? 'closed'
      : bool(pull, 'draft') === true ? 'draft' : 'open'
  const number = num(pull, 'number')
  const url = str(pull, 'html_url')
  if (number === undefined || url === undefined) throw new TeamError('invalid', 'pull_request payload lacks number or html_url')
  return {
    pr: {
      provider: 'github',
      repo: repoFullName,
      number,
      url,
      title: str(pull, 'title') ?? '',
      author: str(obj(pull, 'user'), 'login') ?? '',
      branch: str(obj(pull, 'head'), 'ref') ?? '',
      state,
      additions: count(pull, 'additions'),
      deletions: count(pull, 'deletions'),
      ci: 'unknown',
      mergeable: githubMergeable(str(pull, 'mergeable_state')),
    },
    body: str(pull, 'body') ?? '',
  }
}

/** CI from check runs (`/commits/{sha}/check-runs`). */
export function githubCheckRunsCi(document: unknown): CiState {
  const runs = isRecord(document) && Array.isArray(document['check_runs']) ? document['check_runs'] : []
  return combineCi(runs.map((run): CiState => {
    if (str(run, 'status') !== 'completed') return 'pending'
    switch (str(run, 'conclusion')) {
      case 'success': return 'success'
      case 'neutral':
      case 'skipped': return 'neutral'
      case 'failure':
      case 'timed_out':
      case 'cancelled':
      case 'action_required':
      case 'startup_failure': return 'failure'
      default: return 'unknown'
    }
  }))
}

/** CI from the combined commit status (`/commits/{sha}/status`). */
export function githubStatusCi(document: unknown): CiState {
  const statuses = isRecord(document) && Array.isArray(document['statuses']) ? document['statuses'] : []
  if (statuses.length === 0) return 'unknown'
  switch (str(document, 'state')) {
    case 'success': return 'success'
    case 'failure':
    case 'error': return 'failure'
    case 'pending': return 'pending'
    default: return 'unknown'
  }
}

/** Web host of a GitHub API base: api.github.com → github.com; GHES `https://h/api/v3` → h. */
export function githubWebHost(baseUrl: string): string {
  const url = new URL(baseUrl)
  return url.host === 'api.github.com' ? 'github.com' : url.host
}

export class GitHubVcsProvider implements TeamVcsProviderExtension {
  readonly kind = 'github' as const

  constructor(private readonly env: ProviderEnv) {}

  private async headers(connection: VcsConnection): Promise<Record<string, string>> {
    const token = await requireCredential(this.env, connection.tokenRef)
    return { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }
  }

  async verifyConnection(connection: VcsConnection, signal: AbortSignal): Promise<void> {
    const user = await getJson(this.env, joinUrl(connection.baseUrl, 'user'), await this.headers(connection), signal)
    if (str(user, 'login') === undefined) throw new TeamError('invalid', 'GitHub did not identify the token owner')
  }

  async parseWebhook(connection: VcsConnection, headers: VcsHeaders, rawBody: Uint8Array): Promise<ParsedPullRequest | null> {
    const secret = await requireCredential(this.env, connection.webhookSecretRef)
    const signature = headerValue(headers, 'x-hub-signature-256')
    if (signature === undefined || !constantTimeEqual(signature.toLowerCase(), `sha256=${hmacSha256Hex(secret, rawBody)}`)) {
      throw new TeamError('unauthenticated', 'invalid X-Hub-Signature-256')
    }
    if (headerValue(headers, 'x-github-event') !== 'pull_request') return null
    const payload = parseJsonObject(rawBody)
    const pull = obj(payload, 'pull_request')
    const repo = str(obj(payload, 'repository'), 'full_name')
    if (pull === undefined || repo === undefined) throw new TeamError('invalid', 'pull_request payload lacks pull_request or repository')
    return mapGitHubPull(pull, repo)
  }

  async refresh(connection: VcsConnection, pr: PullRequest, signal: AbortSignal): Promise<Snapshot> {
    const headers = await this.headers(connection)
    const repoPath = pr.repo.split('/').map(encodeURIComponent).join('/')
    const pull = await getJson(this.env, joinUrl(connection.baseUrl, `repos/${repoPath}/pulls/${String(pr.number)}`), headers, signal)
    if (!isRecord(pull)) throw new TeamError('unavailable', 'GitHub returned no pull request')
    const mapped = mapGitHubPull(pull, pr.repo).pr
    const sha = str(obj(pull, 'head'), 'sha')
    let ci: CiState = 'unknown'
    if (sha !== undefined) {
      const [checks, status] = await Promise.all([
        getJson(this.env, joinUrl(connection.baseUrl, `repos/${repoPath}/commits/${sha}/check-runs?per_page=100`), headers, signal),
        getJson(this.env, joinUrl(connection.baseUrl, `repos/${repoPath}/commits/${sha}/status`), headers, signal),
      ])
      ci = combineCi([githubCheckRunsCi(checks), githubStatusCi(status)])
    }
    return { state: mapped.state, ci, mergeable: mapped.mergeable, additions: mapped.additions, deletions: mapped.deletions }
  }

  async fetchPullRequest(connection: VcsConnection, url: string, signal: AbortSignal): Promise<ParsedPullRequest | null> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return null
    }
    const match = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(parsed.pathname)
    if (match === null || parsed.host.toLowerCase() !== githubWebHost(connection.baseUrl).toLowerCase()) return null
    const [, owner = '', name = '', number = ''] = match
    const repo = `${owner}/${name}`
    const pull = await getJson(this.env, joinUrl(connection.baseUrl, `repos/${repo}/pulls/${number}`), await this.headers(connection), signal)
    if (!isRecord(pull)) return null
    return mapGitHubPull(pull, repo)
  }
}
