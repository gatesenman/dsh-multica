/**
 * Pure run-lifecycle rules shared by the queue operations: the contract
 * transition table, trigger → issue/chat projection, coalescing, and the
 * auto-retry decision. No I/O; the queue applies these inside its lock.
 * @module @deepseek-ai/dsh-team-runs/src/transitions
 */
import {
  AUTO_RETRYABLE_REASONS, RUN_TRANSITIONS, TERMINAL_RUN_STATUSES, TeamError,
} from '@deepseek-ai/dsh-team-contracts'
import type { ChatSessionId, CommentId, IssueId, Run, RunFailureReason, RunStatus, RunTrigger } from '@deepseek-ai/dsh-team-contracts'

/** Statuses that hold an execution slot on an agent and a runtime. */
export const SLOT_HOLDING_STATUSES: ReadonlySet<RunStatus> = new Set(['dispatched', 'waiting_local_directory', 'running'])

/** Statuses waiting for a claim (they hold no slot yet). */
export const PENDING_STATUSES: ReadonlySet<RunStatus> = new Set(['deferred', 'queued'])

/**
 * Whether the contract table allows `from → to`.
 * @param from - Current status.
 * @param to - Requested status.
 * @returns true when the transition is legal.
 */
export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to)
}

/**
 * Throw `conflict` unless `from → to` is legal.
 * @param run - The run being moved.
 * @param to - Requested status.
 */
export function assertTransition(run: Pick<Run, 'id' | 'status'>, to: RunStatus): void {
  if (!canTransition(run.status, to)) {
    throw new TeamError('conflict', `run ${run.id}: illegal transition ${run.status} → ${to}`)
  }
}

/** True for completed/failed/cancelled. */
export function isTerminal(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status)
}

/** True for every non-terminal status. */
export function isActive(status: RunStatus): boolean {
  return !isTerminal(status)
}

/**
 * The issue a trigger works on, or null for chat / issue-less autopilot / retry.
 * Retry triggers are resolved by the caller through `previousRunId`.
 * @param trigger - Run trigger.
 * @returns the issue id or null.
 */
export function triggerIssueId(trigger: RunTrigger): IssueId | null {
  switch (trigger.kind) {
    case 'assignment':
    case 'mention':
    case 'reply':
    case 'squad-leader':
      return trigger.issueId
    case 'autopilot':
      return trigger.issueId
    case 'chat':
    case 'retry':
      return null
  }
}

/**
 * The chat session a trigger belongs to, or null.
 * @param trigger - Run trigger.
 * @returns the chat session id or null.
 */
export function triggerChatSessionId(trigger: RunTrigger): ChatSessionId | null {
  return trigger.kind === 'chat' ? trigger.chatSessionId : null
}

/** Comment ids carried by a trigger (empty for kinds without them). */
export function triggerCommentIds(trigger: RunTrigger): readonly CommentId[] {
  switch (trigger.kind) {
    case 'mention':
    case 'reply':
    case 'squad-leader':
      return trigger.commentIds
    default:
      return []
  }
}

/**
 * Merge a new trigger into the trigger of an already-queued run for the same
 * agent + issue (one queued run per agent+issue). The queued run keeps its
 * kind; comment ids are unioned in order so the prompt shows every comment
 * that arrived while the run waited. An assignment that coalesces into a
 * comment-driven run keeps the comment ids.
 * @param existing - Trigger of the queued run.
 * @param incoming - Trigger of the coalesced enqueue.
 * @returns the merged trigger (a new object when changed).
 */
export function mergeTriggers(existing: RunTrigger, incoming: RunTrigger): RunTrigger {
  const extra = triggerCommentIds(incoming)
  if (extra.length === 0) return existing
  const ids = [...triggerCommentIds(existing)]
  for (const id of extra) if (!ids.includes(id)) ids.push(id)
  switch (existing.kind) {
    case 'mention':
    case 'reply':
    case 'squad-leader':
      return { ...existing, commentIds: ids }
    case 'assignment':
      // The assignment already covers the whole issue; upgrade to a reply so
      // the new comments are highlighted in the prompt.
      return { kind: 'reply', issueId: existing.issueId, commentIds: ids as [CommentId, ...CommentId[]] }
    default:
      return existing
  }
}

/**
 * Whether a failure is retried automatically.
 * @param run - The failing run (attempt/maxAttempts are read).
 * @param reason - Failure reason.
 * @returns true when another attempt should be queued.
 */
export function shouldAutoRetry(run: Pick<Run, 'attempt' | 'maxAttempts'>, reason: RunFailureReason): boolean {
  return AUTO_RETRYABLE_REASONS.has(reason) && run.attempt < run.maxAttempts
}
