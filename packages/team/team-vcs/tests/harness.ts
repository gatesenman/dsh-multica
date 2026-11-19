/** Fakes of board/workspaces/access/credentials plus a scriptable provider over a real storage-domain. */
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import type {
  ActivityEntry, Issue, IssueId, IssueStatus, Principal, PullRequest, UserId, VcsConnection, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import TeamVcsService from '../src/index.ts'
import type { ParsedPullRequest, TeamVcsProviderExtension, VcsHeaders } from '../src/index.ts'

export const WS = 'ws1' as WorkspaceId
export const ADMIN = 'u-admin' as UserId
export const MEMBER = 'u-member' as UserId
export const OUTSIDER = 'u-out' as UserId
export const user = (userId: UserId): Principal => ({ kind: 'user', userId })

export function issue(number: number, status: IssueStatus = 'in_progress'): Issue {
  return {
    id: `issue-${String(number)}` as IssueId, workspaceId: WS, number, title: `Issue ${String(number)}`, description: '',
    status, priority: 'none', assignee: null, projectId: null, parentId: null, labelIds: [], properties: {}, dueDate: null,
    createdBy: { kind: 'system', source: 'test' }, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', position: 'a0',
  }
}

/** A provider whose webhook answer is the JSON body itself (`{ pr, body }`), signed by header `x-test-secret`. */
export class ScriptedProvider implements TeamVcsProviderExtension {
  verifyError: Error | null = null
  refreshResult: Pick<PullRequest, 'state' | 'ci' | 'mergeable' | 'additions' | 'deletions'> | null = null
  refreshCalls = 0
  fetchable = new Map<string, ParsedPullRequest>()

  constructor(readonly kind: VcsConnection['provider'], private readonly secrets: Map<string, string>) {}

  async verifyConnection(connection: VcsConnection): Promise<void> {
    if (this.verifyError !== null) throw this.verifyError
    if (this.secrets.get(connection.tokenRef) === undefined) throw new Error('token not stored before verify')
  }

  async parseWebhook(connection: VcsConnection, headers: VcsHeaders, rawBody: Uint8Array): Promise<ParsedPullRequest | null> {
    if (headers['x-test-secret'] !== this.secrets.get(connection.webhookSecretRef)) throw new TeamError('unauthenticated', 'bad secret')
    let value: unknown
    try {
      value = JSON.parse(new TextDecoder().decode(rawBody))
    } catch {
      throw new TeamError('invalid', 'bad json')
    }
    return (value as { ignore?: boolean }).ignore === true ? null : value as ParsedPullRequest
  }

  async refresh(_c: VcsConnection, pr: PullRequest) {
    this.refreshCalls++
    return this.refreshResult ?? { state: pr.state, ci: pr.ci, mergeable: pr.mergeable, additions: pr.additions, deletions: pr.deletions }
  }

  async fetchPullRequest(_c: VcsConnection, url: string): Promise<ParsedPullRequest | null> {
    return this.fetchable.get(url) ?? null
  }
}

export class Fakes {
  roles = new Map<UserId, string>([[ADMIN, 'admin'], [MEMBER, 'member']])
  issues = new Map<IssueId, Issue>([1, 2, 3, 4].map(n => [`issue-${String(n)}` as IssueId, issue(n)]))
  activity: Omit<ActivityEntry, 'id' | 'at'>[] = []
  updates: { principal: Principal; issueId: IssueId; patch: Partial<Issue> }[] = []
  secrets = new Map<string, string>()

  install(ctx: Context, options: { webServer?: boolean } = {}): void {
    ctx.provide('teamWorkspaces', {
      get: (id: WorkspaceId) => id === WS ? { id: WS, issuePrefix: 'DSH' } : undefined,
      roleOf: (_ws: WorkspaceId, userId: UserId) => this.roles.get(userId),
    } as never)
    ctx.provide('teamAccess', {
      canManageWorkspace: (p: Principal) => p.kind === 'user' && this.roles.get(p.userId) === 'admin',
    } as never)
    ctx.provide('teamBoard', {
      getIssue: (id: IssueId) => this.issues.get(id),
      getIssueByKey: (_ws: WorkspaceId, key: string) => [...this.issues.values()].find(i => `DSH-${String(i.number)}` === key),
      updateIssue: async (principal: Principal, issueId: IssueId, patch: Partial<Issue>) => {
        this.updates.push({ principal, issueId, patch })
        const next = { ...this.issues.get(issueId)!, ...patch }
        this.issues.set(issueId, next)
        return next
      },
      recordActivity: async (entry: Omit<ActivityEntry, 'id' | 'at'>) => {
        this.activity.push(entry)
        return { ...entry, id: String(this.activity.length), at: '' }
      },
    } as never)
    ctx.provide('credentials', {
      resolve: async (ref: string) => this.secrets.has(ref) ? { value: this.secrets.get(ref)!, source: 'memory' } : undefined,
      set: async (ref: string, value: string) => { this.secrets.set(ref, value) },
      unset: async (ref: string) => { this.secrets.delete(ref) },
    } as never)
    if (options.webServer !== false) {
      ctx.provide('webServer', { register: () => () => {}, protocol: 'http:', host: '127.0.0.1', port: 3080 } as never)
    }
  }
}

export async function boot(pool = new MemoryMediaPool(), config: { publicBaseUrl?: string } = {}) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const fakes = new Fakes()
  fakes.install(ctx)
  const fiber = await ctx.plugin(TeamVcsService, config)
  await fiber.await()
  const service = ctx.get('teamVcs') as unknown as TeamVcsService
  const github = new ScriptedProvider('github', fakes.secrets)
  const unregisterGithub = service.registerProvider(github)
  return { ctx, service, fakes, github, pool, unregisterGithub }
}

/** A webhook body for the scripted provider. */
export function prBody(patch: Partial<ParsedPullRequest['pr']> = {}, body = ''): Uint8Array {
  const pr: ParsedPullRequest['pr'] = {
    provider: 'github', repo: 'acme/widgets', number: 42, url: 'https://github.com/acme/widgets/pull/42', title: 'Refactor',
    author: 'dev', branch: 'feature/x', state: 'open', additions: 1, deletions: 1, ci: 'unknown', mergeable: 'unknown', ...patch,
  }
  return new TextEncoder().encode(JSON.stringify({ pr, body }))
}
