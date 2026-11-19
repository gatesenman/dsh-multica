/**
 * In-memory fakes of the team-plane services team-channels consumes
 * (ctx.teamChat, ctx.teamBoard, ctx.teamWorkspaces, ctx.credentials), a
 * capturing fake provider, and a harness that boots the real service over a
 * real storage-domain facility on the memory backend. Shared by the provider
 * packages' tests through a relative import.
 */
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type {
  AgentId, ChannelInboundMessage, ChannelInstallation, ChannelProviderKind, ChatMessage, ChatSession, ChatSessionId, Issue,
  IssueId, Principal, Run, RunId, TeamChannelProvider, UserId, WorkspaceId, WorkspaceRole,
} from '@deepseek-ai/dsh-team-contracts'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import TeamChannelsService, { type Config } from '../src/index.ts'

export const WS = 'ws_1' as WorkspaceId
export const AGENT = 'agent_1' as AgentId
export const OWNER = 'user_owner' as UserId
export const MEMBER = 'user_member' as UserId
export const OUTSIDER = 'user_outsider' as UserId
export const owner: Principal = { kind: 'user', userId: OWNER }
export const member: Principal = { kind: 'user', userId: MEMBER }

export class FakeCredentials {
  readonly values = new Map<string, string>()
  async resolve(ref: string) {
    const value = this.values.get(ref)
    return value === undefined ? undefined : { value, source: 'memory' }
  }
  async describe(ref: string) { return { configured: this.values.has(ref), writable: true } }
  async set(ref: string, value: string) { this.values.set(ref, value) }
  async unset(ref: string) { this.values.delete(ref) }
}

export class FakeWorkspaces {
  readonly roles = new Map<string, WorkspaceRole>([[OWNER, 'owner'], [MEMBER, 'member']])
  roleOf(workspaceId: WorkspaceId, userId: UserId): WorkspaceRole | undefined {
    return workspaceId === WS ? this.roles.get(userId) : undefined
  }
  get(workspaceId: WorkspaceId) {
    return workspaceId === WS ? { id: WS, slug: 'demo', name: 'Demo', issuePrefix: 'DEMO' } : undefined
  }
}

export class FakeBoard {
  readonly issues: Issue[] = []
  async createIssue(principal: Principal, workspaceId: WorkspaceId, input: { title: string; description?: string; assignee?: Issue['assignee'] }) {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'nope')
    const now = new Date().toISOString()
    const issue = {
      id: `issue_${this.issues.length + 1}` as IssueId, workspaceId, number: this.issues.length + 1, title: input.title,
      description: input.description ?? '', status: 'todo', priority: 'none', assignee: input.assignee ?? null, projectId: null,
      parentId: null, labelIds: [], properties: {}, dueDate: null, createdBy: { kind: 'member', userId: principal.userId },
      createdAt: now, updatedAt: now, position: 'a0',
    } as Issue
    this.issues.push(issue)
    return issue
  }
}

/** Fake chat service. `respond` (when set) plays the agent: it produces the reply text for each user message. */
export class FakeChat {
  readonly chats = new Map<string, ChatSession>()
  readonly log = new Map<string, ChatMessage[]>()
  readonly sends: { principal: Principal; chatSessionId: ChatSessionId; text: string }[] = []
  readonly cleared: ChatSessionId[] = []
  respond: ((text: string, chat: ChatSession) => string | null) | null = null
  failWith: TeamError | null = null
  private runs = 0
  constructor(private readonly ctx: Context) {}

