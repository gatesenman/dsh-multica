/** GitLab (gitlab.com and self-managed) provider: personal/project access token + project webhook. */
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import type { CiState, PullRequest, VcsConnection } from '@deepseek-ai/dsh-team-contracts'
import {
  bool, constantTimeEqual, getJson, headerValue, isRecord, joinUrl, num, obj, parseJsonObject, requireCredential, str,
} from '@deepseek-ai/dsh-team-vcs'
import type { ParsedPullRequest, ProviderEnv, TeamVcsProviderExtension, VcsHeaders } from '@deepseek-ai/dsh-team-vcs'

type Snapshot = Pick<PullRequest, 'state' | 'ci' | 'mergeable' | 'additions' | 'deletions'>

/** REST base: `<instance>/api/v4` (an instance URL or an explicit API URL are both accepted). */
export function gitlabApiBase(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith('/api/v4') ? trimmed : `${trimmed}/api/v4`
}

/** Map `detailed_merge_status` (or legacy `merge_status`) onto the contract's mergeability. */
export function gitlabMergeable(detailed: string | undefined, legacy: string | undefined): PullRequest['mergeable'] {
  const status = detailed ?? legacy
  switch (status) {
    case 'mergeable':
    case 'can_be_merged':
      return 'clean'
    case 'conflict':
    case 'broken_status':
    case 'cannot_be_merged':
      return 'conflicting'
    case undefined:
    case 'unchecked':
    case 'checking':
    case 'preparing':
    case 'cannot_be_merged_recheck':
      return 'unknown'
    default:
      // not_approved, blocked_status, ci_must_pass, ci_still_running, discussions_not_resolved, draft_status, need_rebase, …
      return 'blocked'
  }
}

/** Map a pipeline status onto CI state. */
export function gitlabPipelineCi(status: string | undefined): CiState {
  switch (status) {
    case 'success': return 'success'
    case 'failed': return 'failure'
    case 'canceled':
    case 'skipped': return 'neutral'
    case 'created':
    case 'waiting_for_resource':
    case 'preparing':
    case 'pending':
    case 'running':
    case 'scheduled':
    case 'manual': return 'pending'
    default: return 'unknown'
  }
}

function mrState(state: string | undefined, draft: boolean): PullRequest['state'] {
  if (state === 'merged') return 'merged'
  if (state === 'closed' || state === 'locked') return 'closed'
  return draft ? 'draft' : 'open'
}

/** Normalize a merge request from the REST API. */
export function mapGitLabMergeRequest(mr: Record<string, unknown>, projectPath: string): ParsedPullRequest {
  const iid = num(mr, 'iid')
  const url = str(mr, 'web_url')
  if (iid === undefined || url === undefined) throw new TeamError('invalid', 'merge request lacks iid or web_url')
  return {
    pr: {
      provider: 'gitlab',
      repo: projectPath,
      number: iid,
      url,
      title: str(mr, 'title') ?? '',
      author: str(obj(mr, 'author'), 'username') ?? '',
      branch: str(mr, 'source_branch') ?? '',
      state: mrState(str(mr, 'state'), bool(mr, 'draft') === true || bool(mr, 'work_in_progress') === true),
      additions: null,
      deletions: null,
      ci: gitlabPipelineCi(str(obj(mr, 'head_pipeline'), 'status')),
      mergeable: gitlabMergeable(str(mr, 'detailed_merge_status'), str(mr, 'merge_status')),
    },
    body: str(mr, 'description') ?? '',
  }
}

export class GitLabVcsProvider implements TeamVcsProviderExtension {
  readonly kind = 'gitlab' as const

  constructor(private readonly env: ProviderEnv) {}

  private async headers(connection: VcsConnection): Promise<Record<string, string>> {
    return { 'private-token': await requireCredential(this.env, connection.tokenRef) }
  }

  async verifyConnection(connection: VcsConnection, signal: AbortSignal): Promise<void> {
    const user = await getJson(this.env, joinUrl(gitlabApiBase(connection.baseUrl), 'user'), await this.headers(connection), signal)
    if (str(user, 'username') === undefined) throw new TeamError('invalid', 'GitLab did not identify the token owner')
  }

  /** GitLab sends the configured secret verbatim in `X-Gitlab-Token` (no HMAC). */
  async parseWebhook(connection: VcsConnection, headers: VcsHeaders, rawBody: Uint8Array): Promise<ParsedPullRequest | null> {
    const secret = await requireCredential(this.env, connection.webhookSecretRef)
    const token = headerValue(headers, 'x-gitlab-token')
    if (token === undefined || !constantTimeEqual(token, secret)) throw new TeamError('unauthenticated', 'invalid X-Gitlab-Token')
    const payload = parseJsonObject(rawBody)
    if (headerValue(headers, 'x-gitlab-event') !== 'Merge Request Hook' && str(payload, 'object_kind') !== 'merge_request') return null
    const attributes = obj(payload, 'object_attributes')
    const project = str(obj(payload, 'project'), 'path_with_namespace')
    if (attributes === undefined || project === undefined) throw new TeamError('invalid', 'merge request payload lacks object_attributes or project')
    const iid = num(attributes, 'iid')
    const url = str(attributes, 'url')
    if (iid === undefined || url === undefined) throw new TeamError('invalid', 'merge request payload lacks iid or url')
    return {
      pr: {
        provider: 'gitlab',
        repo: project,
        number: iid,
        url,
        title: str(attributes, 'title') ?? '',
        author: str(obj(payload, 'user'), 'username') ?? '',
        branch: str(attributes, 'source_branch') ?? '',
        state: mrState(str(attributes, 'state'), bool(attributes, 'draft') === true || bool(attributes, 'work_in_progress') === true),
        additions: null,
        deletions: null,
        ci: gitlabPipelineCi(str(obj(attributes, 'head_pipeline'), 'status')),
        mergeable: gitlabMergeable(str(attributes, 'detailed_merge_status'), str(attributes, 'merge_status')),
      },
      body: str(attributes, 'description') ?? '',
    }
  }

  async refresh(connection: VcsConnection, pr: PullRequest, signal: AbortSignal): Promise<Snapshot> {
    const mr = await getJson(this.env,
      joinUrl(gitlabApiBase(connection.baseUrl), `projects/${encodeURIComponent(pr.repo)}/merge_requests/${String(pr.number)}`),
      await this.headers(connection), signal)
    if (!isRecord(mr)) throw new TeamError('unavailable', 'GitLab returned no merge request')
    const mapped = mapGitLabMergeRequest(mr, pr.repo).pr
    return { state: mapped.state, ci: mapped.ci, mergeable: mapped.mergeable, additions: null, deletions: null }
  }

  async fetchPullRequest(connection: VcsConnection, url: string, signal: AbortSignal): Promise<ParsedPullRequest | null> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return null
    }
    const match = /^\/(.+?)\/-\/merge_requests\/(\d+)\/?$/.exec(parsed.pathname)
    if (match === null || parsed.host.toLowerCase() !== new URL(connection.baseUrl).host.toLowerCase()) return null
    const [, path = '', iid = ''] = match
    const project = decodeURIComponent(path)
    const mr = await getJson(this.env,
      joinUrl(gitlabApiBase(connection.baseUrl), `projects/${encodeURIComponent(project)}/merge_requests/${iid}`),
      await this.headers(connection), signal)
    return isRecord(mr) ? mapGitLabMergeRequest(mr, project) : null
  }
}
