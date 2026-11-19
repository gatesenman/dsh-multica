/**
 * WeCom (企业微信) smart-bot provider for `ctx.teamChannels` over the bot long
 * connection: the client opens the WebSocket (`settings.wsUrl`, default
 * `wss://openws.work.weixin.qq.com`), subscribes with `settings.botId` and the
 * `secret` credential (`aibot_subscribe`), pings every 30 s, and receives
 * `aibot_msg_callback` frames. Single chats are DMs; group messages reach a
 * smart bot only when it is @-mentioned. Replies are proactive
 * `aibot_send_msg` markdown frames over the same live connection, matched to
 * their acknowledgement by `req_id`.
 *
 * Conversation keys: `single:<userid>` and `group:<chatid>` (WeCom has no
 * threads; isolation is per chat).
 * @module @deepseek-ai/dsh-team-channel-wecom
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import {
  ChannelFatalError, ChannelHttpError, chunkText, createSecretResolver, frameText, requireSetting, runReconnectingSocket,
} from '@deepseek-ai/dsh-team-channels'
import type { ChannelLogger, ChannelSecretResolver, ChannelSocket, ChannelSocketFactory } from '@deepseek-ai/dsh-team-channels'
import type {} from '@deepseek-ai/dsh-team-contracts'
import type { ChannelInboundMessage, ChannelInstallation, ChannelInstallationId, TeamChannelProvider } from '@deepseek-ai/dsh-team-contracts'

export const name = 'team-channel-wecom'
export const inject = ['teamChannels', 'credentials']

const DEFAULT_WS = 'wss://openws.work.weixin.qq.com'
/** Markdown content is capped at 4096 UTF-8 bytes; 1000 code points can never exceed it. */
const MAX_MESSAGE_CHARS = 1000

/** Dependencies of {@link WeComChannelProvider}. */
export interface WeComProviderOptions {
  readonly secret: ChannelSecretResolver
  readonly socketFactory?: ChannelSocketFactory
  readonly logger?: ChannelLogger
  readonly reconnectDelayMs?: number
  /** Heartbeat period; default 30 s. */
  readonly heartbeatMs?: number
  /** How long a send waits for its acknowledgement; default 10 s. */
  readonly ackTimeoutMs?: number
}

interface WeComFrame {
  cmd?: string
  headers?: { req_id?: string }
  body?: { event?: { eventtype?: unknown } }
  errcode?: number
  errmsg?: string
}

interface LiveConnection {
  readonly socket: ChannelSocket
  readonly pending: Map<string, { resolve(): void; reject(error: Error): void }>
}

/** The fields of an `aibot_msg_callback` body the translation reads. */
interface WeComMessageBody {
  msgtype?: unknown
  msgid?: unknown
  chattype?: unknown
  chatid?: unknown
  from?: { userid?: unknown }
  text?: { content?: unknown }
}

/** Translate one `aibot_msg_callback` body into a provider-neutral message, or null when irrelevant. */
export function translateWeComMessage(
  installationId: ChannelInstallationId, body: unknown, botName?: string,
): ChannelInboundMessage | null {
  const b = body as WeComMessageBody | null
  if (b === null || typeof b !== 'object' || b.msgtype !== 'text' || typeof b.msgid !== 'string') return null
  const user = b.from?.userid
  if (typeof user !== 'string' || user === '') return null
  const isDirect = b.chattype !== 'group'
  const group = typeof b.chatid === 'string' ? b.chatid : undefined
  if (!isDirect && group === undefined) return null
  let text = typeof b.text?.content === 'string' ? b.text.content : ''
  if (!isDirect) {
    text = botName === undefined || botName === '' ? text.replace(/^\s*@\S+\s*/, '') : text.split(`@${botName}`).join(' ')
  }
  return {
    installationId,
    conversationKey: isDirect ? `single:${user}` : `group:${group ?? ''}`,
    externalMessageId: b.msgid,
    externalUserId: user,
    isDirect,
    mentionedBot: !isDirect,
    text: text.replace(/[ \t]{2,}/g, ' ').trim(),
    receivedAt: new Date().toISOString(),
  }
}

/** WeCom smart-bot long-connection transport. */
export class WeComChannelProvider implements TeamChannelProvider {
  readonly kind = 'wecom' as const
  private readonly live = new Map<string, LiveConnection>()

  constructor(private readonly options: WeComProviderOptions) {}

