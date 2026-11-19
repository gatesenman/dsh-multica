/**
 * Comment trigger planning: the single rule set behind both live dispatch
 * (`team/comment-created`) and `previewCommentTriggers`.
 *
 * Rules, in order:
 * 1. `/note` comments trigger nothing.
 * 2. Explicit `mention://agent/<id>` links run that agent; `mention://squad/<id>`
 *    runs the squad's leader.
 * 3. `@all` notifies people only: it never runs an agent and suppresses the
 *    implicit routes below (explicit agent mentions in the same comment still run).
 * 4. Without explicit agent/squad mentions, a member's reply in a thread whose
 *    parent an agent wrote runs that agent (reply routing).
 * 5. Otherwise, on a squad-assigned issue the leader re-runs for any comment
 *    not written by the leader (member updates and human comments); on an
 *    agent-assigned issue a member comment runs the assignee. Implicit routes
 *    are off while the issue is in `backlog`.
 * Self-loop guard: an agent's own comment never triggers that same agent.
 * @module @deepseek-ai/dsh-team-dispatch/src/triggers
 */
import { isNoteComment, parseMentions } from '@deepseek-ai/dsh-team-contracts'
import type { AgentDefinition, AgentId, Comment, CommentId, Issue, Squad, SquadId } from '@deepseek-ai/dsh-team-contracts'

/** How a planned run was reached (matches the preview contract's `via`). */
export type TriggerVia = 'mention' | 'assignee' | 'squad-leader' | 'reply'

/** One agent a comment would wake. */
export interface PlannedTrigger {
  readonly agentId: AgentId
  readonly via: TriggerVia
  /** Set when the trigger is for a squad leader. */
  readonly squadId: SquadId | null
}

/** Read-only lookups the planner needs. */
export interface TriggerLookups {
  getSquad(squadId: SquadId): Squad | undefined
  getComment(commentId: CommentId): Comment | undefined
  getAgent(agentId: AgentId): AgentDefinition | undefined
}

/** The comment fields the planner reads (a draft has no id yet). */
export type PlannableComment = Pick<Comment, 'author' | 'body' | 'mentions' | 'isNote' | 'parentId'>

/**
 * Plan which agents a comment wakes, in document order, de-duplicated.
 * @param comment - Stored or draft comment.
 * @param issue - The issue the comment is on.
 * @param lookups - Squad/comment/agent lookups.
 * @returns planned triggers (Access/archival checks are the caller's).
 */
export function planCommentTriggers(comment: PlannableComment, issue: Issue, lookups: TriggerLookups): PlannedTrigger[] {
  if (comment.isNote || isNoteComment(comment.body)) return []
  const mentions = comment.mentions.length > 0 ? comment.mentions : parseMentions(comment.body)
  const authorAgent = comment.author.kind === 'agent' ? comment.author.agentId : null
  const out: PlannedTrigger[] = []
  const add = (agentId: AgentId, via: TriggerVia, squadId: SquadId | null): void => {
    if (agentId === authorAgent) return
    if (out.some(t => t.agentId === agentId)) return
    out.push({ agentId, via, squadId })
  }

  let explicit = false
  for (const mention of mentions) {
    if (mention.kind === 'agent') {
      explicit = true
      add(mention.agentId, 'mention', null)
    } else if (mention.kind === 'squad') {
      explicit = true
      const squad = lookups.getSquad(mention.squadId)
      if (squad !== undefined && !squad.archived && squad.workspaceId === issue.workspaceId) {
        add(squad.leaderAgentId, 'squad-leader', squad.id)
      }
    }
  }
  if (explicit || mentions.some(m => m.kind === 'all')) return out

  if (comment.author.kind !== 'agent' && comment.parentId !== null) {
    const parent = lookups.getComment(comment.parentId)
    if (parent !== undefined && parent.author.kind === 'agent') {
      add(parent.author.agentId, 'reply', null)
      return out
    }
  }

  if (issue.status === 'backlog' || issue.assignee === null) return out
  if (issue.assignee.kind === 'squad') {
    const squad = lookups.getSquad(issue.assignee.squadId)
    if (squad !== undefined && !squad.archived) add(squad.leaderAgentId, 'squad-leader', squad.id)
  } else if (issue.assignee.kind === 'agent' && comment.author.kind === 'member') {
    add(issue.assignee.agentId, 'assignee', null)
  }
  return out
}
