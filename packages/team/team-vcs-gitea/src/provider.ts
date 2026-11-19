/** Gitea and Forgejo provider (one implementation, two kinds): access token + repository webhook. */
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import type { CiState, PullRequest, VcsConnection } from '@deepseek-ai/dsh-team-contracts'
import {
  bool, constantTimeEqual, count, getJson, headerValue, hmacSha256Hex, isRecord, joinUrl, num, obj, parseJsonObject,
  requireCredential, str,
} from '@deepseek-ai/dsh-team-vcs'
import type { ParsedPullRequest, ProviderEnv, TeamVcsProviderExtension, VcsHeaders } from '@deepseek-ai/dsh-team-vcs'

type Snapshot = Pick<PullRequest, 'state' | 'ci' | 'mergeable' | 'additions' | 'deletions'>
export type GiteaKind = 'gitea' | 'forgejo'

/** REST base: `<instance>/api/v1`. */
export function giteaApiBase(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith('/api/v1') ? trimmed : `${trimmed}/api/v1`
}

/** Pull request events: `pull_request` plus the `pull_request_sync` push-to-branch variant. */
const PULL_EVENTS = new Set(['pull_request', 'pull_request_sync'])

/** Combined commit status → CI state (Gitea/Forgejo add `warning`). */
export function giteaStatusCi(document: unknown): CiState {
  const statuses = isRecord(document) && Array.isArray(document['statuses']) ? document['statuses'] : []
  if (statuses.length === 0) return 'unknown'
  switch (str(document, 'state')) {
    case 'success': return 'success'
    case 'failure':
    case 'error': return 'failure'
    case 'pending': return 'pending'
    case 'warning': return 'neutral'
    default: return 'unknown'
  }
}

/** Normalize one Gitea/Forgejo pull request object (REST or webhook shape). */
export function mapGiteaPull(kind: GiteaKind, pull: Record<string, unknown>, repoFullName: string): ParsedPullRequest {
  const number = num(pull, 'number')
  const url = str(pull, 'html_url')
  if (number === undefined || url === undefined) throw new TeamError('invalid', 'pull_request payload lacks number or html_url')
  const title = str(pull, 'title') ?? ''
  const draft = bool(pull, 'draft') === true || /^\s*(?:wip:|\[wip\])/i.test(title)
  const state: PullRequest['state'] = bool(pull, 'merged') === true ? 'merged'
    : str(pull, 'state') === 'closed' ? 'closed'
      : draft ? 'draft' : 'open'
  const mergeable = bool(pull, 'mergeable')
  return {
    pr: {
      provider: kind,
      repo: repoFullName,
      number,
      url,
      title,
      author: str(obj(pull, 'user'), 'login') ?? str(obj(pull, 'user'), 'username') ?? '',
      branch: str(obj(pull, 'head'), 'ref') ?? '',
      state,
      additions: count(pull, 'additions'),
      deletions: count(pull, 'deletions'),
      ci: 'unknown',
      mergeable: state !== 'open' && state !== 'draft' ? 'unknown' : mergeable === true ? 'clean' : mergeable === false ? 'conflicting' : 'unknown',
    },
    body: str(pull, 'body') ?? '',
  }
}

export class GiteaVcsProvider implements TeamVcsProviderExtension {
  constructor(readonly kind: GiteaKind, private readonly env: ProviderEnv) {}

  private async headers(connection: VcsConnection): Promise<Record<string, string>> {
    return { authorization: `token ${await requireCredential(this.env, connection.tokenRef)}` }
  }

  async verifyConnection(connection: VcsConnection, signal: AbortSignal): Promise<void> {
    const user = await getJson(this.env, joinUrl(giteaApiBase(connection.baseUrl), 'user'), await this.headers(connection), signal)
    if (str(user, 'login') === undefined && str(user, 'username') === undefined) {
      throw new TeamError('invalid', `${this.kind} did not identify the token owner`)
    }
  }

  /**
   * Signature: hex HMAC-SHA256 of the raw body in `X-Gitea-Signature`; Forgejo
   * sends `X-Forgejo-Signature` (and the Gitea header for compatibility).
   */
  async parseWebhook(connection: VcsConnection, headers: VcsHeaders, rawBody: Uint8Array): Promise<ParsedPullRequest | null> {
    const secret = await requireCredential(this.env, connection.webhookSecretRef)
    const signature = (this.kind === 'forgejo' ? headerValue(headers, 'x-forgejo-signature') : undefined) ?? headerValue(headers, 'x-gitea-signature')
    if (signature === undefined || !constantTimeEqual(signature.toLowerCase(), hmacSha256Hex(secret, rawBody))) {
      throw new TeamError('unauthenticated', `invalid ${this.kind === 'forgejo' ? 'X-Forgejo-Signature' : 'X-Gitea-Signature'}`)
    }
    const event = (this.kind === 'forgejo' ? headerValue(headers, 'x-forgejo-event') : undefined) ?? headerValue(headers, 'x-gitea-event')
    if (event === undefined || !PULL_EVENTS.has(event)) return null
    const payload = parseJsonObject(rawBody)
    const pull = obj(payload, 'pull_request')
    const repo = str(obj(payload, 'repository'), 'full_name')
    if (pull === undefined || repo === undefined) throw new TeamError('invalid', 'pull_request payload lacks pull_request or repository')
    return mapGiteaPull(this.kind, pull, repo)
  }

  async refresh(connection: VcsConnection, pr: PullRequest, signal: AbortSignal): Promise<Snapshot> {
    const headers = await this.headers(connection)
    const api = giteaApiBase(connection.baseUrl)
    const repoPath = pr.repo.split('/').map(encodeURIComponent).join('/')
    const pull = await getJson(this.env, joinUrl(api, `repos/${repoPath}/pulls/${String(pr.number)}`), headers, signal)
    if (!isRecord(pull)) throw new TeamError('unavailable', `${this.kind} returned no pull request`)
    const mapped = mapGiteaPull(this.kind, pull, pr.repo).pr
    const sha = str(obj(pull, 'head'), 'sha')
    const ci = sha === undefined
      ? 'unknown'
      : giteaStatusCi(await getJson(this.env, joinUrl(api, `repos/${repoPath}/commits/${sha}/status`), headers, signal))
    return { state: mapped.state, ci, mergeable: mapped.mergeable, additions: mapped.additions, deletions: mapped.deletions }
  }

  async fetchPullRequest(connection: VcsConnection, url: string, signal: AbortSignal): Promise<ParsedPullRequest | null> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return null
    }
    const match = /^\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/?$/.exec(parsed.pathname)
    if (match === null || parsed.host.toLowerCase() !== new URL(connection.baseUrl).host.toLowerCase()) return null
    const [, owner = '', name = '', number = ''] = match
    const repo = `${owner}/${name}`
    const apiUrl = joinUrl(giteaApiBase(connection.baseUrl), `repos/${repo}/pulls/${number}`)
    const pull = await getJson(this.env, apiUrl, await this.headers(connection), signal)
    return isRecord(pull) ? mapGiteaPull(this.kind, pull, repo) : null
  }
}
