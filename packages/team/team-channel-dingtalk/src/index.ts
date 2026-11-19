/**
 * DingTalk provider for `ctx.teamChannels` over Stream mode: `settings.clientId`
 * (AppKey) + the `clientSecret` credential (AppSecret) open a gateway
 * connection subscribed to the robot-message callback topic; system pings
 * are echoed; every callback is acknowledged. Single chats
 * (`conversationType` 1) are DMs; group messages arrive only when the robot
 * is @-mentioned. Replies use the robot OpenAPI with an app access token:
 * `oToMessages/batchSend` for single chats, `groupMessages/send` for groups.
 * `settings.robotCode` defaults to the AppKey.
 *
 * DingTalk has no message threads, so isolation is per chat. Conversation
 * keys: `user:<senderStaffId>` and `group:<openConversationId>`.
 * @module @deepseek-ai/dsh-team-channel-dingtalk
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import {
  ChannelFatalError, ChannelHttpError, baseUrl, chunkText, createSecretResolver, frameText, requestJson, requireSetting,
  runReconnectingSocket,
} from '@deepseek-ai/dsh-team-channels'
import type { ChannelFetch, ChannelLogger, ChannelSecretResolver, ChannelSocketFactory } from '@deepseek-ai/dsh-team-channels'
import type {} from '@deepseek-ai/dsh-team-contracts'
import type { ChannelInboundMessage, ChannelInstallation, ChannelInstallationId, TeamChannelProvider } from '@deepseek-ai/dsh-team-contracts'

export const name = 'team-channel-dingtalk'
export const inject = ['teamChannels', 'credentials']

const DEFAULT_API = 'https://api.dingtalk.com'
/** Robot-message callback topic of Stream mode. */
export const ROBOT_TOPIC = '/v1.0/im/bot/messages/get'
const MAX_MESSAGE_CHARS = 4000

/** Dependencies of {@link DingTalkChannelProvider}. */
export interface DingTalkProviderOptions {
  readonly secret: ChannelSecretResolver
  readonly fetch?: ChannelFetch
  readonly socketFactory?: ChannelSocketFactory
  readonly logger?: ChannelLogger
  readonly reconnectDelayMs?: number
}

/** One Stream-mode frame. */
export interface DingTalkStreamFrame {
  readonly specVersion?: string
  /** `SYSTEM`, `EVENT` or `CALLBACK`. */
  readonly type: string
  readonly headers: Readonly<Record<string, string>>
  readonly data: string
}

/** The fields of a robot callback the translation reads. */
interface DingTalkRobotMessage {
  msgtype?: unknown
  msgId?: unknown
  conversationType?: unknown
  conversationId?: unknown
  senderStaffId?: unknown
  isInAtList?: unknown
  text?: { content?: unknown }
  createAt?: unknown
}

/** Translate one robot callback (`data` already parsed) into a provider-neutral message, or null when irrelevant. */
export function translateDingTalkMessage(installationId: ChannelInstallationId, data: unknown): ChannelInboundMessage | null {
  const m = data as DingTalkRobotMessage | null
  if (m === null || typeof m !== 'object' || m.msgtype !== 'text' || typeof m.msgId !== 'string') return null
  const isDirect = m.conversationType === '1'
  const sender = typeof m.senderStaffId === 'string' && m.senderStaffId !== '' ? m.senderStaffId : undefined
  if (sender === undefined) return null
  const group = typeof m.conversationId === 'string' ? m.conversationId : undefined
  if (!isDirect && group === undefined) return null
  const created = Number(m.createAt)
  return {
    installationId,
    conversationKey: isDirect ? `user:${sender}` : `group:${group ?? ''}`,
    externalMessageId: m.msgId,
    externalUserId: sender,
    isDirect,
    // Group robots only receive @-messages; `isInAtList` confirms it when present.
    mentionedBot: !isDirect && m.isInAtList !== false,
    text: (typeof m.text?.content === 'string' ? m.text.content : '').trim(),
    receivedAt: new Date(Number.isFinite(created) && created > 0 ? created : Date.now()).toISOString(),
  }
}

/** DingTalk Stream-mode transport. */
export class DingTalkChannelProvider implements TeamChannelProvider {
  readonly kind = 'dingtalk' as const
  private readonly fetch: ChannelFetch
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>()

