/** IM channel integrations (Slack, Feishu/Lark, DingTalk, WeCom, Telegram) and agent chat. */
import { z } from 'zod'
import { Actor } from './workspace.ts'
import { AgentId, ChannelInstallationId, ChatSessionId, ProjectId, UserId, WorkspaceId } from './ids.ts'

export const ChannelProviderKind = z.enum(['slack', 'lark', 'dingtalk', 'wecom', 'telegram'])
export type ChannelProviderKind = z.infer<typeof ChannelProviderKind>

/** One bot ⇄ one agent. Several agents on one platform = several installations. */
export const ChannelInstallation = z.object({
  id: ChannelInstallationId,
  workspaceId: WorkspaceId,
  provider: ChannelProviderKind,
  agentId: AgentId,
  /** Credential reference names (bot token, app secret, signing secret, ...). */
  credentialRefs: z.record(z.string(), z.string()),
  /** Provider-specific non-secret settings (app id, bot id, region). */
  settings: z.record(z.string(), z.string()).default({}),
  enabled: z.boolean().default(true),
  createdBy: UserId,
  createdAt: z.iso.datetime(),
})
export type ChannelInstallation = z.infer<typeof ChannelInstallation>

/** One external IM account bound to a workspace member on an installation. */
export const ChannelBinding = z.object({
  installationId: ChannelInstallationId,
  externalUserId: z.string().min(1),
  userId: UserId,
  boundAt: z.iso.datetime(),
})
export type ChannelBinding = z.infer<typeof ChannelBinding>

/** A private, issue-less conversation with one agent. Each message triggers one run. */
export const ChatSession = z.object({
  id: ChatSessionId,
  workspaceId: WorkspaceId,
  agentId: AgentId,
  ownerId: UserId,
  title: z.string().max(256).default(''),
  projectId: ProjectId.nullable().default(null),
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  /** Messages before this index are hidden from the agent (`/clear`). */
  contextStartIndex: z.number().int().nonnegative().default(0),
  /** External conversation this chat is bound to, if any. */
  channelBinding: z.object({
    installationId: ChannelInstallationId,
    /** Provider conversation key: chat id, channel+thread ts, forum topic, ... */
    conversationKey: z.string().min(1),
  }).nullable().default(null),
  createdAt: z.iso.datetime(),
})
export type ChatSession = z.infer<typeof ChatSession>

export const ChatMessage = z.object({
  id: z.string().min(1),
  chatSessionId: ChatSessionId,
  index: z.number().int().nonnegative(),
  author: Actor,
  text: z.string().max(256_000),
  attachmentIds: z.array(z.string()).default([]),
  runId: z.string().nullable().default(null),
  at: z.iso.datetime(),
})
export type ChatMessage = z.infer<typeof ChatMessage>

/** Provider-neutral inbound message after signature verification and bot-mention filtering. */
export interface ChannelInboundMessage {
  readonly installationId: ChannelInstallationId
  readonly conversationKey: string
  readonly externalMessageId: string
  readonly externalUserId: string
  readonly isDirect: boolean
  readonly mentionedBot: boolean
  readonly text: string
  readonly receivedAt: string
}

/** Recognized in-chat commands. */
export type ChannelCommand =
  | { readonly kind: 'issue'; readonly text: string }
  | { readonly kind: 'new'; readonly text: string }
  | { readonly kind: 'clear'; readonly text: string }
  | { readonly kind: 'message'; readonly text: string }

/** Parse `/issue`, `/new`, `/clear`; anything else is a normal message. */
export function parseChannelCommand(text: string): ChannelCommand {
  const m = /^\s*\/(issue|new|clear)(?:\s+([\s\S]*))?$/.exec(text)
  if (m === null) return { kind: 'message', text }
  return { kind: m[1] as 'issue' | 'new' | 'clear', text: (m[2] ?? '').trim() }
}
