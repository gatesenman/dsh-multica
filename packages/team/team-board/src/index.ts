/**
 * Team-plane work graph (`ctx.teamBoard`): issues with per-workspace numbers,
 * statuses, priority, assignee, labels, custom properties, sub-issues, and
 * fractional board positions with revision-checked (CAS) writes; projects
 * with resources and progress; threaded comments with `/note` and parsed
 * mentions; the activity timeline; subscriptions; and the member-only inbox.
 * @module @deepseek-ai/dsh-team-board
 */

import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import { TeamBoard } from './board.ts'

export { TeamBoard, HAND_BACK_STATUSES, ISSUE_PAGE_DEFAULT, ISSUE_PAGE_MAX, INBOX_PAGE_SIZE } from './board.ts'
export { keyBetween, POSITION_RE, POSITION_DIGITS } from './fractional.ts'
export { boardDomainSpec } from './spec.ts'
export type {
  IssueMove, IssueWriteOptions, ProjectProgress, StoredInboxItem, StoredIssue, SubscriptionReason, TeamBoardExtension,
} from './types.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

export default TeamBoard