  constructor(private readonly options: DingTalkProviderOptions) {
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init))
  }

  async start(
    installation: ChannelInstallation, onMessage: (message: ChannelInboundMessage) => Promise<void>, signal: AbortSignal,
  ): Promise<void> {
    this.tokens.delete(installation.id)
    const api = baseUrl(installation, DEFAULT_API)
    const clientId = requireSetting(installation, 'clientId')
    const { logger } = this.options
    await runReconnectingSocket({
      label: `dingtalk:${installation.id}`,
      signal,
      ...(this.options.socketFactory === undefined ? {} : { socketFactory: this.options.socketFactory }),
      ...(logger === undefined ? {} : { logger }),
      ...(this.options.reconnectDelayMs === undefined ? {} : { reconnectDelayMs: this.options.reconnectDelayMs }),
      open: async (s) => {
        const opened = await requestJson<{ endpoint?: string; ticket?: string }>(this.fetch, `${api}/v1.0/gateway/connections/open`, {
          body: {
            clientId, clientSecret: await this.options.secret(installation, 'clientSecret'),
            subscriptions: [{ type: 'CALLBACK', topic: ROBOT_TOPIC }], ua: 'dsh-team-channels/1',
          },
          signal: s,
        })
        if (opened.endpoint === undefined || opened.ticket === undefined) throw new ChannelHttpError(0, 'dingtalk: gateway returned no endpoint')
        return `${opened.endpoint}?ticket=${encodeURIComponent(opened.ticket)}`
      },
      session: (socket, controls) => ({
        onMessage: (data) => {
          const frame = JSON.parse(frameText(data)) as DingTalkStreamFrame
          const topic = frame.headers.topic
          if (frame.type === 'SYSTEM') {
            if (topic === 'ping') socket.send(JSON.stringify({ code: 200, headers: frame.headers, message: 'OK', data: frame.data }))
            else if (topic === 'disconnect') controls.reconnect('disconnect')
            return
          }
          socket.send(JSON.stringify({
            code: 200, headers: { contentType: 'application/json', messageId: frame.headers.messageId ?? '' }, message: 'OK',
            data: JSON.stringify({ response: null }),
          }))
          if (frame.type !== 'CALLBACK' || topic !== ROBOT_TOPIC) return
          const message = translateDingTalkMessage(installation.id, JSON.parse(frame.data))
          if (message === null || (!message.isDirect && !message.mentionedBot)) return
          onMessage(message).catch((error: unknown) => logger?.warn('dingtalk: inbound handling failed: %s', String(error)))
        },
      }),
    })
  }

  async send(installation: ChannelInstallation, conversationKey: string, text: string, signal: AbortSignal): Promise<void> {
    const api = baseUrl(installation, DEFAULT_API)
    const robotCode = installation.settings.robotCode ?? requireSetting(installation, 'clientId')
    const separator = conversationKey.indexOf(':')
    const scope = conversationKey.slice(0, separator)
    const target = conversationKey.slice(separator + 1)
    if (separator < 0 || (scope !== 'user' && scope !== 'group')) throw new Error(`dingtalk: malformed conversation key ${conversationKey}`)
    for (const chunk of chunkText(text, MAX_MESSAGE_CHARS)) {
      const msgParam = JSON.stringify({ content: chunk })
      const token = await this.accessToken(installation, signal)
      const headers = { 'x-acs-dingtalk-access-token': token }
      if (scope === 'user') {
        await requestJson(this.fetch, `${api}/v1.0/robot/oToMessages/batchSend`, { headers, body: { robotCode, userIds: [target], msgKey: 'sampleText', msgParam }, signal })
      } else {
        await requestJson(this.fetch, `${api}/v1.0/robot/groupMessages/send`, { headers, body: { robotCode, openConversationId: target, msgKey: 'sampleText', msgParam }, signal })
      }
    }
  }

  private async accessToken(installation: ChannelInstallation, signal: AbortSignal): Promise<string> {
    const cached = this.tokens.get(installation.id)
    if (cached !== undefined && cached.expiresAt > Date.now()) return cached.token
    let result: { accessToken?: string; expireIn?: number }
    try {
      result = await requestJson(this.fetch, `${baseUrl(installation, DEFAULT_API)}/v1.0/oauth2/accessToken`, {
        body: { appKey: requireSetting(installation, 'clientId'), appSecret: await this.options.secret(installation, 'clientSecret') }, signal,
      })
    } catch (error) {
      // DingTalk answers bad app credentials with HTTP 400.
      if (error instanceof ChannelHttpError && error.status === 400) throw new ChannelFatalError('dingtalk: invalid app credentials')
      throw error
    }
    if (result.accessToken === undefined) throw new ChannelFatalError('dingtalk: no access token returned')
    const expiresAt = Date.now() + Math.max(0, (result.expireIn ?? 7200) - 120) * 1000
    this.tokens.set(installation.id, { token: result.accessToken, expiresAt })
    return result.accessToken
  }
}

/** Register the DingTalk provider on `ctx.teamChannels`; secrets resolve through `ctx.credentials`. */
export function apply(ctx: Context): void {
  const provider = new DingTalkChannelProvider({ secret: createSecretResolver(() => ctx.credentials), logger: ctx.logger })
  ctx.effect(() => ctx.teamChannels.registerProvider(provider), 'team-channel-dingtalk.register')
}
