/** Pure display helpers shared by the board components. */
import type { Actor, Assignee, Issue, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

export type T = TranslateNS<'team.board'>

export const STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'] as const satisfies readonly Issue['status'][]
export const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const satisfies readonly Issue['priority'][]

type Directory = Pick<TeamSnapshot, 'agents' | 'squads' | 'members'>

export function issueKey(snapshot: Pick<TeamSnapshot, 'workspaces' | 'workspaceId'>, issue: Issue): string {
  const ws = snapshot.workspaces.find(w => w.id === snapshot.workspaceId)
  return `${ws?.issuePrefix ?? 'ISS'}-${issue.number}`
}

export function memberName(dir: Directory, userId: string): string {
  const member = dir.members.find(m => m.userId === userId)
  return member?.user?.displayName ?? member?.user?.email ?? userId
}

export function agentName(dir: Directory, agentId: string): string {
  return dir.agents.find(a => a.id === agentId)?.name ?? agentId
}

export function assigneeLabel(dir: Directory, assignee: Assignee | null, t: T): string {
  if (assignee === null) return t('assignee.none')
  switch (assignee.kind) {
    case 'agent': return agentName(dir, assignee.agentId)
    case 'squad': return dir.squads.find(s => s.id === assignee.squadId)?.name ?? assignee.squadId
    case 'member': return memberName(dir, assignee.userId)
  }
}

export function actorLabel(dir: Directory, actor: Actor, t: T): string {
  switch (actor.kind) {
    case 'agent': return agentName(dir, actor.agentId)
    case 'member': return memberName(dir, actor.userId)
    case 'system': return t('actor.system')
  }
}

/** `agent:<id>` / `squad:<id>` / `member:<id>` / `` (none) for `<select>` values. */
export function assigneeValue(assignee: Assignee | null): string {
  if (assignee === null) return ''
  switch (assignee.kind) {
    case 'agent': return `agent:${assignee.agentId}`
    case 'squad': return `squad:${assignee.squadId}`
    case 'member': return `member:${assignee.userId}`
  }
}

export function parseAssigneeValue(value: string): Assignee | null {
  const at = value.indexOf(':')
  if (at === -1) return null
  const kind = value.slice(0, at)
  const id = value.slice(at + 1)
  // Branded ids are plain strings on the wire.
  if (kind === 'agent') return { kind, agentId: id as never }
  if (kind === 'squad') return { kind, squadId: id as never }
  if (kind === 'member') return { kind, userId: id as never }
  return null
}

export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - Date.parse(iso)) / 1000)
  if (!Number.isFinite(seconds)) return ''
  if (seconds < 60) return `${Math.max(seconds, 0)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}

/** One mention candidate for the composer. */
export interface MentionCandidate {
  readonly label: string
  readonly kind: 'agent' | 'squad' | 'member'
  /** Canonical mention markdown replacing `@query` (a plain `@name` never triggers anything). */
  readonly insert: string
}

function mentionLink(label: string, kind: MentionCandidate['kind'], id: string): string {
  return `[@${label.replace(/[[\]\n]/g, ' ')}](mention://${kind}/${id})`
}

export function mentionCandidates(dir: Directory, query: string): readonly MentionCandidate[] {
  const q = query.toLowerCase()
  const all: MentionCandidate[] = [
    ...dir.agents.filter(a => !a.archived).map(a => ({ label: a.name, kind: 'agent' as const, insert: mentionLink(a.name, 'agent', a.id) })),
    ...dir.squads.filter(s => !s.archived).map(s => ({ label: s.name, kind: 'squad' as const, insert: mentionLink(s.name, 'squad', s.id) })),
    ...dir.members.flatMap(m => (m.user === null
      ? []
      : [{ label: m.user.displayName, kind: 'member' as const, insert: mentionLink(m.user.displayName, 'member', m.userId) }])),
  ]
  return all.filter(c => c.label.toLowerCase().includes(q)).slice(0, 8)
}

/** The `@query` being typed at the caret, or null. */
export function mentionQueryAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const match = /(^|\s)@([^\s@]*)$/.exec(before)
  if (match === null) return null
  const query = match[2] ?? ''
  return { start: caret - query.length - 1, query }
}
