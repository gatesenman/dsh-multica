/** Pure helpers of the inbox page: merge items per issue, filter, and relative time. */
import type { InboxItem, InboxReason, Issue } from '@deepseek-ai/dsh-client-ui-team-client/client'

export const REASONS = [
  'assigned', 'unassigned', 'comment', 'mention', 'status', 'priority_or_dates', 'reaction',
  'agent_run_failed', 'quick_create_result', 'autopilot_issue_created', 'autopilot_paused',
] as const satisfies readonly InboxReason[]

/** All inbox items of one issue (or one issue-less item), newest first. */
export interface InboxGroup {
  readonly key: string
  readonly issueId: string | null
  readonly issue: Issue | undefined
  readonly items: readonly InboxItem[]
  readonly latest: InboxItem
  readonly unread: number
  readonly reasons: readonly InboxReason[]
}

export interface InboxFilter {
  readonly unreadOnly: boolean
  readonly reason: InboxReason | null
  readonly text: string
}

/**
 * Merge items per issue, newest group first. Filters select items; a group is shown when any of its items matches,
 * and then lists the matching items only.
 */
export function groupInbox(items: readonly InboxItem[], issues: readonly Issue[], filter: InboxFilter): readonly InboxGroup[] {
  const q = filter.text.trim().toLowerCase()
  const byId = new Map(issues.map(i => [i.id, i]))
  const groups = new Map<string, InboxItem[]>()
  for (const item of items) {
    if (filter.unreadOnly && item.read) continue
    if (filter.reason !== null && item.reason !== filter.reason) continue
    const issue = item.issueId === null ? undefined : byId.get(item.issueId)
    if (q !== '' && !item.summary.toLowerCase().includes(q) && !(issue?.title.toLowerCase().includes(q) ?? false)) continue
    const key = item.issueId ?? `item:${item.id}`
    groups.set(key, [...groups.get(key) ?? [], item])
  }
  const merged: InboxGroup[] = []
  for (const [key, list] of groups) {
    const sorted = list.toSorted((a, b) => b.at.localeCompare(a.at))
    const [latest] = sorted
    /* v8 ignore next -- a group is only created together with its first item */
    if (latest === undefined) continue
    merged.push({
      key, issueId: latest.issueId, issue: latest.issueId === null ? undefined : byId.get(latest.issueId), items: sorted, latest,
      unread: sorted.filter(i => !i.read).length, reasons: [...new Set(sorted.map(i => i.reason))],
    })
  }
  return merged.toSorted((a, b) => b.latest.at.localeCompare(a.latest.at))
}

export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - Date.parse(iso)) / 1000)
  if (!Number.isFinite(seconds)) return ''
  if (seconds < 60) return `${Math.max(seconds, 0)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}
