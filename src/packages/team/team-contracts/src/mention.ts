/**
 * Canonical mention markdown. A plain `@name` never triggers anything; only these
 * link forms do. Shared by the board (parsing comments), dispatch (routing), the
 * squad-leader roster prompt (rendering), channels, and the UI composer.
 *
 *   [@Name](mention://agent/<agentId>)
 *   [@Name](mention://member/<userId>)
 *   [@Name](mention://squad/<squadId>)
 *   [DSH-12](mention://issue/<issueId>)
 *   [@all](mention://all)
 */
import type { Mention } from './board.ts'
import type { AgentId, IssueId, SquadId, UserId } from './ids.ts'

const MENTION_RE = /\[([^\]\n]{1,256})\]\(mention:\/\/(agent|member|squad|issue|all)(?:\/([A-Za-z0-9_.:-]{1,128}))?\)/g

/** Render the canonical mention link for one target. */
export function renderMention(label: string, mention: Mention): string {
  const safe = label.replace(/[[\]\n]/g, '')
  switch (mention.kind) {
    case 'agent': return `[@${safe}](mention://agent/${mention.agentId})`
    case 'member': return `[@${safe}](mention://member/${mention.userId})`
    case 'squad': return `[@${safe}](mention://squad/${mention.squadId})`
    case 'issue': return `[${safe}](mention://issue/${mention.issueId})`
    case 'all': return '[@all](mention://all)'
  }
}

/**
 * Extract mentions in document order, de-duplicated by target. Mentions inside
 * fenced code blocks are ignored. Validity of the ids is the caller's concern.
 */
export function parseMentions(markdown: string): Mention[] {
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, '')
  const seen = new Set<string>()
  const out: Mention[] = []
  for (const match of withoutFences.matchAll(MENTION_RE)) {
    const kind = match[2] as Mention['kind']
    const id = match[3]
    if (kind !== 'all' && id === undefined) continue
    const key = `${kind}:${id ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    switch (kind) {
      case 'agent': out.push({ kind, agentId: id as AgentId }); break
      case 'member': out.push({ kind, userId: id as UserId }); break
      case 'squad': out.push({ kind, squadId: id as SquadId }); break
      case 'issue': out.push({ kind, issueId: id as IssueId }); break
      case 'all': out.push({ kind: 'all' }); break
    }
  }
  return out
}

/** True when a comment body opts out of agent triggering (`/note ...`). */
export function isNoteComment(body: string): boolean {
  return /^\s*\/note(\s|$)/.test(body)
}
