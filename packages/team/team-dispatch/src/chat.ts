/**
 * Private 1:1 agent conversations (`ctx.teamChat`). Each sent message is
 * stored, then enqueued as exactly one `chat` run. `/clear` moves the
 * agent-visible context boundary forward without deleting history.
 * @module @deepseek-ai/dsh-team-dispatch/src/chat
 */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { ChatSession, TeamError } from '@deepseek-ai/dsh-team-contracts'
import type {
  Actor, AgentId, ChatMessage, ChatSessionId, Principal, ProjectId, Run, RuntimeId, TeamChatService, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { teamChatDomain } from './spec.ts'

/** @deprecated `appendReply` / `visibleMessages` are part of `TeamChatService` (contracts v2); kept as an alias. */
export type TeamChatServiceExt = TeamChatService

const messageKey = (chatId: ChatSessionId, index: number): string => `${chatId}/${String(index).padStart(8, '0')}`

export class TeamChat extends Service implements TeamChatServiceExt {
  static inject = ['storageDomain', 'teamAgents', 'teamRuns', 'teamAccess']

  private domain?: Domain<typeof teamChatDomain>
  /** Chat id → messages in index order (rebuilt from storage on init). */
  private readonly byChat = new Map<ChatSessionId, ChatMessage[]>()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context) {
    super(ctx, 'teamChat')
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(teamChatDomain)
    this.ctx.effect(() => () => domain.close(), 'teamChat.domainClose')
    this.domain = domain
    for (const [, message] of domain.table('messages').entries()) {
      const list = this.byChat.get(message.chatSessionId) ?? []
      list.push(message)
      this.byChat.set(message.chatSessionId, list)
    }
    for (const list of this.byChat.values()) list.sort((a, b) => a.index - b.index)
  }

  async create(
    principal: Principal, workspaceId: WorkspaceId, agentId: AgentId, options: { projectId?: ProjectId | null; title?: string } = {},
  ): Promise<ChatSession> {
    const userId = requireUser(principal)
    const agent = this.ctx.teamAgents.getAgent(agentId)
    if (agent === undefined || agent.workspaceId !== workspaceId) throw new TeamError('not_found', `agent ${agentId} not found`)
    if (agent.archived) throw new TeamError('conflict', `agent ${agentId} is archived`)
    if (!this.ctx.teamAccess.canRunAgent(principal, agent)) throw new TeamError('forbidden', `not allowed to chat with agent ${agentId}`)
    const chat = ChatSession.parse({
      id: randomUUID(), workspaceId, agentId, ownerId: userId, title: options.title ?? '',
      projectId: options.projectId ?? null, createdAt: new Date().toISOString(),
    })
    await this.locked(() => this.chats().put(chat.id, chat))
    return chat
  }

  get(chatSessionId: ChatSessionId): ChatSession | undefined {
    return this.chats().get(chatSessionId)
  }

  list(principal: Principal, workspaceId: WorkspaceId): readonly ChatSession[] {
    if (principal.kind !== 'user') return []
    return [...this.chats().entries()].map(([, c]) => c)
      .filter(c => c.workspaceId === workspaceId && c.ownerId === principal.userId)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt))
  }

  async send(
    principal: Principal, chatSessionId: ChatSessionId, text: string, attachmentIds: readonly string[] = [],
  ): Promise<{ message: ChatMessage; run: Run }> {
    const chat = this.requireOwnChat(principal, chatSessionId)
    if (chat.archived) throw new TeamError('conflict', 'chat is archived')
    if (text.trim() === '' && attachmentIds.length === 0) throw new TeamError('invalid', 'message is empty')
    const agent = this.ctx.teamAgents.getAgent(chat.agentId)
    if (agent === undefined || agent.archived) throw new TeamError('conflict', `agent ${chat.agentId} is not available`)
    // Access is re-checked on every send: it may have changed since create.
    if (!this.ctx.teamAccess.canRunAgent(principal, agent)) throw new TeamError('forbidden', `not allowed to run agent ${agent.id}`)
    const author: Actor = { kind: 'member', userId: chat.ownerId }
    const stored = await this.append(chat.id, author, text, [...attachmentIds], null)
    // Session affinity: keep the conversation on the runtime that served it last, unless the agent pins one.
    const runtimeId = agent.runtimeId ?? this.lastRuntime(chat.id)
    const run = await this.ctx.teamRuns.enqueue({
      workspaceId: chat.workspaceId,
      agentId: chat.agentId,
      trigger: { kind: 'chat', chatSessionId: chat.id, messageId: stored.id },
      runtimeId,
    })
    const message = { ...stored, runId: run.id }
    await this.locked(() => this.messagesTable().put(messageKey(chat.id, message.index), message))
    this.replaceCached(message)
    this.ctx.emit('team/chat-message', message)
    return { message, run }
  }

  messages(chatSessionId: ChatSessionId): readonly ChatMessage[] {
    return this.byChat.get(chatSessionId) ?? []
  }

  visibleMessages(chatSessionId: ChatSessionId, uptoIndex?: number): readonly ChatMessage[] {
    const chat = this.get(chatSessionId)
    if (chat === undefined) return []
    return this.messages(chatSessionId).filter(m => m.index >= chat.contextStartIndex && (uptoIndex === undefined || m.index <= uptoIndex))
  }

  async clearContext(principal: Principal, chatSessionId: ChatSessionId): Promise<void> {
    this.requireOwnChat(principal, chatSessionId)
    await this.locked(async () => {
      const chat = this.requireChat(chatSessionId)
      await this.chats().put(chat.id, { ...chat, contextStartIndex: this.messages(chat.id).length })
    })
  }

  async update(
    principal: Principal, chatSessionId: ChatSessionId,
    patch: Partial<Pick<ChatSession, 'title' | 'pinned' | 'archived' | 'channelBinding' | 'projectId'>>,
  ): Promise<ChatSession> {
    this.requireOwnChat(principal, chatSessionId)
    return this.locked(async () => {
      const chat = this.requireChat(chatSessionId)
      const allowed: Partial<ChatSession> = {}
      if (patch.projectId !== undefined) {
        if (patch.projectId !== null) {
          // teamBoard is optional here (not injected): without it the id is stored as given, like `create` does.
          const board = this.ctx.get('teamBoard')
          const project = board?.getProject(patch.projectId)
          if (board !== undefined && (project === undefined || project.workspaceId !== chat.workspaceId)) {
            throw new TeamError('not_found', `project ${patch.projectId} not found`)
          }
        }
        allowed.projectId = patch.projectId
      }
      if (patch.title !== undefined) allowed.title = patch.title
      if (patch.pinned !== undefined) allowed.pinned = patch.pinned
      if (patch.archived !== undefined) allowed.archived = patch.archived
      if (patch.channelBinding !== undefined) allowed.channelBinding = patch.channelBinding
      const parsed = ChatSession.safeParse({ ...chat, ...allowed })
      if (!parsed.success) throw new TeamError('invalid', parsed.error.message)
      await this.chats().put(parsed.data.id, parsed.data)
      return parsed.data
    })
  }

  async appendReply(chatSessionId: ChatSessionId, author: Actor, text: string, runId: string | null): Promise<ChatMessage> {
    if (this.get(chatSessionId) === undefined) throw new TeamError('not_found', `chat ${chatSessionId} not found`)
    const message = await this.append(chatSessionId, author, text, [], runId)
    this.ctx.emit('team/chat-message', message)
    return message
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private async append(
    chatId: ChatSessionId, author: Actor, text: string, attachmentIds: string[], runId: string | null,
  ): Promise<ChatMessage> {
    return this.locked(async () => {
      const list = this.byChat.get(chatId) ?? []
      const message: ChatMessage = {
        id: randomUUID(), chatSessionId: chatId, index: list.length, author, text, attachmentIds, runId, at: new Date().toISOString(),
      }
      await this.messagesTable().put(messageKey(chatId, message.index), message)
      list.push(message)
      this.byChat.set(chatId, list)
      return message
    })
  }

  private replaceCached(message: ChatMessage): void {
    const list = this.byChat.get(message.chatSessionId)
    if (list !== undefined) list[message.index] = message
  }

  private lastRuntime(chatId: ChatSessionId): RuntimeId | null {
    const chat = this.get(chatId)
    if (chat === undefined) return null
    const runs = this.ctx.teamRuns.list({ workspaceId: chat.workspaceId, chatSessionId: chatId }).items
    return runs.find(r => r.runtimeId !== null && r.status === 'completed')?.runtimeId ?? null
  }

  private requireChat(chatSessionId: ChatSessionId): ChatSession {
    const chat = this.get(chatSessionId)
    if (chat === undefined) throw new TeamError('not_found', `chat ${chatSessionId} not found`)
    return chat
  }

  private requireOwnChat(principal: Principal, chatSessionId: ChatSessionId): ChatSession {
    const chat = this.requireChat(chatSessionId)
    if (principal.kind !== 'user' || principal.userId !== chat.ownerId) throw new TeamError('forbidden', 'chats are private to their owner')
    return chat
  }

  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn)
    this.tail = result.catch(() => {})
    return result
  }

  private chats() {
    return this.open().table('chats')
  }

  private messagesTable() {
    return this.open().table('messages')
  }

  private open(): Domain<typeof teamChatDomain> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team chat is not initialized')
    return this.domain
  }
}

function requireUser(principal: Principal) {
  if (principal.kind !== 'user') throw new TeamError('forbidden', 'only members can open chats')
  return principal.userId
}
