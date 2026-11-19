/**
 * Storage-level types of team-board. The operations it offers beyond the
 * original Phase 1 contract (CAS writes, moves, labels, progress, ...) are now
 * part of `TeamBoardService` in `@deepseek-ai/dsh-team-contracts` (v2).
 * @module @deepseek-ai/dsh-team-board/src/types
 */

import type { InboxItem, InboxReason, Issue, TeamBoardService } from '@deepseek-ai/dsh-team-contracts'

export type { IssueMove, IssueWriteOptions, ProjectProgress } from '@deepseek-ai/dsh-team-contracts'

/** An issue as stored: the contract record plus its CAS revision. */
export type StoredIssue = Issue & { readonly revision: number }

/** An inbox item as stored: merged reasons and merge count ride along. */
export type StoredInboxItem = InboxItem & { readonly reasons: readonly InboxReason[]; readonly mergedCount: number }

/** Why a member follows an issue. */
export type SubscriptionReason = 'creator' | 'assignee' | 'commenter' | 'mentioned' | 'manual'

/**
 * Operations team-board offered beyond the Phase 1 contract.
 * @deprecated Merged into `TeamBoardService` (contracts v2); kept as an alias for existing imports.
 */
export type TeamBoardExtension = Pick<TeamBoardService,
  'moveIssue' | 'listSubIssues' | 'createLabel' | 'deleteLabel' | 'projectProgress' | 'subscribers' | 'getComment' | 'issueKey'>