  async start(
    installation: ChannelInstallation, onMessage: (message: ChannelInboundMessage) => Promise<void>, signal: AbortSignal,
  ): Promise<void> {
    const botId = requireSetting(installation, 'botId')
    const url = installation.settings.wsUrl ?? DEFAULT_WS
    const { logger } = this.options
    let secret = ''
    try {
      await runReconnectingSocket({
        label: `wecom:${installation.id}`,
        signal,
        ...(this.options.socketFactory === undefined ? {} : { socketFactory: this.options.socketFactory }),
        ...(logger === undefined ? {} : { logger }),
        ...(this.options.reconnectDelayMs === undefined ? {} : { reconnectDelayMs: this.options.reconnectDelayMs }),
        open: async () => {
          secret = await this.options.secret(installation, 'secret')
          return url
        },
        session: (socket, controls) => {
          const connection: LiveConnection = { socket, pending: new Map() }
          const subscribeId = randomUUID()
          return {
            heartbeatMs: this.options.heartbeatMs ?? 30_000,
            heartbeat: () => {
              socket.send(JSON.stringify({ cmd: 'ping', headers: { req_id: randomUUID() } }))
            },
            onOpen: () => {
              socket.send(JSON.stringify({ cmd: 'aibot_subscribe', headers: { req_id: subscribeId }, body: { bot_id: botId, secret } }))
            },
            onClose: () => {
              if (this.live.get(installation.id) === connection) this.live.delete(installation.id)
              for (const waiter of connection.pending.values()) waiter.reject(new ChannelHttpError(0, 'wecom: connection closed'))
              connection.pending.clear()
            },
            onMessage: (data) => {
              const frame = JSON.parse(frameText(data)) as WeComFrame
              const reqId = frame.headers?.req_id
              if (frame.cmd === undefined && reqId !== undefined) {
                if (reqId === subscribeId) {
                  if (frame.errcode !== 0) throw new ChannelFatalError(`wecom subscribe: ${frame.errcode} ${frame.errmsg ?? ''}`)
                  this.live.set(installation.id, connection)
                  return
                }
                const waiter = connection.pending.get(reqId)
                if (waiter === undefined) return
                connection.pending.delete(reqId)
                if (frame.errcode === 0 || frame.errcode === undefined) waiter.resolve()
                else waiter.reject(new ChannelHttpError(0, `wecom send: ${frame.errcode} ${frame.errmsg ?? ''}`))
                return
              }
              if (frame.cmd === 'aibot_event_callback' && frame.body?.event?.eventtype === 'disconnected_event') {
                controls.reconnect('disconnected_event')
                return
              }
              if (frame.cmd !== 'aibot_msg_callback') return
              const message = translateWeComMessage(installation.id, frame.body, installation.settings.botName)
              if (message === null) return
              onMessage(message).catch((error: unknown) => logger?.warn('wecom: inbound handling failed: %s', String(error)))
            },
          }
        },
      })
    } finally {
      this.live.delete(installation.id)
    }
  }

  async send(installation: ChannelInstallation, conversationKey: string, text: string, signal: AbortSignal): Promise<void> {
    const separator = conversationKey.indexOf(':')
    const scope = conversationKey.slice(0, separator)
    const chatid = conversationKey.slice(separator + 1)
    if (separator < 0 || (scope !== 'single' && scope !== 'group')) throw new Error(`wecom: malformed conversation key ${conversationKey}`)
    for (const chunk of chunkText(text, MAX_MESSAGE_CHARS)) {
      const connection = this.live.get(installation.id)
      if (connection === undefined) throw new ChannelHttpError(0, 'wecom: bot is not connected')
      const reqId = randomUUID()
      const acked = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          connection.pending.delete(reqId)
          reject(new ChannelHttpError(0, 'wecom send: acknowledgement timed out'))
        }, this.options.ackTimeoutMs ?? 10_000)
        const onAbort = (): void => {
          clearTimeout(timer)
          connection.pending.delete(reqId)
          reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        connection.pending.set(reqId, {
          resolve: () => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); resolve() },
          reject: (error) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); reject(error) },
        })
      })
      connection.socket.send(JSON.stringify({ cmd: 'aibot_send_msg', headers: { req_id: reqId }, body: { chatid, msgtype: 'markdown', markdown: { content: chunk } } }))
      await acked
    }
  }
}

/** Register the WeCom provider on `ctx.teamChannels`; secrets resolve through `ctx.credentials`. */
export function apply(ctx: Context): void {
  const provider = new WeComChannelProvider({ secret: createSecretResolver(() => ctx.credentials), logger: ctx.logger })
  ctx.effect(() => ctx.teamChannels.registerProvider(provider), 'team-channel-wecom.register')
}
