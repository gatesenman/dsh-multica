/** Durable `team_channels` storage-domain declaration: installations, user bindings, conversation routing, binding codes. */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { ChannelInstallation } from '@deepseek-ai/dsh-team-contracts'
import { z } from 'zod'

/** Stored installation plus the bookkeeping the service owns. */
export const InstallationRecord = z.object({
  installation: ChannelInstallation,
  /** Hash of provider + bot identity; enforces one bot ⇄ one agent across workspaces. */
  fingerprint: z.string().min(1),
  /** Credential refs this service wrote at install time and removes at uninstall. */
  managedRefs: z.array(z.string()).default([]),
})
export type InstallationRecord = z.infer<typeof InstallationRecord>

/** External platform user → workspace user. Key: hash(installationId, externalUserId). */
export const UserBindingRecord = z.object({
  installationId: z.string().min(1),
  externalUserId: z.string().min(1),
  userId: z.string().min(1),
  boundAt: z.iso.datetime(),
})
export type UserBindingRecord = z.infer<typeof UserBindingRecord>

/** (installation, conversation, user) → current chat. Key: hash of the triple. */
export const ConversationRecord = z.object({
  installationId: z.string().min(1),
  conversationKey: z.string().min(1),
  userId: z.string().min(1),
  chatSessionId: z.string().min(1),
  updatedAt: z.iso.datetime(),
})
export type ConversationRecord = z.infer<typeof ConversationRecord>

/** Chat → where its agent replies go. Key: hash(chatSessionId). */
export const ChatRouteRecord = z.object({
  chatSessionId: z.string().min(1),
  installationId: z.string().min(1),
  conversationKey: z.string().min(1),
})
export type ChatRouteRecord = z.infer<typeof ChatRouteRecord>

/** Pending one-time account-binding code. Key: hash(code); the code itself is never stored. */
export const BindingCodeRecord = z.object({
  installationId: z.string().min(1),
  externalUserId: z.string().min(1),
  expiresAt: z.iso.datetime(),
})
export type BindingCodeRecord = z.infer<typeof BindingCodeRecord>

export const teamChannelsDomain = defineDomain({
  name: 'team_channels',
  version: 1,
  tables: {
    installations: domainTable<string, InstallationRecord>(InstallationRecord),
    users: domainTable<string, UserBindingRecord>(UserBindingRecord),
    conversations: domainTable<string, ConversationRecord>(ConversationRecord),
    chats: domainTable<string, ChatRouteRecord>(ChatRouteRecord),
    binding_codes: domainTable<string, BindingCodeRecord>(BindingCodeRecord),
  },
})
