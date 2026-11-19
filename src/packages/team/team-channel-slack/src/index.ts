/**
 * Slack provider for `ctx.teamChannels` over Socket Mode: the app-level token
 * (`appToken`, `xapp-…`) opens a WebSocket via `apps.connections.open`; every
 * envelope is acknowledged immediately; DMs (`message` in an `im` channel) and
 * channel mentions (`app_mention`) become inbound messages. Replies go out
 * through `chat.postMessage` with the bot token (`botToken`, `xoxb-…`), into
 * the originating thread.
 *
 * Conversation keys: `<channel>` for a top-level DM, `<channel>/T:<thread_ts>`
 * for a DM thread or a channel thread (a channel mention starts a thread on
 * the mentioning message).
 * @module @deepseek-ai/dsh-team-channel-slack
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import {
  ChannelFatalError, ChannelHttpError, baseUrl, chunkText, createSecretResolver, frameText, requestJson, runReconnectingSocket,
} from '@deepseek-ai/dsh-team-channels'
import type { ChannelFetch, ChannelLogger, ChannelSecretResolver, ChannelSocketFactory } from '@deepseek-ai/dsh-team-channels'
import type {} from '@deepseek-ai/dsh-team-contracts'
import type { ChannelInboundMessage, ChannelInstallation, ChannelInstallationId, TeamChannelProvider } from '@deepseek-ai/dsh-team-contracts'

export const name = 'team-channel-slack'
export const inject = ['teamChannels', 'credentials']

const DEFAULT_API = 'https://slack.com/api'
/** Slack accepts 40k characters but truncates display around 4k; keep messages readable. */
const MAX_MESSAGE_CHARS = 3900
const FATAL_ERRORS = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'missing_scope', 'not_allowed_token_type'])

/** Dependencies of {@link SlackChannelProvider}; everything but `secret` defaults to the platform globals. */
export interface SlackProviderOptions {
  readonly secret: ChannelSecretResolver
  readonly fetch?: ChannelFetch
  readonly socketFactory?: ChannelSocketFactory
  readonly logger?: ChannelLogger
  readonly reconnectDelayMs?: number
}

/** Split a conversation key into channel and optional thread timestamp. */
export function parseSlackConversationKey(key: string): { channel: string; threadTs?: string } {
  const index = key.indexOf('/T:')
  return index < 0 ? { channel: key } : { channel: key.slice(0, index), threadTs: key.slice(index + 3) }
}

/**
 * Translate one Events API payload into a provider-neutral message, or null when it is not addressed to the bot
 * (other bots, edits, joins, channel chatter without a mention).
 */
export function translateSlackEvent(
  installationId: ChannelInstallationId, payload: unknown, botUserId: string,
): ChannelInboundMessage | null {
  const event = (payload as { event?: Record<string, unknown> | null } | null)?.event
  if (event === undefined || event === null || typeof event !== 'object') return null
  const user = typeof event.user === 'string' ? event.user : undefined
  const channel = typeof event.channel === 'string' ? event.channel : undefined
  const ts = typeof event.ts === 'string' ? event.ts : undefined
  if (user === undefined || channel === undefined || ts === undefined) return null
  if (event.bot_id !== undefined || user === botUserId) return null
  if (event.subtype !== undefined && event.subtype !== 'file_share' && event.subtype !== 'thread_broadcast') return null
  const raw = typeof event.text === 'string' ? event.text : ''
  const mention = `<@${botUserId}>`
  const threadTs = typeof event.thread_ts === 'string' ? event.thread_ts : undefined
  let conversationKey: string
  let isDirect: boolean
  if (event.type === 'message' && event.channel_type === 'im') {
    conversationKey = threadTs === undefined ? channel : `${channel}/T:${threadTs}`
    isDirect = true
  } else if (event.type === 'app_mention' && event.channel_type !== 'im') {
    conversationKey = `${channel}/T:${threadTs ?? ts}`
    isDirect = false
  } else {
    return null
  }
  const mentionedBot = !isDirect || raw.includes(mention)
  const text = raw.split(mention).join(' ').replace(/[ \t]{2,}/g, ' ').trim()
  const eventTs = Number(event.event_ts ?? ts)
  return {
    installationId,
    conversationKey,
    externalMessageId: `${channel}:${ts}`,
    externalUserId: user,
    isDirect,
    mentionedBot,
    text,
    receivedAt: new Date(Number.isFinite(eventTs) ? eventTs * 1000 : Date.now()).toISOString(),
  }
}

