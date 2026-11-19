/**
 * `ctx.teamChannels` — IM channel installations (one bot ⇄ one agent), the
 * external-user ⇄ workspace-user binding flow, the inbound pipeline
 * (verify → DM/bot-mention filter → membership → `/issue` `/new` `/clear` or
 * chat message), and outbound agent replies routed back to the originating
 * DM, thread, or topic. Platform transports live in the `team-channel-*`
 * provider packages, which register through {@link TeamChannelsService.registerProvider}.
 * @module @deepseek-ai/dsh-team-channels
 */
import { createHash, randomInt, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context, Service } from '@deepseek-ai/cordis'
import { credentialRef, isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import z from '@deepseek-ai/schemastery'
import {
  AUTO_RETRYABLE_REASONS, ChannelInstallation, ChannelInstallationId, ChannelProviderKind, TEAM_API_ROUTES, TeamError,
  parseChannelCommand,
} from '@deepseek-ai/dsh-team-contracts'
import type {
  AgentId, ChannelBinding, ChannelInboundMessage, ChatMessage, ChatSession, ChatSessionId, Principal, Run, TeamChannelProvider,
  TeamChannelService, UserId, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { teamChannelsDomain, type InstallationRecord } from './spec.ts'
import { isAborted, sleep } from './transport.ts'
import type { TeamChannelWebhookProvider } from './types.ts'

export * from './transport.ts'
export type * from './types.ts'
export { teamChannelsDomain } from './spec.ts'
export type { BindingCodeRecord, ChatRouteRecord, ConversationRecord, InstallationRecord, UserBindingRecord } from './spec.ts'

/** Install input accepted by {@link TeamChannelsService.install} (contract shape). */
export type ChannelInstallInput = Parameters<TeamChannelService['install']>[2]

/** Plugin configuration. */
export interface Config {
  /** Delay before restarting an installation whose provider failed (bad credentials, platform outage). */
  readonly restartDelayMs: number
  /** Lifetime of an account-binding code. */
  readonly bindingCodeTtlMs: number
  /** Where users redeem binding codes; quoted in the bot's reply to unlinked users. */
  readonly bindingHint: string
  /** Largest accepted webhook body in bytes. */
  readonly maxWebhookBodyBytes: number
}

export const Config: z<Config> = z.object({
  restartDelayMs: z.natural().default(60_000),
  bindingCodeTtlMs: z.natural().min(1000).default(600_000),
  bindingHint: z.string().default('Open the team web app → Settings → Channels → Link account'),
  maxWebhookBodyBytes: z.natural().min(1).default(1_048_576),
})

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const DEDUP_WINDOW = 2000

/** Stable opaque storage key for a tuple (keeps arbitrary platform ids out of backend key grammars). */
function keyOf(...parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 48)
}

function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Non-secret identity that makes two installations "the same bot". */
const IDENTITY: Readonly<Record<ChannelProviderKind, { readonly setting?: string; readonly secret: string }>> = {
  slack: { setting: 'appId', secret: 'botToken' },
  lark: { setting: 'appId', secret: 'appSecret' },
  dingtalk: { setting: 'clientId', secret: 'clientSecret' },
  wecom: { setting: 'botId', secret: 'secret' },
  telegram: { secret: 'botToken' },
}

/** User-facing text for a failed operation; never leaks internals. */
function describeError(error: unknown): string {
  if (error instanceof TeamError) {
    switch (error.code) {
      case 'forbidden': return 'You do not have access to this agent.'
      case 'not_found': return 'That conversation or agent no longer exists.'
      case 'invalid': return `Invalid request: ${error.message}`
      case 'unauthenticated': return 'Your linked account could not be authenticated.'
      case 'conflict': return 'That changed concurrently; please try again.'
      case 'rate_limited':
      case 'unavailable': return 'The team service is busy; please try again shortly.'
    }
  }
  return 'Something went wrong while handling your message.'
}

interface RunningInstallation {
  readonly controller: AbortController
  readonly task: Promise<void>
}

/**
 * The channel service. Durable state lives in the `team_channels` storage
 * domain; installation secrets live in `ctx.credentials` and only their
 * reference names are stored here.
 */
export class TeamChannelsService extends Service implements TeamChannelService {
  static inject = ['storageDomain', 'credentials', 'teamChat', 'teamBoard', 'teamWorkspaces']
  static Config = Config

  private domain: Domain<typeof teamChannelsDomain> | undefined
  private readonly config: Config
  private readonly providers = new Map<ChannelProviderKind, TeamChannelProvider>()
  private readonly running = new Map<string, RunningInstallation>()
  private readonly lanes = new Map<string, Promise<void>>()
  private readonly seen = new Map<string, Set<string>>()
  private closing = false

  constructor(ctx: Context, config?: Partial<Config>) {
    super(ctx, 'teamChannels')
    this.config = Config((config ?? {}) as Config)
    ctx.on('team/chat-message', (message) => { this.onChatMessage(message) })
    ctx.on('team/run-changed', (run, previous) => { this.onRunChanged(run, previous) })
    ctx.inject(['webServer'], (scope: Context) => {
      scope.effect(() => scope.webServer.register({
        kind: 'prefix',
        path: TEAM_API_ROUTES.channelWebhook,
        handler: (req, res) => this.handleWebhookRequest(req, res),
      }), 'teamChannels.webhookRoute')
    })
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(teamChannelsDomain)
    this.domain = domain
    this.ctx.effect(() => async () => {
      this.closing = true
      const tasks = [...this.running.values()]
      for (const entry of tasks) entry.controller.abort()
      this.running.clear()
      await Promise.allSettled(tasks.map(entry => entry.task))
      await Promise.allSettled([...this.lanes.values()])
      this.domain = undefined
      await domain.close()
    }, 'teamChannels.lifecycle')
    for (const record of this.records()) this.startInstallation(record)
  }

  // ── providers ────────────────────────────────────────────────────────────

  /**
   * Register the transport for one platform. Enabled installations of that kind start immediately.
   * @returns disposer that stops those installations and removes the provider.
   */
  registerProvider(provider: TeamChannelProvider): () => void {
    const kind = ChannelProviderKind.parse(provider.kind)
    if (this.providers.has(kind)) throw new Error(`team-channels: a "${kind}" provider is already registered`)
    this.providers.set(kind, provider)
    for (const record of this.records()) {
      if (record.installation.provider === kind) this.startInstallation(record)
    }
    return () => {
      if (this.providers.get(kind) !== provider) return
      this.providers.delete(kind)
      for (const record of this.records()) {
        if (record.installation.provider === kind) void this.stopInstallation(record.installation.id)
      }
    }
  }

  /** Registered provider kinds (configuration surfaces show which platforms can connect). */
  providerKinds(): readonly ChannelProviderKind[] {
    return [...this.providers.keys()]
  }

  // ── installations ────────────────────────────────────────────────────────

  installations(workspaceId: WorkspaceId): readonly ChannelInstallation[] {
    this.requireDomain()
    return this.records()
      .map(record => record.installation)
      .filter(installation => installation.workspaceId === workspaceId)
  }

  getInstallation(installationId: ChannelInstallationId): ChannelInstallation | undefined {
    return this.requireDomain().table('installations').get(installationId)?.installation
  }

  async install(principal: Principal, workspaceId: WorkspaceId, input: ChannelInstallInput): Promise<ChannelInstallation> {
    const userId = this.requireManager(principal, workspaceId)
    const provider = ChannelProviderKind.safeParse(input.provider)
    if (!provider.success) throw new TeamError('invalid', `unknown channel provider "${input.provider}"`)
    for (const [name, ref] of Object.entries(input.credentialRefs)) {
      if (!isCredentialRefName(ref)) throw new TeamError('invalid', `credential ref for "${name}" must be an environment-variable name`)
    }
    const table = this.requireDomain().table('installations')
    const fingerprint = await this.fingerprint(provider.data, input)
    for (const existing of this.records()) {
      if (existing.fingerprint === fingerprint) {
        throw new TeamError('conflict', 'this bot is already installed for another agent; one bot serves exactly one agent')
      }
    }
    const id = ChannelInstallationId.parse(`chi_${randomUUID().replaceAll('-', '')}`)
    const credentialRefs: Record<string, string> = { ...input.credentialRefs }
    const managedRefs: string[] = []
    try {
      for (const [name, value] of Object.entries(input.secrets)) {
        if (value === '') continue
        const ref = `DSH_TEAM_CHANNEL_${id.toUpperCase()}_${name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`
        await this.ctx.credentials.set(credentialRef(ref), value)
        managedRefs.push(ref)
        credentialRefs[name] = ref
      }
    } catch (error) {
      await this.unsetRefs(managedRefs)
      throw error
    }
    const installation = ChannelInstallation.parse({
      id,
      workspaceId,
      provider: provider.data,
      agentId: input.agentId,
      credentialRefs,
      settings: input.settings,
      enabled: true,
      createdBy: userId,
      createdAt: new Date().toISOString(),
    })
    const record: InstallationRecord = { installation, fingerprint, managedRefs }
    try {
      await table.put(id, record)
    } catch (error) {
      await this.unsetRefs(managedRefs)
      throw error
    }
    this.startInstallation(record)
    return installation
  }

  async uninstall(principal: Principal, installationId: ChannelInstallationId): Promise<void> {
    const domain = this.requireDomain()
    const record = domain.table('installations').get(installationId)
    if (record === undefined) throw new TeamError('not_found', 'channel installation not found')
    this.requireManager(principal, record.installation.workspaceId)
    await this.stopInstallation(installationId)
    await domain.table('installations').delete(installationId)
    for (const [key, conversation] of [...domain.table('conversations').entries()]) {
      if (conversation.installationId !== installationId) continue
      await domain.table('conversations').delete(key)
      await this.unbindChat({ kind: 'user', userId: conversation.userId as UserId }, conversation.chatSessionId as ChatSessionId)
    }
    for (const name of ['chats', 'users', 'binding_codes'] as const) {
      const table = domain.table(name)
      for (const [key, value] of [...table.entries()]) {
        if (value.installationId === installationId) await table.delete(key)
      }
    }
    await this.unsetRefs(record.managedRefs)
  }

  /**
   * Re-point an installation's bot at another non-archived agent of its workspace (owner/admin). Account bindings
   * stay. Every conversation of the installation detaches from its current chat (history stays with the old agent), so
   * the next inbound message starts a fresh chat with the new agent. The connection keeps running: inbound messages
   * read the installation record when they are processed.
   */
  async setAgent(principal: Principal, installationId: ChannelInstallationId, agentId: AgentId): Promise<ChannelInstallation> {
    const domain = this.requireDomain()
    const record = domain.table('installations').get(installationId)
    if (record === undefined) throw new TeamError('not_found', 'channel installation not found')
    this.requireManager(principal, record.installation.workspaceId)
    const agents = this.ctx.get('teamAgents')
    if (agents !== undefined) {
      const agent = agents.getAgent(agentId)
      if (agent === undefined || agent.workspaceId !== record.installation.workspaceId) throw new TeamError('not_found', 'agent not found')
      if (agent.archived) throw new TeamError('conflict', 'agent is archived')
    }
    if (record.installation.agentId === agentId) return record.installation
    const next: InstallationRecord = { ...record, installation: ChannelInstallation.parse({ ...record.installation, agentId }) }
    await domain.table('installations').put(installationId, next)
    for (const [key, conversation] of [...domain.table('conversations').entries()]) {
      if (conversation.installationId !== installationId) continue
      await domain.table('conversations').delete(key)
      await this.unbindChat({ kind: 'user', userId: conversation.userId as UserId }, conversation.chatSessionId as ChatSessionId)
    }
    return next.installation
  }

  // ── account binding ──────────────────────────────────────────────────────

  /** Bindings of an installation, oldest first: every row for owners/admins, only the caller's own rows otherwise. */
  bindings(principal: Principal, installationId: ChannelInstallationId): readonly ChannelBinding[] {
    const installation = this.requireInstallation(installationId)
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only workspace members can list channel bindings')
    const role = this.ctx.teamWorkspaces.roleOf(installation.workspaceId, principal.userId)
    if (role === undefined) throw new TeamError('forbidden', 'not a member of this workspace')
    const all = role === 'owner' || role === 'admin'
    return [...this.requireDomain().table('users').entries()]
      .map(([, row]) => row)
      .filter(row => row.installationId === installationId && (all || row.userId === principal.userId))
      .map((row): ChannelBinding => ({
        installationId, externalUserId: row.externalUserId, userId: row.userId as UserId, boundAt: row.boundAt,
      }))
      .sort((a, b) => a.boundAt.localeCompare(b.boundAt) || a.externalUserId.localeCompare(b.externalUserId))
  }

  /** Enable or disable an installation (owner/admin); disabling stops its connection, enabling starts it. */
  async setEnabled(principal: Principal, installationId: ChannelInstallationId, enabled: boolean): Promise<ChannelInstallation> {
    const domain = this.requireDomain()
    const record = domain.table('installations').get(installationId)
    if (record === undefined) throw new TeamError('not_found', 'channel installation not found')
    this.requireManager(principal, record.installation.workspaceId)
    if (record.installation.enabled === enabled) return record.installation
    const next: InstallationRecord = { ...record, installation: { ...record.installation, enabled } }
    if (!enabled) await this.stopInstallation(installationId)
    await domain.table('installations').put(installationId, next)
    if (enabled) this.startInstallation(next)
    return next.installation
  }

  /** Bind an external platform user to a workspace member (owner/admin only; members use `redeemBindingCode`). */
  async bindUser(principal: Principal, installationId: ChannelInstallationId, externalUserId: string, userId: UserId): Promise<void> {
    const installation = this.requireInstallation(installationId)
    this.requireManager(principal, installation.workspaceId)
    await this.bindTrusted(installationId, externalUserId, userId)
  }

  /** Write a binding after the caller authorized it; the user must be a member. */
  private async bindTrusted(installationId: ChannelInstallationId, externalUserId: string, userId: UserId): Promise<void> {
    const installation = this.requireInstallation(installationId)
    if (this.ctx.teamWorkspaces.roleOf(installation.workspaceId, userId) === undefined) {
      throw new TeamError('invalid', 'only workspace members can be bound to a channel user')
    }
    await this.requireDomain().table('users').put(keyOf(installationId, externalUserId), {
      installationId, externalUserId, userId, boundAt: new Date().toISOString(),
    })
  }

  /** The workspace user bound to an external platform user, if any. */
  boundUser(installationId: ChannelInstallationId, externalUserId: string): UserId | undefined {
    return this.requireDomain().table('users').get(keyOf(installationId, externalUserId))?.userId as UserId | undefined
  }

  /**
   * Redeem a one-time code the bot gave an unlinked platform user: binds that platform user to the redeeming principal.
   * @throws TeamError not_found for unknown, used, or expired codes; forbidden when the principal is not a member.
   */
  async redeemBindingCode(principal: Principal, code: string): Promise<{ installationId: ChannelInstallationId; externalUserId: string }> {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only users can link channel accounts')
    const table = this.requireDomain().table('binding_codes')
    const key = keyOf('code', normalizeCode(code))
    const pending = table.get(key)
    if (pending === undefined) throw new TeamError('not_found', 'unknown or already used binding code')
    await table.delete(key)
    if (Date.parse(pending.expiresAt) <= Date.now()) throw new TeamError('not_found', 'binding code expired')
    const installationId = pending.installationId as ChannelInstallationId
    const installation = this.requireInstallation(installationId)
    if (this.ctx.teamWorkspaces.roleOf(installation.workspaceId, principal.userId) === undefined) {
      throw new TeamError('forbidden', 'you are not a member of this workspace')
    }
    await this.bindTrusted(installationId, pending.externalUserId, principal.userId)
    return { installationId, externalUserId: pending.externalUserId }
  }

  /** Remove a binding; allowed for the bound user and workspace owners/admins. */
  async unbindUser(principal: Principal, installationId: ChannelInstallationId, externalUserId: string): Promise<void> {
    const installation = this.requireInstallation(installationId)
    const bound = this.boundUser(installationId, externalUserId)
    if (bound === undefined) return
    if (!(principal.kind === 'user' && principal.userId === bound)) this.requireManager(principal, installation.workspaceId)
    await this.requireDomain().table('users').delete(keyOf(installationId, externalUserId))
  }

  private async issueBindingCode(installationId: string, externalUserId: string): Promise<string> {
    const table = this.requireDomain().table('binding_codes')
    for (const [key, value] of [...table.entries()]) {
      const sameUser = value.installationId === installationId && value.externalUserId === externalUserId
      if (sameUser || Date.parse(value.expiresAt) <= Date.now()) {
        await table.delete(key)
      }
    }
    let code = ''
    for (let i = 0; i < 8; i++) code += CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length))
    await table.put(keyOf('code', code), {
      installationId, externalUserId, expiresAt: new Date(Date.now() + this.config.bindingCodeTtlMs).toISOString(),
    })
    return `${code.slice(0, 4)}-${code.slice(4)}`
  }

  // ── inbound pipeline ─────────────────────────────────────────────────────

  /** Entry point handed to providers: filter, dedup, then process in per-conversation order. */
  private async receive(installationId: string, message: ChannelInboundMessage): Promise<void> {
    if (this.closing || message.installationId !== installationId) return
    if (!message.isDirect && !message.mentionedBot) return
    let seen = this.seen.get(installationId)
    if (seen === undefined) this.seen.set(installationId, seen = new Set())
    if (seen.has(message.externalMessageId)) return
    seen.add(message.externalMessageId)
    const oldest = seen.values().next()
    if (seen.size > DEDUP_WINDOW && oldest.done !== true) seen.delete(oldest.value)
    const lane = `${installationId}\u0000${message.conversationKey}`
    const next = (this.lanes.get(lane) ?? Promise.resolve()).then(() => this.process(message)).catch((error: unknown) => {
      this.ctx.logger.warn('team-channels: inbound message failed: %s', error instanceof Error ? error.message : String(error))
    })
    this.lanes.set(lane, next)
    await next
    if (this.lanes.get(lane) === next) this.lanes.delete(lane)
  }

  private async process(message: ChannelInboundMessage): Promise<void> {
    const record = this.domain?.table('installations').get(message.installationId)
    if (record === undefined || !record.installation.enabled) return
    const { installation } = record
    const userId = this.boundUser(installation.id, message.externalUserId)
    if (userId === undefined) {
      const code = await this.issueBindingCode(installation.id, message.externalUserId)
      await this.reply(installation, message.conversationKey,
        `Your chat account is not linked to a workspace member yet. Link code: ${code} (single use, valid ${Math.round(this.config.bindingCodeTtlMs / 60_000)} minutes). ${this.config.bindingHint}.`)
      return
    }
    if (this.ctx.teamWorkspaces.roleOf(installation.workspaceId, userId) === undefined) {
      await this.reply(installation, message.conversationKey, 'Your linked account is not a member of this workspace.')
      return
    }
    const principal: Principal = { kind: 'user', userId }
    const command = parseChannelCommand(message.text)
    try {
      switch (command.kind) {
        case 'issue': {
          if (command.text === '') {
            await this.reply(installation, message.conversationKey, 'Usage: /issue <title>  (further lines become the description)')
            return
          }
          const [first = '', ...rest] = command.text.split('\n')
          const issue = await this.ctx.teamBoard.createIssue(principal, installation.workspaceId, {
            title: Array.from(first.trim()).slice(0, 512).join(''),
            description: rest.join('\n').trim(),
            assignee: { kind: 'agent', agentId: installation.agentId },
          })
          const prefix = this.ctx.teamWorkspaces.get(installation.workspaceId)?.issuePrefix
          await this.reply(installation, message.conversationKey, `Created ${prefix === undefined ? `#${issue.number}` : `${prefix}-${issue.number}`}: ${issue.title}`)
          return
        }
        case 'new': {
          const previous = this.currentChat(installation, message.conversationKey, userId)
          if (previous !== undefined) await this.unbindChat(principal, previous.id)
          const chat = await this.createChat(principal, installation, message.conversationKey, userId, command.text)
          await this.reply(installation, message.conversationKey, 'Started a new conversation.')
          if (command.text !== '') await this.ctx.teamChat.send(principal, chat.id, command.text)
          return
        }
        case 'clear': {
          const chat = this.currentChat(installation, message.conversationKey, userId)
          if (chat === undefined) {
            await this.reply(installation, message.conversationKey, 'Nothing to clear yet.')
            return
          }
          await this.ctx.teamChat.clearContext(principal, chat.id)
          await this.reply(installation, message.conversationKey, 'Context cleared. Earlier messages are hidden from the agent.')
          return
        }
        case 'message': {
          if (command.text.trim() === '') return
          const chat = this.currentChat(installation, message.conversationKey, userId)
            ?? await this.createChat(principal, installation, message.conversationKey, userId, command.text)
          await this.ctx.teamChat.send(principal, chat.id, command.text)
          return
        }
      }
    } catch (error) {
      if (!(error instanceof TeamError)) {
        this.ctx.logger.warn('team-channels: %s command failed: %s', command.kind, error instanceof Error ? error.message : String(error))
      }
      await this.reply(installation, message.conversationKey, describeError(error))
    }
  }

  /** The live chat bound to (installation, conversation, user), if any. */
  private currentChat(installation: ChannelInstallation, conversationKey: string, userId: UserId): ChatSession | undefined {
    const route = this.requireDomain().table('conversations').get(keyOf(installation.id, conversationKey, userId))
    if (route === undefined) return undefined
    const chat = this.ctx.teamChat.get(route.chatSessionId as ChatSessionId)
    return chat === undefined || chat.archived ? undefined : chat
  }

  private async createChat(
    principal: Principal, installation: ChannelInstallation, conversationKey: string, userId: UserId, firstText: string,
  ): Promise<ChatSession> {
    const title = `${installation.provider}: ${Array.from(firstText.replace(/\s+/g, ' ').trim()).slice(0, 60).join('')}`.trim()
    const created = await this.ctx.teamChat.create(principal, installation.workspaceId, installation.agentId, { title })
    const chat = await this.ctx.teamChat.update(principal, created.id, {
      channelBinding: { installationId: installation.id, conversationKey },
    })
    const domain = this.requireDomain()
    await domain.table('chats').put(keyOf(chat.id), { chatSessionId: chat.id, installationId: installation.id, conversationKey })
    await domain.table('conversations').put(keyOf(installation.id, conversationKey, userId), {
      installationId: installation.id, conversationKey, userId, chatSessionId: chat.id, updatedAt: new Date().toISOString(),
    })
    return chat
  }

  /** Detach a chat from its conversation: replies stop routing to the platform; history stays. */
  private async unbindChat(principal: Principal, chatSessionId: ChatSessionId): Promise<void> {
    await this.domain?.table('chats').delete(keyOf(chatSessionId))
    try {
      if (this.ctx.teamChat.get(chatSessionId) !== undefined) {
        await this.ctx.teamChat.update(principal, chatSessionId, { channelBinding: null })
      }
    } catch (error) {
      this.ctx.logger.debug('team-channels: could not clear chat binding: %s', String(error))
    }
  }

  // ── outbound ─────────────────────────────────────────────────────────────

  private onChatMessage(message: ChatMessage): void {
    if (message.author.kind !== 'agent' || message.text.trim() === '') return
    void this.routeToChat(message.chatSessionId, message.text)
  }

  private onRunChanged(run: Run, previous: Run | undefined): void {
    if (run.trigger.kind !== 'chat' || previous?.status === run.status) return
    if (run.status === 'cancelled') {
      void this.routeToChat(run.trigger.chatSessionId, 'The agent run was cancelled.')
    } else if (run.status === 'failed') {
      if (run.failureReason !== null && AUTO_RETRYABLE_REASONS.has(run.failureReason) && run.attempt < run.maxAttempts) return
      void this.routeToChat(run.trigger.chatSessionId, `The agent run failed${run.failureReason === null ? '' : ` (${run.failureReason})`}.`)
    }
  }

  private async routeToChat(chatSessionId: ChatSessionId, text: string): Promise<void> {
    const route = this.domain?.table('chats').get(keyOf(chatSessionId))
    if (route === undefined) return
    const installation = this.domain?.table('installations').get(route.installationId)?.installation
    if (installation === undefined || !installation.enabled) return
    await this.reply(installation, route.conversationKey, text)
  }

  private async reply(installation: ChannelInstallation, conversationKey: string, text: string): Promise<void> {
    const provider = this.providers.get(installation.provider)
    if (provider === undefined) {
      this.ctx.logger.warn('team-channels: no %s provider to deliver a reply for %s', installation.provider, installation.id)
      return
    }
    try {
      await provider.send(installation, conversationKey, text, AbortSignal.timeout(60_000))
    } catch (error) {
      this.ctx.logger.warn('team-channels: %s reply failed for %s: %s', installation.provider, installation.id, error instanceof Error ? error.message : String(error))
    }
  }

  // ── installation lifecycle ───────────────────────────────────────────────

  private startInstallation(record: InstallationRecord): void {
    const { installation } = record
    const provider = this.providers.get(installation.provider)
    if (this.closing || !installation.enabled || provider === undefined || this.running.has(installation.id)) return
    const controller = new AbortController()
    const { signal } = controller
    const onMessage = (message: ChannelInboundMessage): Promise<void> => this.receive(installation.id, message)
    const task = (async () => {
      while (!signal.aborted) {
        let failed = false
        try {
          await provider.start(installation, onMessage, signal)
        } catch (error) {
          if (isAborted(signal)) break
          failed = true
          this.ctx.logger.warn('team-channels: %s installation %s stopped: %s', installation.provider, installation.id, error instanceof Error ? error.message : String(error))
        }
        await sleep(failed ? this.config.restartDelayMs : 1000, signal)
      }
    })()
    this.running.set(installation.id, { controller, task })
  }

  private async stopInstallation(installationId: string): Promise<void> {
    const entry = this.running.get(installationId)
    if (entry === undefined) return
    this.running.delete(installationId)
    entry.controller.abort()
    await entry.task
  }

  // ── webhook ingress ──────────────────────────────────────────────────────

  private async handleWebhookRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const respond = (status: number, body = '', contentType = 'text/plain; charset=utf-8'): void => {
      res.writeHead(status, { 'content-type': contentType })
      res.end(body)
    }
    try {
      const path = new URL(req.url ?? '/', 'http://local').pathname
      const id = decodeURIComponent(path.slice(TEAM_API_ROUTES.channelWebhook.length + 1))
      const record = id === '' || id.includes('/') ? undefined : this.domain?.table('installations').get(id)
      const provider = record === undefined ? undefined : this.providers.get(record.installation.provider)
      if (record === undefined || !record.installation.enabled || provider === undefined || !('handleWebhook' in provider)) {
        respond(404, 'not found')
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        respond(405, 'method not allowed')
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length
        if (size > this.config.maxWebhookBodyBytes) {
          respond(413, 'payload too large')
          return
        }
        chunks.push(chunk)
      }
      const headers: Record<string, string | undefined> = {}
      for (const [name, value] of Object.entries(req.headersDistinct)) headers[name.toLowerCase()] = value?.[0]
      const installation = record.installation
      const result = await (provider as TeamChannelWebhookProvider).handleWebhook(
        installation,
        { method: req.method, headers, body: new Uint8Array(Buffer.concat(chunks)) },
        message => this.receive(installation.id, message),
      )
      respond(result.status, result.body ?? '', result.contentType)
    } catch (error) {
      this.ctx.logger.warn('team-channels: webhook failed: %s', error instanceof Error ? error.message : String(error))
      if (!res.headersSent) respond(500, 'internal error')
    }
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /** Every stored installation record (empty before init). */
  private records(): InstallationRecord[] {
    return [...(this.domain?.table('installations').entries() ?? [])].map(([, record]) => record)
  }

  private requireDomain(): Domain<typeof teamChannelsDomain> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team-channels is not ready')
    return this.domain
  }

  private requireInstallation(installationId: string): ChannelInstallation {
    const installation = this.requireDomain().table('installations').get(installationId)?.installation
    if (installation === undefined) throw new TeamError('not_found', 'channel installation not found')
    return installation
  }

  /** Owners and admins manage installations. */
  private requireManager(principal: Principal, workspaceId: WorkspaceId): UserId {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only workspace members can manage channels')
    const role = this.ctx.teamWorkspaces.roleOf(workspaceId, principal.userId)
    if (role !== 'owner' && role !== 'admin') throw new TeamError('forbidden', 'only workspace owners and admins can manage channels')
    return principal.userId
  }

  private async fingerprint(provider: ChannelProviderKind, input: ChannelInstallInput): Promise<string> {
    const identity = IDENTITY[provider]
    let value = identity.setting === undefined ? undefined : input.settings[identity.setting]
    value ??= input.secrets[identity.secret]
    const ref = input.credentialRefs[identity.secret]
    if ((value === undefined || value === '') && ref !== undefined) value = (await this.ctx.credentials.resolve(credentialRef(ref)))?.value
    if (value === undefined || value === '') {
      throw new TeamError('invalid', `${provider} installations need ${identity.setting === undefined ? '' : `settings.${identity.setting} or `}the "${identity.secret}" secret`)
    }
    return keyOf(provider, value)
  }

  private async unsetRefs(refs: readonly string[]): Promise<void> {
    for (const ref of refs) {
      try {
        await this.ctx.credentials.unset(credentialRef(ref))
      } catch (error) {
        this.ctx.logger.warn('team-channels: could not remove credential %s: %s', ref, String(error))
      }
    }
  }
}

export default TeamChannelsService
