/**
 * Telegram provider for `ctx.teamChannels`. Default transport is Bot API
 * `getUpdates` long polling; `settings.mode: webhook` instead registers
 * `settings.webhookUrl` (normally `<public origin>/api/team/hooks/channel/<installationId>`)
 * with `setWebhook` and verifies each delivery's secret-token header against
 * the `webhookSecret` credential. Private chats are DMs; in groups the bot
 * answers when @-mentioned, when a command is addressed to it
 * (`/issue@botname`), or when a message replies to one of its own.
 *
 * Conversation keys: `<chat_id>` per chat, `<chat_id>/topic:<message_thread_id>`
 * for forum topics. Text and captions are handled; media is deferred.
 * @module @deepseek-ai/dsh-team-channel-telegram
 */
import { timingSafeEqual } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import {
  ChannelFatalError, ChannelHttpError, backoffDelay, baseUrl, chunkText, createSecretResolver, requestJson, requireSetting,
  isAborted, sleep,
} from '@deepseek-ai/dsh-team-channels'
import type {
  ChannelFetch, ChannelLogger, ChannelSecretResolver, ChannelWebhookRequest, ChannelWebhookResponse, TeamChannelWebhookProvider,
} from '@deepseek-ai/dsh-team-channels'
import type {} from '@deepseek-ai/dsh-team-contracts'
import type { ChannelInboundMessage, ChannelInstallation, ChannelInstallationId } from '@deepseek-ai/dsh-team-contracts'

export const name = 'team-channel-telegram'
export const inject = ['teamChannels', 'credentials']

const DEFAULT_API = 'https://api.telegram.org'
const MAX_MESSAGE_CHARS = 4096

/** The bot's own identity from `getMe`. */
export interface TelegramBotIdentity {
  readonly id: number
  readonly username: string
}

interface TelegramEntity { type: string; offset: number; length: number; user?: { id: number } }
interface TelegramMessage {
  message_id: number
  date: number
  chat: { id: number; type: string }
  from?: { id: number; is_bot?: boolean }
  text?: string
  caption?: string
  entities?: TelegramEntity[]
  caption_entities?: TelegramEntity[]
  message_thread_id?: number
  is_topic_message?: boolean
  reply_to_message?: { from?: { id: number } }
}

/** Dependencies of {@link TelegramChannelProvider}. */
export interface TelegramProviderOptions {
  readonly secret: ChannelSecretResolver
  readonly fetch?: ChannelFetch
  readonly logger?: ChannelLogger
  /** Long-poll timeout in seconds; default 25. */
  readonly pollTimeoutSeconds?: number
  readonly initialBackoffMs?: number
}

/** Split a conversation key into chat id and optional forum topic id. */
export function parseTelegramConversationKey(key: string): { chatId: string; threadId?: number } {
  const index = key.indexOf('/topic:')
  return index < 0 ? { chatId: key } : { chatId: key.slice(0, index), threadId: Number(key.slice(index + 7)) }
}

/** Translate one Bot API update into a provider-neutral message, or null when it is not a human text message. */
export function translateTelegramUpdate(
  installationId: ChannelInstallationId, update: unknown, bot: TelegramBotIdentity,
): ChannelInboundMessage | null {
  const message = (update as { message?: TelegramMessage } | null)?.message
  if (message === undefined || message.from === undefined || message.from.is_bot === true) return null
  const raw = message.text ?? message.caption
  if (typeof raw !== 'string') return null
  const isDirect = message.chat.type === 'private'
  const handle = `@${bot.username.toLowerCase()}`
  let mentionedBot = message.reply_to_message?.from?.id === bot.id
  let text = raw
  const source = message.text === undefined ? message.caption_entities ?? [] : message.entities ?? []
  const entities = [...source].sort((a, b) => b.offset - a.offset)
  for (const entity of entities) {
    const segment = raw.slice(entity.offset, entity.offset + entity.length)
    let replacement: string | undefined
    if (entity.type === 'mention' && segment.toLowerCase() === handle) replacement = ''
    else if (entity.type === 'text_mention' && entity.user?.id === bot.id) replacement = ''
    else if (entity.type === 'bot_command' && segment.toLowerCase().endsWith(handle)) replacement = segment.slice(0, segment.length - handle.length)
    if (replacement === undefined) continue
    mentionedBot = true
    text = text.slice(0, entity.offset) + replacement + text.slice(entity.offset + entity.length)
  }
  const topic = message.is_topic_message === true && message.message_thread_id !== undefined ? `/topic:${message.message_thread_id}` : ''
  return {
    installationId,
    conversationKey: `${message.chat.id}${topic}`,
    externalMessageId: `${message.chat.id}:${message.message_id}`,
    externalUserId: String(message.from.id),
    isDirect,
    mentionedBot,
    text: text.replace(/[ \t]{2,}/g, ' ').trim(),
    receivedAt: new Date(message.date * 1000).toISOString(),
  }
}

/** Telegram Bot API transport (long polling, optional webhook mode). */
export class TelegramChannelProvider implements TeamChannelWebhookProvider {
  readonly kind = 'telegram' as const
  private readonly fetch: ChannelFetch
  private readonly identities = new Map<string, Promise<TelegramBotIdentity>>()

