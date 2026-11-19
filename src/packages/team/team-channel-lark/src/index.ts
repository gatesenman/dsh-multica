/**
 * Feishu/Lark provider for `ctx.teamChannels` over the platform's long
 * connection: `settings.appId` + the `appSecret` credential obtain a
 * WebSocket endpoint (`/callback/ws/endpoint`); frames are protobuf
 * (see `frame.ts`); data frames are acknowledged with `{"code":200}`; the
 * client pings on the server-advertised interval. `im.message.receive_v1`
 * events become inbound messages: p2p chats are DMs; group messages count
 * only when they @-mention the bot. Replies use the tenant access token:
 * threaded replies (`/im/v1/messages/<root>/reply`, `reply_in_thread`) for
 * threads and group mentions, a plain chat message for top-level DMs.
 *
 * `settings.domain: lark` targets open.larksuite.com (default Feishu
 * open.feishu.cn); `settings.apiBaseUrl` overrides both.
 *
 * Conversation keys: `<chat_id>` for a top-level p2p chat,
 * `<chat_id>/root:<message_id>` for a thread (a group mention starts one on
 * the mentioning message).
 * @module @deepseek-ai/dsh-team-channel-lark
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import {
  ChannelFatalError, ChannelHttpError, chunkText, createSecretResolver, requestJson, requireSetting, runReconnectingSocket,
} from '@deepseek-ai/dsh-team-channels'
import type { ChannelFetch, ChannelLogger, ChannelSecretResolver, ChannelSocketFactory } from '@deepseek-ai/dsh-team-channels'
import type {} from '@deepseek-ai/dsh-team-contracts'
import type { ChannelInboundMessage, ChannelInstallation, ChannelInstallationId, TeamChannelProvider } from '@deepseek-ai/dsh-team-contracts'
import { FrameMethod, decodeFrame, encodeFrame, type LarkFrame } from './frame.ts'

export { FrameMethod, decodeFrame, encodeFrame, type LarkFrame } from './frame.ts'

export const name = 'team-channel-lark'
export const inject = ['teamChannels', 'credentials']

const MAX_MESSAGE_CHARS = 8000
const DEFAULT_PING_SECONDS = 120

/** Dependencies of {@link LarkChannelProvider}. */
export interface LarkProviderOptions {
  readonly secret: ChannelSecretResolver
  readonly fetch?: ChannelFetch
  readonly socketFactory?: ChannelSocketFactory
  readonly logger?: ChannelLogger
  readonly reconnectDelayMs?: number
}

/** Open-platform origin for an installation. */
export function larkOrigin(installation: ChannelInstallation): string {
  const fallback = installation.settings.domain === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn'
  return (installation.settings.apiBaseUrl ?? fallback).replace(/\/+$/, '')
}

/** Split a conversation key into chat id and optional thread root message id. */
export function parseLarkConversationKey(key: string): { chatId: string; rootId?: string } {
  const index = key.indexOf('/root:')
  return index < 0 ? { chatId: key } : { chatId: key.slice(0, index), rootId: key.slice(index + 6) }
}

interface LarkMention { key: string; name?: string; id?: { open_id?: string } }

/** The fields of an `im.message.receive_v1` envelope the translation reads. */
interface LarkMessageEnvelope {
  header?: { event_type?: string }
  event?: {
    sender?: { sender_type?: string; sender_id?: { open_id?: unknown } }
    message?: {
      message_id?: unknown
      chat_id?: unknown
      chat_type?: string
      message_type?: string
      content?: unknown
      root_id?: unknown
      create_time?: unknown
      mentions?: unknown
    }
  }
}

