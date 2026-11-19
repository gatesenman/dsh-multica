/** Static tables of the settings page: roles, Git host defaults, and the per-provider IM channel fields. */
import type { ChannelProviderKind, VcsProviderKind, WorkspaceRole } from '@deepseek-ai/dsh-client-ui-team-client/client'

export const ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'member']

/** Whether `actor` may change `target`'s role to `next` (owners are only touched by owners). */
export function canSetRole(actor: WorkspaceRole | undefined, target: WorkspaceRole, next: WorkspaceRole): boolean {
  if (actor !== 'owner' && actor !== 'admin') return false
  return actor === 'owner' || (target !== 'owner' && next !== 'owner')
}

export const FALLBACK_VCS_PROVIDERS: readonly VcsProviderKind[] = ['github', 'gitlab', 'gitea']

/** Default API base URL per Git host kind; self-hosted kinds have none. */
export const VCS_DEFAULT_BASE: Readonly<Record<string, string>> = {
  github: 'https://api.github.com',
  gitlab: 'https://gitlab.com/api/v4',
}

export const VCS_TOGGLES = ['autoLinkPrs', 'showPrSidebar', 'mirrorCiAndMergeability', 'coAuthoredBy'] as const

export const MERGED_STATUSES = ['done', 'in_review', 'cancelled'] as const

/** One field of a channel install form: a non-secret setting or a secret (stored as a credential). */
export interface ChannelField {
  readonly key: string
  readonly kind: 'setting' | 'secret'
  readonly optional?: boolean
}

/** What each IM provider needs to install a bot (mirrors the team-channel-* provider packages). */
export const CHANNEL_FIELDS: Readonly<Record<ChannelProviderKind, readonly ChannelField[]>> = {
  slack: [{ key: 'botToken', kind: 'secret' }, { key: 'appToken', kind: 'secret' }],
  lark: [{ key: 'appId', kind: 'setting' }, { key: 'appSecret', kind: 'secret' }],
  dingtalk: [{ key: 'clientId', kind: 'setting' }, { key: 'clientSecret', kind: 'secret' }],
  wecom: [{ key: 'botId', kind: 'setting' }, { key: 'secret', kind: 'secret' }],
  telegram: [
    { key: 'botToken', kind: 'secret' },
    { key: 'webhookUrl', kind: 'setting', optional: true },
    { key: 'webhookSecret', kind: 'secret', optional: true },
  ],
}

export function channelFields(provider: ChannelProviderKind): readonly ChannelField[] {
  return CHANNEL_FIELDS[provider] ?? []
}

/** Compact, zone-explicit timestamp for settings rows (`2026-10-10 02:31 UTC`). */
export function formatAt(iso: string): string {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? iso : `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}