  async create(principal: Principal, workspaceId: WorkspaceId, agentId: AgentId, options?: { title?: string }) {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'nope')
    const chat: ChatSession = {
      id: `chat_${this.chats.size + 1}` as ChatSessionId, workspaceId, agentId, ownerId: principal.userId, title: options?.title ?? '',
      projectId: null, pinned: false, archived: false, contextStartIndex: 0, channelBinding: null, createdAt: new Date().toISOString(),
    }
    this.chats.set(chat.id, chat)
    this.log.set(chat.id, [])
    return chat
  }
  get(id: ChatSessionId) { return this.chats.get(id) }
  list() { return [...this.chats.values()] }
  messages(id: ChatSessionId) { return this.log.get(id) ?? [] }
  async update(principal: Principal, id: ChatSessionId, patch: Partial<ChatSession>) {
    const chat = this.owned(principal, id)
    const next = { ...chat, ...patch }
    this.chats.set(id, next)
    return next
  }
  async clearContext(principal: Principal, id: ChatSessionId) {
    const chat = this.owned(principal, id)
    this.chats.set(id, { ...chat, contextStartIndex: this.messages(id).length })
    this.cleared.push(id)
  }
  async send(principal: Principal, id: ChatSessionId, text: string) {
    if (this.failWith !== null) throw this.failWith
    const chat = this.owned(principal, id)
    this.sends.push({ principal, chatSessionId: id, text })
    const message = this.push(id, { kind: 'member', userId: (principal as { userId: UserId }).userId }, text, null)
    const run = {
      id: `run_${++this.runs}` as RunId, workspaceId: chat.workspaceId, agentId: chat.agentId,
      trigger: { kind: 'chat', chatSessionId: id, messageId: message.id }, status: 'queued', runtimeId: null, attempt: 1, maxAttempts: 2,
      failureReason: null, failureMessage: null, backendSessionRef: null, workdir: null, notBefore: null, createdAt: message.at,
      claimedAt: null, startedAt: null, finishedAt: null, usage: null, resultSummary: null,
    } as Run
    this.ctx.emit('team/chat-message', message)
    this.ctx.emit('team/run-changed', run, undefined)
    const reply = this.respond?.(text, chat) ?? null
    if (reply !== null) {
      // Simulate the run completing asynchronously and dispatch writing the answer back.
      setTimeout(() => {
        const done = { ...run, status: 'completed', resultSummary: reply } as Run
        this.ctx.emit('team/run-changed', done, run)
        this.ctx.emit('team/chat-message', this.push(id, { kind: 'agent', agentId: chat.agentId, runId: run.id }, reply, run.id))
      }, 5)
    }
    return { message, run }
  }
  private push(id: ChatSessionId, author: ChatMessage['author'], text: string, runId: string | null): ChatMessage {
    const log = this.log.get(id)!
    const message: ChatMessage = { id: `${id}_m${log.length}`, chatSessionId: id, index: log.length, author, text, attachmentIds: [], runId, at: new Date().toISOString() }
    log.push(message)
    return message
  }
  private owned(principal: Principal, id: ChatSessionId): ChatSession {
    const chat = this.chats.get(id)
    if (chat === undefined) throw new TeamError('not_found', 'chat')
    if (principal.kind !== 'user' || principal.userId !== chat.ownerId) throw new TeamError('forbidden', 'not your chat')
    return chat
  }
}

/** Provider double: exposes each started installation's onMessage and records every send. */
export class FakeProvider implements TeamChannelProvider {
  readonly started = new Map<string, { onMessage: (message: ChannelInboundMessage) => Promise<void>; signal: AbortSignal }>()
  readonly sent: { installationId: string; conversationKey: string; text: string }[] = []
  private waiters: (() => void)[] = []
  constructor(readonly kind: ChannelProviderKind = 'telegram') {}
  async start(installation: ChannelInstallation, onMessage: (message: ChannelInboundMessage) => Promise<void>, signal: AbortSignal) {
    this.started.set(installation.id, { onMessage, signal })
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => { resolve() }, { once: true })
    })
  }
  async send(installation: ChannelInstallation, conversationKey: string, text: string) {
    this.sent.push({ installationId: installation.id, conversationKey, text })
    for (const wake of this.waiters.splice(0)) wake()
  }
  /** Resolve once at least `count` messages were sent. */
  async waitForSends(count: number, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (this.sent.length < count) {
      if (Date.now() > deadline) throw new Error(`expected ${count} sends, got ${this.sent.length}: ${JSON.stringify(this.sent)}`)
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve)
        setTimeout(resolve, 20)
      })
    }
  }
  inbound(installationId: string, overrides: Partial<ChannelInboundMessage> & { text: string }): Promise<void> {
    const entry = this.started.get(installationId)
    if (entry === undefined) throw new Error('installation not started')
    return entry.onMessage({
      installationId: installationId as ChannelInstallation['id'], conversationKey: 'dm:1', externalMessageId: `m${Math.random()}`,
      externalUserId: 'ext_member', isDirect: true, mentionedBot: false, receivedAt: new Date().toISOString(), ...overrides,
    })
  }
}