/** Translate one event envelope (schema 2.0) into a provider-neutral message, or null when irrelevant. */
export function translateLarkEvent(
  installationId: ChannelInstallationId, envelope: unknown, botOpenId: string,
): ChannelInboundMessage | null {
  const value = envelope as LarkMessageEnvelope | null
  if (value?.header?.event_type !== 'im.message.receive_v1') return null
  const sender = value.event?.sender
  const message = value.event?.message
  if (sender?.sender_type !== 'user' || message === undefined || message.message_type !== 'text') return null
  const openId: unknown = sender.sender_id?.open_id
  if (typeof openId !== 'string' || typeof message.chat_id !== 'string' || typeof message.message_id !== 'string') return null
  let raw = ''
  try {
    const parsed = JSON.parse(String(message.content)) as { text?: unknown }
    raw = typeof parsed.text === 'string' ? parsed.text : ''
  } catch {
    return null
  }
  const mentions = (Array.isArray(message.mentions) ? message.mentions : []) as LarkMention[]
  let mentionedBot = false
  let text = raw
  for (const mention of mentions) {
    const own = mention.id?.open_id === botOpenId
    if (own) mentionedBot = true
    text = text.split(mention.key).join(own ? '' : `@${mention.name ?? ''}`)
  }
  const isDirect = message.chat_type === 'p2p'
  const root = typeof message.root_id === 'string' && message.root_id !== '' ? message.root_id : undefined
  const threadRoot = isDirect ? root : (root ?? message.message_id)
  const created = Number(message.create_time)
  return {
    installationId,
    conversationKey: threadRoot === undefined ? message.chat_id : `${message.chat_id}/root:${threadRoot}`,
    externalMessageId: message.message_id,
    externalUserId: openId,
    isDirect,
    mentionedBot,
    text: text.replace(/[ \t]{2,}/g, ' ').trim(),
    receivedAt: new Date(Number.isFinite(created) && created > 0 ? created : Date.now()).toISOString(),
  }
}

/** Feishu/Lark long-connection transport. */
export class LarkChannelProvider implements TeamChannelProvider {
  readonly kind = 'lark' as const
  private readonly fetch: ChannelFetch
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>()

