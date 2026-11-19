/**
 * The `team_board` storage domain: issues (with CAS revision), per-workspace
 * counters, projects, labels, comments, activity, subscriptions, and inbox.
 * @module @deepseek-ai/dsh-team-board/src/spec
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { ActivityEntry, Comment, InboxItem, InboxReason, Issue, Label, Project } from '@deepseek-ai/dsh-team-contracts'
import type { StoredInboxItem, StoredIssue, SubscriptionReason } from './types.ts'

export const storedIssue = Issue.extend({ revision: z.number().int().nonnegative() })
export const storedInboxItem = InboxItem.extend({ reasons: z.array(InboxReason).min(1), mergedCount: z.number().int().positive() })
export const subscriptionRecord = z.object({
  issueId: z.string(),
  userId: z.string(),
  workspaceId: z.string(),
  subscribed: z.boolean(),
  reason: z.enum(['creator', 'assignee', 'commenter', 'mentioned', 'manual']),
  at: z.iso.datetime(),
})
export type SubscriptionRecord = Omit<z.infer<typeof subscriptionRecord>, 'reason'> & { reason: SubscriptionReason }
export const counterRecord = z.object({ last: z.number().int().nonnegative() })

export const boardDomainSpec = defineDomain({
  name: 'team_board',
  version: 1,
  tables: {
    issues: domainTable<string, StoredIssue>(storedIssue as z.ZodType<StoredIssue>),
    counters: domainTable<string, z.infer<typeof counterRecord>>(counterRecord),
    projects: domainTable<string, Project>(Project),
    labels: domainTable<string, Label>(Label),
    comments: domainTable<string, Comment>(Comment),
    activity: domainTable<string, ActivityEntry>(ActivityEntry),
    subscriptions: domainTable<string, SubscriptionRecord>(subscriptionRecord as z.ZodType<SubscriptionRecord>),
    inbox: domainTable<string, StoredInboxItem>(storedInboxItem as z.ZodType<StoredInboxItem>),
  },
})

/**
 * Subscription table key.
 * @param issueId - Issue id.
 * @param userId - Member id.
 * @returns composite key.
 */
export function subscriptionKey(issueId: string, userId: string): string {
  return `${issueId}/${userId}`
}
