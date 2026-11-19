/**
 * Type-only surface shared by `team-channels` and the `team-channel-*`
 * providers: the webhook-provider narrowing of the contract `TeamChannelProvider` and the minimal WebSocket shape the transports use.
 * No runtime code lives here.
 * @module @deepseek-ai/dsh-team-channels/types
 */
import type { ChannelInstallation, TeamChannelProvider } from '@deepseek-ai/dsh-team-contracts'

export type { ChannelWebhookRequest, ChannelWebhookResponse } from '@deepseek-ai/dsh-team-contracts'

/**
 * A provider that also accepts pushed HTTP deliveries (Telegram webhook mode).
 * `handleWebhook` is an optional member of the contract `TeamChannelProvider` (v2); this narrows it to required.
 */
export type TeamChannelWebhookProvider = TeamChannelProvider & Required<Pick<TeamChannelProvider, 'handleWebhook'>>

/** Resolves one named secret of an installation (`credentialRefs[name]`) to its current value. */
export type ChannelSecretResolver = (installation: ChannelInstallation, name: string) => Promise<string>

/** Subset of the WHATWG `WebSocket` the transports use (Node ≥ 22 global, or a test double). */
export interface ChannelSocket {
  readonly readyState: number
  binaryType: string
  send(data: string | ArrayBufferLike | Uint8Array): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void
}

/** Constructor shape of {@link ChannelSocket}. */
export type ChannelSocketFactory = new (url: string) => ChannelSocket

/** `fetch` signature the providers depend on (injectable for tests). */
export type ChannelFetch = (input: string, init?: RequestInit) => Promise<Response>