  constructor(private readonly options: LarkProviderOptions) {
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init))
  }

  async start(
    installation: ChannelInstallation, onMessage: (message: ChannelInboundMessage) => Promise<void>, signal: AbortSignal,
  ): Promise<void> {
    this.tokens.delete(installation.id)
    const origin = larkOrigin(installation)
    const appId = requireSetting(installation, 'appId')
    const info = await this.api<{ bot?: { open_id?: string } }>(installation, 'GET', '/open-apis/bot/v3/info', undefined, signal)
    const botOpenId = info.bot?.open_id
    if (botOpenId === undefined) throw new ChannelFatalError('lark: bot info has no open_id (is the bot capability enabled?)')
    const { logger } = this.options
    let serviceId = 0
    let pingSeconds = DEFAULT_PING_SECONDS
    const parts = new Map<string, Uint8Array[]>()
    await runReconnectingSocket({
      label: `lark:${installation.id}`,
      signal,
      ...(this.options.socketFactory === undefined ? {} : { socketFactory: this.options.socketFactory }),
      ...(logger === undefined ? {} : { logger }),
      ...(this.options.reconnectDelayMs === undefined ? {} : { reconnectDelayMs: this.options.reconnectDelayMs }),
      open: async (s) => {
        const result = await requestJson<{ code: number; msg?: string; data?: { URL?: string; ClientConfig?: { PingInterval?: number } } }>(
          this.fetch, `${origin}/callback/ws/endpoint`,
          { body: { AppID: appId, AppSecret: await this.options.secret(installation, 'appSecret') }, headers: { locale: 'zh' }, signal: s },
        )
        if (result.code !== 0 || result.data?.URL === undefined) throw new ChannelHttpError(0, `lark endpoint: ${result.code} ${result.msg ?? ''}`)
        serviceId = Number(new URL(result.data.URL).searchParams.get('service_id') ?? 0)
        pingSeconds = result.data.ClientConfig?.PingInterval ?? DEFAULT_PING_SECONDS
        return result.data.URL
      },
      session: socket => ({
        heartbeatMs: pingSeconds * 1000,
        heartbeat: () => {
          socket.send(encodeFrame({ seqId: 0n, logId: 0n, service: serviceId, method: FrameMethod.control, headers: { type: 'ping' } }))
        },
        onMessage: (data) => {
          if (typeof data === 'string') return
          const frame = decodeFrame(new Uint8Array(data))
          if (frame.method !== FrameMethod.data || frame.headers.type !== 'event') return
          const payload = this.assemble(parts, frame)
          if (payload === null) return
          const ack: LarkFrame = {
            ...frame, headers: { ...frame.headers, biz_rt: '0' }, payload: new TextEncoder().encode(JSON.stringify({ code: 200 })),
          }
          socket.send(encodeFrame(ack))
          const message = translateLarkEvent(installation.id, JSON.parse(new TextDecoder().decode(payload)), botOpenId)
          if (message === null || (!message.isDirect && !message.mentionedBot)) return
          onMessage(message).catch((error: unknown) => logger?.warn('lark: inbound handling failed: %s', String(error)))
        },
      }),
    })
  }

  async send(installation: ChannelInstallation, conversationKey: string, text: string, signal: AbortSignal): Promise<void> {
    const { chatId, rootId } = parseLarkConversationKey(conversationKey)
    for (const chunk of chunkText(text, MAX_MESSAGE_CHARS)) {
      const content = JSON.stringify({ text: chunk })
      if (rootId === undefined) {
        await this.api(installation, 'POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', { receive_id: chatId, msg_type: 'text', content }, signal)
      } else {
        await this.api(installation, 'POST', `/open-apis/im/v1/messages/${encodeURIComponent(rootId)}/reply`, { msg_type: 'text', content, reply_in_thread: true }, signal)
      }
    }
  }

  /** Join a multi-part payload (`sum` > 1) keyed by `message_id`; null until complete. */
  private assemble(parts: Map<string, Uint8Array[]>, frame: LarkFrame): Uint8Array | null {
    const sum = Number(frame.headers.sum ?? '1')
    const payload = frame.payload ?? new Uint8Array()
    if (!(sum > 1)) return payload
    const id = frame.headers.message_id ?? ''
    const list = parts.get(id) ?? new Array<Uint8Array>(sum)
    list[Number(frame.headers.seq ?? '0')] = payload
    parts.set(id, list)
    if (list.filter(Boolean).length < sum) return null
    parts.delete(id)
    const total = new Uint8Array(list.reduce((n, p) => n + p.length, 0))
    let offset = 0
    for (const p of list) {
      total.set(p, offset)
      offset += p.length
    }
    return total
  }

  private async tenantToken(installation: ChannelInstallation, signal: AbortSignal): Promise<string> {
    const cached = this.tokens.get(installation.id)
    if (cached !== undefined && cached.expiresAt > Date.now()) return cached.token
    const result = await requestJson<{ code: number; msg?: string; tenant_access_token?: string; expire?: number }>(
      this.fetch, `${larkOrigin(installation)}/open-apis/auth/v3/tenant_access_token/internal`,
      { body: { app_id: requireSetting(installation, 'appId'), app_secret: await this.options.secret(installation, 'appSecret') }, signal },
    )
    if (result.code !== 0 || result.tenant_access_token === undefined) throw new ChannelFatalError(`lark tenant token: ${result.code} ${result.msg ?? ''}`)
    const expiresAt = Date.now() + Math.max(0, (result.expire ?? 7200) - 120) * 1000
    this.tokens.set(installation.id, { token: result.tenant_access_token, expiresAt })
    return result.tenant_access_token
  }

  private async api<T>(installation: ChannelInstallation, method: string, path: string, body: unknown, signal: AbortSignal): Promise<T> {
    const token = await this.tenantToken(installation, signal)
    const result = await requestJson<{ code: number; msg?: string } & T>(this.fetch, `${larkOrigin(installation)}${path}`, {
      method, headers: { authorization: `Bearer ${token}` }, body, signal,
    })
    if (result.code !== 0) throw new ChannelHttpError(0, `lark ${path.split('?')[0]}: ${result.code} ${result.msg ?? ''}`)
    return result
  }
}

/** Register the Feishu/Lark provider on `ctx.teamChannels`; secrets resolve through `ctx.credentials`. */
export function apply(ctx: Context): void {
  const provider = new LarkChannelProvider({ secret: createSecretResolver(() => ctx.credentials), logger: ctx.logger })
  ctx.effect(() => ctx.teamChannels.registerProvider(provider), 'team-channel-lark.register')
}
