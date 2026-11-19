/** Pure helpers of the projects page. */
import type { Issue, IssueStatus, IssueStatusCategory, Project, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export const PROJECT_STATUSES = ['planned', 'in_progress', 'paused', 'completed', 'cancelled'] as const satisfies readonly Project['status'][]
export const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const satisfies readonly Project['priority'][]
export const ISSUE_STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'] as const satisfies readonly IssueStatus[]

/** Mirror of the contract's `ISSUE_STATUS_CATEGORY` (the browser imports contract types only). */
const CATEGORY: Readonly<Record<IssueStatus, IssueStatusCategory>> = {
  backlog: 'unstarted', todo: 'unstarted', in_progress: 'started', in_review: 'started', blocked: 'started', done: 'done', cancelled: 'closed',
}

/** Project progress with the contract's `ProjectProgress` formula: done / (total − closed). */
export interface Progress {
  readonly total: number
  readonly byCategory: Readonly<Record<IssueStatusCategory, number>>
  readonly ratio: number
}

export function progressOf(issues: readonly Issue[]): Progress {
  const byCategory: Record<IssueStatusCategory, number> = { unstarted: 0, started: 0, done: 0, closed: 0 }
  for (const issue of issues) byCategory[CATEGORY[issue.status]]++
  const countable = issues.length - byCategory.closed
  return { total: issues.length, byCategory, ratio: countable === 0 ? 0 : byCategory.done / countable }
}

export function issueKey(snapshot: Pick<TeamSnapshot, 'workspaces' | 'workspaceId'>, issue: Issue): string {
  const ws = snapshot.workspaces.find(w => w.id === snapshot.workspaceId)
  return `${ws?.issuePrefix ?? 'ISS'}-${issue.number}`
}
