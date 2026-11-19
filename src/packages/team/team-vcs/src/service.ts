/**
 * TeamVcsService (ctx.teamVcs): Git host connections, the signed webhook
 * ingress, PR upsert and issue linking, CI/mergeability mirroring, and
 * all-merged → issue status automation.
 */
import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import z from '@deepseek-ai/schemastery'
import {
  ISSUE_STATUS_CATEGORY, IssueStatus, TEAM_API_ROUTES, TeamError, VcsConnection, extractLinkedIssueKeys, repositoryUrlOf,
} from '@deepseek-ai/dsh-team-contracts'
import type {
  Actor, Issue, IssueId, Principal, PullRequest, PullRequestId, TeamVcsProvider, UserId, VcsConnectionId,
  VcsProviderKind, VcsRepository, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { BodyTooLargeError, flattenHeaders, readBoundedBody, respondJson } from './http.ts'
import { normalizeWebUrl } from './provider-kit.ts'
import { vcsDomain, type VcsRepositoryRecord } from './storage.ts'
import type { ParsedPullRequest, TeamVcsService, VcsWebhookResult } from '@deepseek-ai/dsh-team-contracts'
import type { VcsHeaders } from './types.ts'

/** Webhook body ceiling. Pull-request payloads of the supported hosts stay far below it. */
export const VCS_WEBHOOK_MAX_BYTES = 2 * 1024 * 1024
/** Timeout of one host API call (verify, refresh, fetch). */
export const VCS_REQUEST_TIMEOUT_MS = 15_000

/** Activity entry kinds this service records on issues. */
export const VCS_ACTIVITY = {
  linked: 'vcs.pr_linked',
  unlinked: 'vcs.pr_unlinked',
  state: 'vcs.pr_state',
  allMerged: 'vcs.all_merged',
} as const

/** Plugin configuration. */
export interface Config {
  /** Public origin Git hosts reach (e.g. `https://team.example.com`); defaults to the listener's origin. */
  publicBaseUrl?: string
}

const SYSTEM_ACTOR: Actor = { kind: 'system', source: 'team-vcs' }

function actorOf(principal: Principal): Actor {
  if (principal.kind === 'agent-run') return { kind: 'agent', agentId: principal.agentId, runId: principal.runId }
  return { kind: 'member', userId: principal.userId }
}

/** Deterministic PR id per connection + repository + number. */
export function pullRequestId(connectionId: string, repo: string, number: number): PullRequestId {
  return `pr_${createHash('sha256').update(`${connectionId}\0${repo.toLowerCase()}\0${String(number)}`).digest('hex').slice(0, 24)}` as PullRequestId
}

/** Storage key of one repository row of a connection (repository names compare case-insensitively). */
export function repositoryKey(connectionId: string, repo: string): string {
  return createHash('sha256').update(`${connectionId}\0${repo.toLowerCase()}`).digest('hex').slice(0, 32)
}

/** Service implementation registered as `ctx.teamVcs`. */
export class TeamVcsServiceImpl extends Service implements TeamVcsService {
  static inject = ['storageDomain', 'webServer', 'credentials']

  static Config: z<Config> = z.object({
    publicBaseUrl: z.string(),
  })

  private domain!: Domain<typeof vcsDomain>
  private readonly providers = new Map<VcsProviderKind, TeamVcsProvider>()
  private chain: Promise<unknown> = Promise.resolve()
  private readonly background = new Set<Promise<unknown>>()
  private readonly abort = new AbortController()

  private readonly config: Config

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'teamVcs')
    this.config = config
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(vcsDomain)
    this.domain = domain
    this.ctx.effect(() => async () => {
      this.abort.abort()
      await Promise.allSettled([...this.background])
      await this.chain
      await domain.close()
    }, 'team-vcs: domain')
    this.ctx.effect(() => this.ctx.webServer.register({
      kind: 'prefix',
      path: TEAM_API_ROUTES.vcsWebhook,
      handler: (request, response) => this.handleHttp(request, response),
    }), `team-vcs: ${TEAM_API_ROUTES.vcsWebhook}`)
  }

  // ── providers ────────────────────────────────────────────────────────────

  registerProvider(provider: TeamVcsProvider): () => void {
    if (this.providers.has(provider.kind)) throw new Error(`team-vcs: provider "${provider.kind}" is already registered`)
    this.providers.set(provider.kind, provider)
    return () => {
      if (this.providers.get(provider.kind) === provider) this.providers.delete(provider.kind)
    }
  }

  /** Registered provider kinds (UI: which hosts can be connected). */
  providerKinds(): readonly VcsProviderKind[] {
    return [...this.providers.keys()].sort()
  }

  // ── reads ────────────────────────────────────────────────────────────────

  connections(workspaceId: WorkspaceId): readonly VcsConnection[] {
    return [...this.domain.table('connections').entries()].map(([, c]) => c)
      .filter(c => c.workspaceId === workspaceId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  pullRequests(connectionId: VcsConnectionId): readonly PullRequest[] {
    return this.allPulls().filter(pr => pr.connectionId === connectionId)
  }

  /**
   * Repositories the connection has seen, by name. Rows are recorded on every pull-request event (webhook, manual
   * link, refresh) and outlive their pull requests; repositories only known from PRs stored before the table existed
   * are backfilled from those PRs (`lastEventAt: null` until their next event).
   */
  repositories(connectionId: VcsConnectionId): readonly VcsRepository[] {
    const pulls = this.pullRequests(connectionId)
    const rows = new Map<string, VcsRepositoryRecord>()
    for (const [, row] of this.domain.table('repos').entries()) {
      if (row.connectionId === connectionId) rows.set(row.repo.toLowerCase(), row)
    }
    for (const pr of pulls) {
      const key = pr.repo.toLowerCase()
      if (rows.has(key)) continue
      rows.set(key, { connectionId, repo: pr.repo, url: repositoryUrlOf(pr.url, pr.repo), firstSeenAt: pr.updatedAt, lastEventAt: null })
    }
    return [...rows.entries()].map(([key, row]): VcsRepository => {
      const mine = pulls.filter(pr => pr.repo.toLowerCase() === key)
      return {
        ...row,
        pullRequestCount: mine.length,
        openPullRequestCount: mine.filter(pr => pr.state === 'open' || pr.state === 'draft').length,
      }
    }).sort((a, b) => a.repo.localeCompare(b.repo))
  }

  getPullRequest(prId: PullRequestId): PullRequest | undefined {
    return this.domain.table('pulls').get(prId)
  }

  linkedIssues(prId: PullRequestId): readonly IssueId[] {
    return this.getPullRequest(prId)?.linkedIssueIds ?? []
  }

  pullRequestsForIssue(issueId: IssueId): readonly PullRequest[] {
    return this.allPulls().filter(pr => pr.linkedIssueIds.includes(issueId))
  }

  // ── connections ──────────────────────────────────────────────────────────

  connect(principal: Principal, workspaceId: WorkspaceId, input: { provider: VcsProviderKind; baseUrl: string; token: string }): Promise<{
    connection: VcsConnection
    webhookUrl: string
    webhookSecret: string
  }> {
    return this.serialize(async () => {
      const userId = this.requireManager(principal, workspaceId)
      const provider = this.providers.get(input.provider)
      if (provider === undefined) throw new TeamError('invalid', `no provider for "${input.provider}" is installed`)
      if (input.token.trim() === '') throw new TeamError('invalid', 'token is required')
      const id = `vcs_${randomBytes(8).toString('hex')}` as VcsConnectionId
      const tokenRef = `TEAM_${id.toUpperCase()}_TOKEN`
      const webhookSecretRef = `TEAM_${id.toUpperCase()}_WEBHOOK_SECRET`
      const parsed = VcsConnection.safeParse({
        id, workspaceId, provider: input.provider, baseUrl: input.baseUrl.trim().replace(/\/+$/, ''), tokenRef, webhookSecretRef,
        settings: {}, createdBy: userId, createdAt: new Date().toISOString(),
      })
      if (!parsed.success || !/^https?:$/.test(new URL(parsed.data.baseUrl).protocol)) {
        throw new TeamError('invalid', 'baseUrl must be an http(s) URL')
      }
      const connection: VcsConnection = parsed.data
      const webhookSecret = randomBytes(32).toString('hex')
      await this.ctx.credentials.set(credentialRef(tokenRef), input.token.trim())
      await this.ctx.credentials.set(credentialRef(webhookSecretRef), webhookSecret)
      try {
        await provider.verifyConnection(connection, this.signal())
      } catch (error: unknown) {
        await this.ctx.credentials.unset(credentialRef(tokenRef))
        await this.ctx.credentials.unset(credentialRef(webhookSecretRef))
        const message = error instanceof Error ? error.message : String(error)
        throw new TeamError('invalid', `token verification failed: ${message}`)
      }
      await this.domain.table('connections').put(id, connection)
      return { connection, webhookUrl: this.webhookUrl(id), webhookSecret }
    })
  }

  disconnect(principal: Principal, connectionId: VcsConnectionId): Promise<void> {
    return this.serialize(async () => {
      const connection = this.requireConnection(connectionId)
      this.requireManager(principal, connection.workspaceId)
      await this.ctx.credentials.unset(credentialRef(connection.tokenRef))
      await this.ctx.credentials.unset(credentialRef(connection.webhookSecretRef))
      for (const pr of this.pullRequests(connectionId)) await this.domain.table('pulls').delete(pr.id)
      for (const [key, row] of [...this.domain.table('repos').entries()]) {
        if (row.connectionId === connectionId) await this.domain.table('repos').delete(key)
      }
      await this.domain.table('connections').delete(connectionId)
    })
  }

  updateSettings(principal: Principal, connectionId: VcsConnectionId, patch: Partial<VcsConnection['settings']>): Promise<VcsConnection> {
    return this.serialize(async () => {
      const connection = this.requireConnection(connectionId)
      this.requireManager(principal, connection.workspaceId)
      const status = patch.statusOnAllMerged
      if (status !== undefined && status !== null && !IssueStatus.safeParse(status).success) {
        throw new TeamError('invalid', `unknown issue status "${status}"`)
      }
      const next: VcsConnection = { ...connection, settings: { ...connection.settings, ...patch } }
      await this.domain.table('connections').put(connectionId, next)
      return next
    })
  }

  /**
   * Mint a new webhook secret (owner/admin). The credential is overwritten inside the write chain, so every webhook
   * verified after this resolves uses the new secret and the old one stops verifying immediately.
   */
  rotateWebhookSecret(principal: Principal, connectionId: VcsConnectionId): Promise<{ webhookSecret: string }> {
    return this.serialize(async () => {
      const connection = this.requireConnection(connectionId)
      this.requireManager(principal, connection.workspaceId)
      const webhookSecret = randomBytes(32).toString('hex')
      await this.ctx.credentials.set(credentialRef(connection.webhookSecretRef), webhookSecret)
      return { webhookSecret }
    })
  }

  /** Public URL a Git host posts webhooks to for one connection. */
  webhookUrl(connectionId: VcsConnectionId): string {
    const base = this.config.publicBaseUrl ?? `${this.ctx.webServer.protocol}//${this.ctx.webServer.host}:${String(this.ctx.webServer.port)}`
    return `${base.replace(/\/+$/, '')}${TEAM_API_ROUTES.vcsWebhook}/${connectionId}`
  }

  // ── webhook ingress ──────────────────────────────────────────────────────

  receiveWebhook(connectionId: VcsConnectionId, headers: VcsHeaders, rawBody: Uint8Array): Promise<VcsWebhookResult> {
    if (rawBody.byteLength > VCS_WEBHOOK_MAX_BYTES) return Promise.resolve(failure(413, 'too_large', 'request body is too large'))
    return this.serialize(async () => {
      const connection = this.domain.table('connections').get(connectionId)
      if (connection === undefined) return failure(404, 'not_found', 'unknown connection')
      const provider = this.providers.get(connection.provider)
      if (provider === undefined) return failure(503, 'unavailable', `provider "${connection.provider}" is not installed`)
      let parsed: ParsedPullRequest | null
      try {
        parsed = await provider.parseWebhook(connection, headers, rawBody)
      } catch (error: unknown) {
        if (error instanceof TeamError && error.code === 'unauthenticated') return failure(401, 'unauthenticated', error.message)
        if (error instanceof TeamError && error.code === 'invalid') return failure(400, 'invalid', error.message)
        if (error instanceof TeamError && error.code === 'unavailable') return failure(503, 'unavailable', error.message)
        throw error
      }
      if (parsed === null) return { httpStatus: 200, body: { status: 'ignored', pullRequestId: null } }
      const pr = await this.upsert(connection, parsed)
      if (connection.settings.mirrorCiAndMergeability) this.refreshInBackground(pr.id)
      return { httpStatus: 200, body: { status: 'accepted', pullRequestId: pr.id } }
    })
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
      const rest = pathname.slice(TEAM_API_ROUTES.vcsWebhook.length)
      const id = rest.startsWith('/') ? rest.slice(1) : ''
      if (id === '' || id.includes('/')) {
        respondJson(response, 404, { error: { code: 'not_found', message: 'unknown connection' } })
        return
      }
      if (request.method !== 'POST') {
        response.setHeader('allow', 'POST')
        respondJson(response, 405, { error: { code: 'method_not_allowed', message: 'use POST' } })
        return
      }
      let body: Uint8Array
      try {
        body = await readBoundedBody(request, VCS_WEBHOOK_MAX_BYTES)
      } catch (error: unknown) {
        if (error instanceof BodyTooLargeError) respondJson(response, 413, { error: { code: 'too_large', message: error.message } })
        else respondJson(response, 400, { error: { code: 'invalid', message: 'request body was aborted' } })
        return
      }
      const result = await this.receiveWebhook(decodeURIComponent(id) as VcsConnectionId, flattenHeaders(request), body)
      respondJson(response, result.httpStatus, result.body)
    } catch (error: unknown) {
      this.ctx.logger.warn(`team-vcs: webhook failed: ${String(error)}`)
      if (!response.headersSent) respondJson(response, 503, { error: { code: 'unavailable', message: 'webhook ingress is unavailable' } })
    }
  }

  // ── linking ──────────────────────────────────────────────────────────────

  linkManually(principal: Principal, issueId: IssueId, prUrl: string): Promise<PullRequest> {
    return this.serialize(async () => {
      const issue = this.requireIssue(issueId)
      this.requireMember(principal, issue.workspaceId)
      const url = normalizeWebUrl(prUrl)
      if (url === null) throw new TeamError('invalid', 'not a pull request URL')
      let pr = this.allPulls().find(p => normalizeWebUrl(p.url) === url
        && this.domain.table('connections').get(p.connectionId)?.workspaceId === issue.workspaceId)
      if (pr === undefined) {
        for (const connection of this.connections(issue.workspaceId)) {
          const fetched = await this.providers.get(connection.provider)?.fetchPullRequest?.(connection, prUrl, this.signal())
          if (fetched === null || fetched === undefined) continue
          pr = await this.upsert(connection, fetched)
          break
        }
      }
      if (pr === undefined) throw new TeamError('not_found', 'no connected repository serves this pull request URL')
      if (pr.linkedIssueIds.includes(issueId)) return pr
      const next: PullRequest = {
        ...pr,
        linkedIssueIds: [...pr.linkedIssueIds, issueId],
        excludedIssueIds: pr.excludedIssueIds.filter(id => id !== issueId),
        updatedAt: new Date().toISOString(),
      }
      await this.putPull(next)
      await this.activity(issueId, actorOf(principal), VCS_ACTIVITY.linked, next, { manual: true })
      if (next.state === 'merged') await this.applyAllMerged(this.requireConnection(next.connectionId), [issueId])
      return next
    })
  }

  unlink(principal: Principal, issueId: IssueId, prId: string): Promise<void> {
    return this.serialize(async () => {
      const issue = this.requireIssue(issueId)
      this.requireMember(principal, issue.workspaceId)
      const pr = this.getPullRequest(prId as PullRequestId)
      if (pr === undefined || !pr.linkedIssueIds.includes(issueId)) throw new TeamError('not_found', 'pull request is not linked to this issue')
      const next: PullRequest = {
        ...pr,
        linkedIssueIds: pr.linkedIssueIds.filter(id => id !== issueId),
        excludedIssueIds: [...new Set([...pr.excludedIssueIds, issueId])],
        updatedAt: new Date().toISOString(),
      }
      await this.putPull(next)
      await this.activity(issueId, actorOf(principal), VCS_ACTIVITY.unlinked, next, {})
    })
  }

  // ── refresh ──────────────────────────────────────────────────────────────

  refresh(prId: PullRequestId): Promise<PullRequest> {
    const pr = this.getPullRequest(prId)
    if (pr === undefined) return Promise.reject(new TeamError('not_found', 'pull request not found'))
    const connection = this.domain.table('connections').get(pr.connectionId)
    const provider = connection === undefined ? undefined : this.providers.get(connection.provider)
    if (connection === undefined || provider === undefined) return Promise.reject(new TeamError('unavailable', 'provider is not installed'))
    // The host call runs outside the write chain; only the merge back is serialized.
    return provider.refresh(connection, pr, this.signal()).then(snapshot => this.serialize(async () => {
      const current = this.getPullRequest(prId)
      if (current === undefined) throw new TeamError('not_found', 'pull request was removed')
      const next: PullRequest = { ...current, ...snapshot, updatedAt: new Date().toISOString() }
      if (JSON.stringify({ ...current, updatedAt: '' }) === JSON.stringify({ ...next, updatedAt: '' })) return current
      await this.putPull(next)
      await this.afterStateChange(connection, current, next)
      return next
    }))
  }

  /** Resolve after queued writes and background refreshes settled (tests, shutdown). */
  async whenIdle(): Promise<void> {
    while (this.background.size > 0) await Promise.allSettled([...this.background])
    await this.serialize(async () => {})
  }

  private refreshInBackground(prId: PullRequestId): void {
    const task = this.refresh(prId).catch((error: unknown) => {
      if (!this.abort.signal.aborted) this.ctx.logger.warn(`team-vcs: refreshing ${prId} failed: ${String(error)}`)
    })
    this.background.add(task)
    void task.finally(() => this.background.delete(task))
  }

  // ── upsert + automation ──────────────────────────────────────────────────

  private async upsert(connection: VcsConnection, parsed: ParsedPullRequest): Promise<PullRequest> {
    const id = pullRequestId(connection.id, parsed.pr.repo, parsed.pr.number)
    const previous = this.getPullRequest(id)
    const linked = [...(previous?.linkedIssueIds ?? [])]
    const excluded = previous?.excludedIssueIds ?? []
    const newlyLinked: IssueId[] = []
    if (connection.settings.autoLinkPrs) {
      const board = this.need('teamBoard')
      const workspace = this.need('teamWorkspaces').get(connection.workspaceId)
      const keys = workspace === undefined
        ? []
        : extractLinkedIssueKeys(workspace.issuePrefix, { branch: parsed.pr.branch, title: parsed.pr.title, body: parsed.body })
      for (const key of keys) {
        const issue = board.getIssueByKey(connection.workspaceId, key)
        if (issue === undefined || excluded.includes(issue.id) || linked.includes(issue.id)) continue
        linked.push(issue.id)
        newlyLinked.push(issue.id)
      }
    }
    const next: PullRequest = {
      ...parsed.pr,
      // Webhooks rarely carry CI; keep the last mirrored value instead of resetting it.
      ci: parsed.pr.ci === 'unknown' && previous !== undefined ? previous.ci : parsed.pr.ci,
      mergeable: parsed.pr.mergeable === 'unknown' && previous !== undefined ? previous.mergeable : parsed.pr.mergeable,
      additions: parsed.pr.additions ?? previous?.additions ?? null,
      deletions: parsed.pr.deletions ?? previous?.deletions ?? null,
      id,
      connectionId: connection.id,
      linkedIssueIds: linked,
      excludedIssueIds: excluded,
      updatedAt: new Date().toISOString(),
    }
    await this.putPull(next)
    for (const issueId of newlyLinked) await this.activity(issueId, SYSTEM_ACTOR, VCS_ACTIVITY.linked, next, { manual: false })
    await this.afterStateChange(connection, previous, next, newlyLinked)
    return next
  }

  private async afterStateChange(
    connection: VcsConnection, previous: PullRequest | undefined, next: PullRequest, newlyLinked: readonly IssueId[] = [],
  ): Promise<void> {
    if (previous !== undefined && previous.state !== next.state) {
      for (const issueId of next.linkedIssueIds) {
        await this.activity(issueId, SYSTEM_ACTOR, VCS_ACTIVITY.state, next, { from: previous.state, to: next.state })
      }
    }
    if (next.state !== 'merged') return
    const candidates = previous?.state === 'merged' ? newlyLinked : next.linkedIssueIds
    if (candidates.length > 0) await this.applyAllMerged(connection, candidates)
  }

  /** Move each issue whose linked, not-abandoned PRs are all merged to the configured status. */
  private async applyAllMerged(connection: VcsConnection, issueIds: readonly IssueId[]): Promise<void> {
    const target = connection.settings.statusOnAllMerged
    if (target === null) return
    const status = IssueStatus.safeParse(target)
    if (!status.success) return
    const board = this.need('teamBoard')
    for (const issueId of issueIds) {
      const issue = board.getIssue(issueId)
      if (issue === undefined || issue.status === status.data) continue
      const category = ISSUE_STATUS_CATEGORY[issue.status]
      if (category === 'done' || category === 'closed') continue
      const live = this.pullRequestsForIssue(issueId).filter(pr => pr.state !== 'closed')
      if (live.length === 0 || !live.every(pr => pr.state === 'merged')) continue
      await board.updateIssue({ kind: 'user', userId: connection.createdBy }, issueId, { status: status.data })
      await board.recordActivity({
        issueId, actor: SYSTEM_ACTOR, kind: VCS_ACTIVITY.allMerged,
        data: { from: issue.status, to: status.data, pullRequestIds: live.map(pr => pr.id) },
      })
    }
  }

  private async activity(issueId: IssueId, actor: Actor, kind: string, pr: PullRequest, extra: Record<string, unknown>): Promise<void> {
    await this.need('teamBoard').recordActivity({
      issueId, actor, kind,
      data: { pullRequestId: pr.id, provider: pr.provider, repo: pr.repo, number: pr.number, url: pr.url, title: pr.title, ...extra },
    })
  }

  private async putPull(pr: PullRequest): Promise<void> {
    await this.domain.table('pulls').put(pr.id, pr)
    await this.recordRepository(pr)
    this.ctx.emit('team/pull-request-changed', pr)
  }

  /** Upsert the repository row a pull-request event belongs to. */
  private async recordRepository(pr: PullRequest): Promise<void> {
    const key = repositoryKey(pr.connectionId, pr.repo)
    const previous = this.domain.table('repos').get(key)
    const row: VcsRepositoryRecord = {
      connectionId: pr.connectionId,
      repo: pr.repo,
      url: previous?.url ?? repositoryUrlOf(pr.url, pr.repo),
      firstSeenAt: previous?.firstSeenAt ?? pr.updatedAt,
      lastEventAt: pr.updatedAt,
    }
    await this.domain.table('repos').put(key, row)
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private allPulls(): PullRequest[] {
    return [...this.domain.table('pulls').entries()].map(([, pr]) => pr)
      .sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number)
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work)
    this.chain = result.catch(() => {})
    return result
  }

  private signal(): AbortSignal {
    return AbortSignal.any([this.abort.signal, AbortSignal.timeout(VCS_REQUEST_TIMEOUT_MS)])
  }

  private need<K extends 'teamBoard' | 'teamWorkspaces' | 'teamAccess'>(name: K): Context[K] {
    const service = this.ctx.get(name)
    if (service === undefined) throw new TeamError('unavailable', `${name} is not available`)
    return service
  }

  private requireConnection(connectionId: VcsConnectionId): VcsConnection {
    const connection = this.domain.table('connections').get(connectionId)
    if (connection === undefined) throw new TeamError('not_found', 'connection not found')
    return connection
  }

  private requireIssue(issueId: IssueId): Issue {
    const issue = this.need('teamBoard').getIssue(issueId)
    if (issue === undefined) throw new TeamError('not_found', 'issue not found')
    return issue
  }

  /** Connections are workspace settings: owners and admins only. */
  private requireManager(principal: Principal, workspaceId: WorkspaceId): UserId {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only workspace admins manage code integrations')
    if (!this.need('teamAccess').canManageWorkspace(principal, workspaceId)) {
      throw new TeamError('forbidden', 'only workspace admins manage code integrations')
    }
    return principal.userId
  }

  /** Linking is open to workspace members and to agent runs inside the workspace. */
  private requireMember(principal: Principal, workspaceId: WorkspaceId): void {
    if (principal.kind === 'agent-run') {
      if (principal.workspaceId === workspaceId) return
    } else if (principal.kind === 'user' && this.need('teamWorkspaces').roleOf(workspaceId, principal.userId) !== undefined) {
      return
    }
    throw new TeamError('forbidden', 'not a member of this workspace')
  }
}

function failure(httpStatus: 400 | 401 | 404 | 405 | 413 | 503, code: string, message: string): VcsWebhookResult {
  return { httpStatus, body: { error: { code, message } } }
}