export interface Harness {
  readonly ctx: Context
  readonly service: TeamChannelsService
  readonly chat: FakeChat
  readonly board: FakeBoard
  readonly workspaces: FakeWorkspaces
  readonly credentials: FakeCredentials
  readonly pool: MemoryMediaPool
}

/** Provide the storage stack and the fake peer services on `ctx`. */
export async function provideFakes(ctx: Context, options: { pool?: MemoryMediaPool; credentials?: FakeCredentials } = {}) {
  const pool = options.pool ?? new MemoryMediaPool()
  await ctx.plugin(Storage)
  await ctx.plugin({
    name: 'fixture-storage-domain',
    inject: ['storage'],
    apply(inner: Context) {
      inner.storage.backend.register('memory', new MemoryStorageBackend(pool))
      const facility = new DomainFacility(inner, { backend: 'memory', routes: {} })
      inner.storage.mount('domain', facility)
      inner.provide('storageDomain', facility)
    },
  })
  const credentials = options.credentials ?? new FakeCredentials()
  const workspaces = new FakeWorkspaces()
  const board = new FakeBoard()
  const chat = new FakeChat(ctx)
  ctx.provide('credentials', credentials as never)
  ctx.provide('teamWorkspaces', workspaces as never)
  ctx.provide('teamBoard', board as never)
  ctx.provide('teamChat', chat as never)
  return { pool, credentials, workspaces, board, chat }
}

/** Boot the real service over the fakes. */
export async function harness(
  options: { pool?: MemoryMediaPool; credentials?: FakeCredentials; config?: Partial<Config> } = {},
): Promise<Harness> {
  const ctx = new Context()
  const fakes = await provideFakes(ctx, options)
  await ctx.plugin(TeamChannelsService, (options.config ?? {}) as Config)
  await waitFor(() => ctx.get('teamChannels') !== undefined)
  return { ctx, service: ctx.get('teamChannels') as unknown as TeamChannelsService, ...fakes }
}

/** Poll until `predicate` holds. */
export async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/**
 * HMR-safety check for a provider plugin: loading it registers exactly one provider of `kind` on ctx.teamChannels,
 * and disposing its fiber removes that registration.
 */
export async function expectRegistrationDisposal(
  plugin: { name: string; inject: string[]; apply(ctx: Context): void }, kind: string,
): Promise<void> {
  const ctx = new Context()
  const registered: string[] = []
  let removed = 0
  const removedCount = (): number => removed
  ctx.provide('teamChannels', {
    registerProvider: (provider: TeamChannelProvider) => {
      registered.push(provider.kind)
      return () => { removed++ }
    },
  } as never)
  ctx.provide('credentials', new FakeCredentials() as never)
  const fiber = ctx.plugin(plugin as never, undefined as never)
  await fiber
  if (registered.join() !== kind) throw new Error(`expected one ${kind} registration, got ${registered.join()}`)
  if (removedCount() !== 0) throw new Error('removed before disposal')
  await fiber.dispose()
  if (removedCount() !== 1) throw new Error(`expected disposal to unregister once, got ${removed}`)
  await ctx.fiber.dispose()
}