/** Slack Socket Mode transport. */
export class SlackChannelProvider implements TeamChannelProvider {
  readonly kind = 'slack' as const
  private readonly fetch: ChannelFetch

  constructor(private readonly options: SlackProviderOptions) {
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init))
  }

  async start(
    installation: ChannelInstallation, onMessage: (message: ChannelInboundMessage) => Promise<void>, signal: AbortSignal,
  ): Promise<void> {
    const api = baseUrl(installation, DEFAULT_API)
    const auth = await this.call<{ user_id: string }>(api, 'auth.test', await this.options.secret(installation, 'botToken'), {}, signal)
    const botUserId = auth.user_id
    const { logger } = this.options
    await runReconnectingSocket({
      label: `slack:${installation.id}`,
      signal,
      ...(this.options.socketFactory === undefined ? {} : { socketFactory: this.options.socketFactory }),
      ...(logger === undefined ? {} : { logger }),
      ...(this.options.reconnectDelayMs === undefined ? {} : { reconnectDelayMs: this.options.reconnectDelayMs }),
      open: async (s) => {
        const opened = await this.call<{ url: string }>(api, 'apps.connections.open', await this.options.secret(installation, 'appToken'), {}, s)
        return opened.url
      },
      session: (socket, controls) => ({
        onMessage: (data) => {
          const frame = JSON.parse(frameText(data)) as { type?: string; envelope_id?: string; reason?: string; payload?: unknown }
          if (typeof frame.envelope_id === 'string') socket.send(JSON.stringify({ envelope_id: frame.envelope_id }))
          if (frame.type === 'disconnect') {
            controls.reconnect(frame.reason ?? 'disconnect')
            return
          }
          if (frame.type !== 'events_api') return
          const message = translateSlackEvent(installation.id, frame.payload, botUserId)
          if (message === null) return
          onMessage(message).catch((error: unknown) => logger?.warn('slack: inbound handling failed: %s', String(error)))
        },
      }),
    })
  }

  async send(installation: ChannelInstallation, conversationKey: string, text: string, signal: AbortSignal): Promise<void> {
    const api = baseUrl(installation, DEFAULT_API)
    const token = await this.options.secret(installation, 'botToken')
    const { channel, threadTs } = parseSlackConversationKey(conversationKey)
    for (const chunk of chunkText(text, MAX_MESSAGE_CHARS)) {
      await this.call(api, 'chat.postMessage', token, { channel, text: chunk, ...(threadTs === undefined ? {} : { thread_ts: threadTs }) }, signal)
    }
  }

  /** One Web API call; Slack reports failures as `{ ok: false, error }` with HTTP 200. */
  private async call<T>(api: string, method: string, token: string, body: Record<string, unknown>, signal: AbortSignal): Promise<T> {
    const result = await requestJson<{ ok: boolean; error?: string } & T>(this.fetch, `${api}/${method}`, {
      headers: { authorization: `Bearer ${token}` }, body, signal,
    })
    if (!result.ok) {
      const error = result.error ?? 'unknown_error'
      if (FATAL_ERRORS.has(error)) throw new ChannelFatalError(`slack ${method}: ${error}`)
      throw new ChannelHttpError(0, `slack ${method}: ${error}`)
    }
    return result
  }
}

/** Register the Slack provider on `ctx.teamChannels`; secrets resolve through `ctx.credentials`. */
export function apply(ctx: Context): void {
  const provider = new SlackChannelProvider({ secret: createSecretResolver(() => ctx.credentials), logger: ctx.logger })
  ctx.effect(() => ctx.teamChannels.registerProvider(provider), 'team-channel-slack.register')
}