  constructor(private readonly options: TelegramProviderOptions) {
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init))
  }

  async start(
    installation: ChannelInstallation, onMessage: (message: ChannelInboundMessage) => Promise<void>, signal: AbortSignal,
  ): Promise<void> {
    this.identities.delete(installation.id)
    const bot = await this.identity(installation, signal)
    const deliver = (update: unknown): void => {
      const message = translateTelegramUpdate(installation.id, update, bot)
      if (message === null || (!message.isDirect && !message.mentionedBot)) return
      onMessage(message).catch((error: unknown) => this.options.logger?.warn('telegram: inbound handling failed: %s', String(error)))
    }
    if (installation.settings.mode === 'webhook') {
      await this.call(installation, 'setWebhook', {
        url: requireSetting(installation, 'webhookUrl'),
        secret_token: await this.options.secret(installation, 'webhookSecret'),
        allowed_updates: ['message'],
      }, signal)
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
      return
    }
    await this.call(installation, 'deleteWebhook', { drop_pending_updates: false }, signal)
    const timeout = this.options.pollTimeoutSeconds ?? 25
    let offset = 0
    let failures = 0
    while (!signal.aborted) {
      try {
        const updates = await this.call<{ update_id: number }[]>(installation, 'getUpdates', {
          offset, timeout, allowed_updates: ['message'],
        }, signal, (timeout + 10) * 1000)
        failures = 0
        for (const update of updates) {
          offset = Math.max(offset, update.update_id + 1)
          deliver(update)
        }
      } catch (error) {
        if (error instanceof ChannelFatalError) throw error
        if (isAborted(signal)) break
        failures++
        this.options.logger?.warn('telegram: getUpdates failed: %s', error instanceof Error ? error.message : String(error))
        await sleep(backoffDelay(failures, this.options.initialBackoffMs ?? 1000, 60_000), signal)
      }
    }
  }

  async handleWebhook(
    installation: ChannelInstallation, request: ChannelWebhookRequest, onMessage: (message: ChannelInboundMessage) => Promise<void>,
  ): Promise<ChannelWebhookResponse> {
    const expected = Buffer.from(await this.options.secret(installation, 'webhookSecret'))
    const given = Buffer.from(request.headers['x-telegram-bot-api-secret-token'] ?? '')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { status: 401, body: 'invalid secret token' }
    let update: unknown
    try {
      update = JSON.parse(new TextDecoder().decode(request.body))
    } catch {
      return { status: 400, body: 'invalid JSON' }
    }
    const message = translateTelegramUpdate(installation.id, update, await this.identity(installation, AbortSignal.timeout(30_000)))
    if (message !== null && (message.isDirect || message.mentionedBot)) {
      // Answer Telegram immediately; the agent run is asynchronous anyway.
      onMessage(message).catch((error: unknown) => this.options.logger?.warn('telegram: inbound handling failed: %s', String(error)))
    }
    return { status: 200, body: 'ok' }
  }

  async send(installation: ChannelInstallation, conversationKey: string, text: string, signal: AbortSignal): Promise<void> {
    const { chatId, threadId } = parseTelegramConversationKey(conversationKey)
    for (const chunk of chunkText(text, MAX_MESSAGE_CHARS)) {
      await this.call(installation, 'sendMessage', { chat_id: chatId, text: chunk, ...(threadId === undefined ? {} : { message_thread_id: threadId }) }, signal)
    }
  }

  private identity(installation: ChannelInstallation, signal: AbortSignal): Promise<TelegramBotIdentity> {
    let cached = this.identities.get(installation.id)
    if (cached === undefined) {
      cached = this.call<{ id: number; username: string }>(installation, 'getMe', {}, signal).then(me => ({ id: me.id, username: me.username }))
      cached.catch(() => this.identities.delete(installation.id))
      this.identities.set(installation.id, cached)
    }
    return cached
  }

  /** One Bot API call; the token is part of the URL path, so URLs are never logged. */
  private async call<T>(
    installation: ChannelInstallation, method: string, body: Record<string, unknown>, signal: AbortSignal, timeoutMs?: number,
  ): Promise<T> {
    const token = await this.options.secret(installation, 'botToken')
    let result: { ok: boolean; result?: T; description?: string; error_code?: number }
    try {
      result = await requestJson(this.fetch, `${baseUrl(installation, DEFAULT_API)}/bot${token}/${method}`, {
        body, signal, ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })
    } catch (error) {
      if (error instanceof ChannelFatalError) throw new ChannelFatalError(`telegram ${method}: unauthorized`)
      if (error instanceof ChannelHttpError) throw new ChannelHttpError(error.status, `telegram ${method}: HTTP ${error.status}`)
      throw error
    }
    if (!result.ok) throw new ChannelHttpError(result.error_code ?? 0, `telegram ${method}: ${result.description ?? 'error'}`)
    return result.result as T
  }
}

/** Register the Telegram provider on `ctx.teamChannels`; secrets resolve through `ctx.credentials`. */
export function apply(ctx: Context): void {
  const provider = new TelegramChannelProvider({ secret: createSecretResolver(() => ctx.credentials), logger: ctx.logger })
  ctx.effect(() => ctx.teamChannels.registerProvider(provider), 'team-channel-telegram.register')
}
