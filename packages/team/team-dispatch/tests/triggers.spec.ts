import { describe, expect, it } from 'vitest'
import { isNoteComment, parseMentions, renderMention } from '@deepseek-ai/dsh-team-contracts'
import type { Actor, AgentId, Comment, CommentId, Issue, IssueStatus, Squad, SquadId, UserId } from '@deepseek-ai/dsh-team-contracts'
import { planCommentTriggers } from '../src/index.ts'

const A = (id: string) => id as AgentId
const LEAD = A('lead')
const DEV = A('dev')
const QA = A('qa')
const SOLO = A('solo')
const SQ = 'sq' as SquadId
const human: Actor = { kind: 'member', userId: 'u1' as UserId }
const agent = (id: AgentId): Actor => ({ kind: 'agent', agentId: id, runId: 'r' })
const m = (id: AgentId, label = id) => renderMention(label, { kind: 'agent', agentId: id })

const squad: Squad = {
  id: SQ, workspaceId: 'ws' as never, name: 'Core', leaderAgentId: LEAD, instructions: '', createdBy: 'u1' as UserId, archived: false,
  createdAt: '2026-01-01T00:00:00.000Z', members: [{ kind: 'agent', agentId: DEV, role: '' }, { kind: 'agent', agentId: QA, role: '' }],
}
const parentByAgent: Comment = {
  id: 'p-agent' as CommentId, issueId: 'i' as never, workspaceId: 'ws' as never, parentId: null, author: agent(SOLO), body: 'done',
  mentions: [], isNote: false, createdAt: '2026-01-01T00:00:00.000Z', editedAt: null,
}
const parentByHuman: Comment = { ...parentByAgent, id: 'p-human' as CommentId, author: human }

function issue(assignee: Issue['assignee'], status: IssueStatus = 'todo'): Issue {
  return {
    id: 'i' as never, workspaceId: 'ws' as never, number: 1, title: 't', description: '', status, priority: 'none', assignee,
    projectId: null, parentId: null, labelIds: [], properties: {}, dueDate: null, createdBy: human,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', position: 'a0',
  }
}

const lookups = {
  getSquad: (id: SquadId) => (id === SQ ? squad : undefined),
  getComment: (id: CommentId) => [parentByAgent, parentByHuman].find(c => c.id === id),
  getAgent: () => undefined,
}

const toSquad = issue({ kind: 'squad', squadId: SQ })
const toSolo = issue({ kind: 'agent', agentId: SOLO })
const toHuman = issue({ kind: 'member', userId: 'u2' as UserId })

type Row = [name: string, author: Actor, body: string, parentId: string | null, target: Issue, expected: string[]]
const rows: Row[] = [
  ['note suppresses everything', human, `/note ${m(DEV)} fyi`, null, toSolo, []],
  ['explicit agent mention', human, `please ${m(DEV)}`, null, toHuman, ['dev:mention']],
  ['two mentions in order, deduped', human, `${m(QA)} and ${m(DEV)} and ${m(QA)}`, null, toHuman, ['qa:mention', 'dev:mention']],
  ['squad mention wakes leader', human, renderMention('Core', { kind: 'squad', squadId: SQ }), null, toHuman, ['lead:squad-leader']],
  ['@all never runs agents and suppresses implicit routes', human, '[@all](mention://all) heads up', null, toSolo, []],
  ['@all keeps explicit agent mentions', human, `[@all](mention://all) ${m(DEV)}`, null, toSolo, ['dev:mention']],
  ['plain @name does nothing', human, '@dev please', null, toHuman, []],
  ['human comment runs agent assignee', human, 'any update?', null, toSolo, ['solo:assignee']],
  ['agent comment never runs assignee', agent(DEV), 'fyi', null, toSolo, []],
  ['assignee self-comment is guarded', agent(SOLO), `${m(SOLO)} note to self`, null, toSolo, []],
  ['human reply routes to agent parent', human, 'thanks, one more thing', 'p-agent', toHuman, ['solo:reply']],
  ['reply to human parent falls through', human, 'agree', 'p-human', toSolo, ['solo:assignee']],
  ['agent reply does not reply-route', agent(DEV), 'ack', 'p-agent', toHuman, []],
  ['backlog disables implicit routes', human, 'go', null, issue({ kind: 'agent', agentId: SOLO }, 'backlog'), []],
  ['backlog keeps explicit mentions', human, m(DEV), null, issue({ kind: 'agent', agentId: SOLO }, 'backlog'), ['dev:mention']],
  // Squad re-trigger table.
  ['squad: human comment → leader', human, 'status?', null, toSquad, ['lead:squad-leader']],
  ['squad: member update without mention → leader', agent(DEV), 'PR is up', null, toSquad, ['lead:squad-leader']],
  ['squad: member mentions member → that member only', agent(DEV), `${m(QA)} please test`, null, toSquad, ['qa:mention']],
  ['squad: leader delegates → member only', agent(LEAD), `${m(DEV)} implement it`, null, toSquad, ['dev:mention']],
  ['squad: leader self-comment → nothing', agent(LEAD), 'Plan: step 1, step 2.', null, toSquad, []],
  ['squad: leader mentions itself → nothing', agent(LEAD), `${m(LEAD)} remember`, null, toSquad, []],
  ['squad: human mentions member directly', human, `${m(QA)} check`, null, toSquad, ['qa:mention']],
  ['squad: agent outside squad update → leader', agent(SOLO), 'heads up', null, toSquad, ['lead:squad-leader']],
]

describe('planCommentTriggers', () => {
  it.each(rows)('%s', (_name, author, body, parentId, target, expected) => {
    const comment = { author, body, mentions: parseMentions(body), isNote: isNoteComment(body), parentId: parentId as CommentId | null }
    expect(planCommentTriggers(comment, target, lookups).map(t => `${t.agentId}:${t.via}`)).toEqual(expected)
  })

  it('ignores archived squads', () => {
    const archived = { ...lookups, getSquad: () => ({ ...squad, archived: true }) }
    expect(planCommentTriggers({ author: human, body: 'x', mentions: [], isNote: false, parentId: null }, toSquad, archived)).toEqual([])
  })
})
