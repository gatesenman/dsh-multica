/** The work graph through the real board over sqlite with real team-auth workspaces. */
import { afterEach, describe, expect, it } from 'vitest'
import {
  renderMention, TeamError,
  type AgentDefinition, type AgentId, type Autopilot, type Issue, type IssueId, type Principal, type Run, type WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import type { StoredInboxItem } from '../src/index.ts'
import { bootBoard, removeDir, type BoardHarness } from './harness.ts'

let h: BoardHarness | undefined
afterEach(async () => {
  await h?.dispose()
  if (h) await removeDir(h.dir)
  h = undefined
})

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
    return 'ok'
  } catch (error) {
    if (error instanceof TeamError) return error.code
    throw error
  }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

describe('issue numbering', () => {
  it('is unique and monotonic per workspace under concurrency, and continues after restart', async () => {
    h = await bootBoard()
    const owner = await h.user('owner@example.com')
    const a = await h.workspace(owner, 'alpha', 'ALP')
    const b = await h.workspace(owner, 'beta', 'BET')
    const created = await Promise.all(Array.from({ length: 60 }, (_, i) =>
      h!.board.createIssue(owner.principal, i % 2 === 0 ? a.id : b.id, { title: `Issue ${i}` })))
    for (const ws of [a, b]) {
      const numbers = created.filter(issue => issue.workspaceId === ws.id).map(issue => issue.number)
      expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => i + 1))
    }
    // Creation order equals number order: numbers never go backwards.
    const inA = created.filter(issue => issue.workspaceId === a.id)
    expect(inA.map(issue => issue.createdAt)).toEqual([...inA.map(issue => issue.createdAt)].sort())
    expect(h.board.getIssueByKey(a.id, 'alp-7')?.title).toBe('Issue 12')

    const dir = h.dir
    await h.dispose()
    h = await bootBoard(dir)
    const next = await h.board.createIssue(owner.principal, a.id, { title: 'after restart' })
    expect(next.number).toBe(31)
    expect(h.board.listIssues(a.id, { limit: 500 }).items).toHaveLength(31)
  })
})

describe('CAS and board positions', () => {
  it('rejects a stale revision and keeps the winning write', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const ws = await h.workspace(owner, 'cas', 'CAS')
    const issue = await h.board.createIssue(owner.principal, ws.id, { title: 'Race', status: 'todo' })
    const revision = h.board.revisionOf(issue.id)!
    const results = await Promise.all([
      code(h.board.updateIssue(owner.principal, issue.id, { title: 'First' }, { expectedRevision: revision })),
      code(h.board.updateIssue(owner.principal, issue.id, { title: 'Second' }, { expectedRevision: revision })),
    ])
    expect(results).toEqual(['ok', 'conflict'])
    expect(h.board.getIssue(issue.id)?.title).toBe('First')
    expect(await code(h.board.moveIssue(owner.principal, issue.id, { status: 'in_progress', expectedRevision: revision }))).toBe('conflict')
    expect(h.board.getIssue(issue.id)?.status).toBe('todo')
  })

  it('orders a column by fractional positions and moves between neighbours', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const ws = await h.workspace(owner, 'pos', 'POS')
    const [one, two, three] = await Promise.all(['one', 'two', 'three'].map(title =>
      h!.board.createIssue(owner.principal, ws.id, { title, status: 'todo' })))
    const column = () => h!.board.listIssues(ws.id, { status: ['todo'] }).items.map(issue => issue.title)
    expect(column()).toEqual(['one', 'two', 'three'])
    await h.board.moveIssue(owner.principal, three!.id, { afterId: one!.id })
    expect(column()).toEqual(['one', 'three', 'two'])
    await h.board.moveIssue(owner.principal, one!.id, { beforeId: null, afterId: two!.id })
    expect(column()).toEqual(['three', 'two', 'one'])
    const moved = await h.board.moveIssue(owner.principal, two!.id, { status: 'in_progress' })
    expect(moved.status).toBe('in_progress')
    expect(column()).toEqual(['three', 'one'])
    expect(await code(h.board.updateIssue(owner.principal, one!.id, { position: 'bad-pos' }))).toBe('invalid')
  })
})

describe('issues: fields, sub-issues, labels, projects', () => {
  it('validates references, prevents cycles, and records the activity timeline', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const member = await h.user('m@example.com')
    const outsider = await h.user('x@example.com')
    const ws = await h.workspace(owner, 'fields', 'FLD', [[member, 'member']])
    const other = await h.workspace(outsider, 'other', 'OTH')
    const label = await h.board.createLabel(owner.principal, ws.id, { name: 'bug', color: '#ff0000' })
    const project = await h.board.createProject(owner.principal, ws.id, {
      name: 'Launch', resources: [{ kind: 'git', url: 'https://example.com/repo.git' }],
    })
    const parent = await h.board.createIssue(owner.principal, ws.id, { title: 'Parent', projectId: project.id })
    const child = await h.board.createIssue(member.principal, ws.id, {
      title: 'Child', parentId: parent.id, labelIds: [label.id], priority: 'high', projectId: project.id,
      assignee: { kind: 'member', userId: member.user.id },
    })
    expect(h.board.listSubIssues(parent.id).map(issue => issue.id)).toEqual([child.id])
    expect(await code(h.board.updateIssue(owner.principal, parent.id, { parentId: child.id }))).toBe('invalid')
    expect(await code(h.board.createIssue(owner.principal, ws.id, { title: 'x', assignee: { kind: 'member', userId: outsider.user.id } })))
      .toBe('invalid')
    expect(await code(h.board.createIssue(outsider.principal, ws.id, { title: 'x' }))).toBe('forbidden')
    expect(await code(h.board.createIssue(owner.principal, other.id, { title: 'x' }))).toBe('forbidden')
    expect(await code(h.board.createIssue({ kind: 'daemon', userId: owner.user.id, machineId: 'm' }, ws.id, { title: 'x' }))).toBe('forbidden')

    await h.board.updateIssue(owner.principal, child.id, { status: 'done', properties: { estimate: 3, area: 'api' }, dueDate: '2026-12-01' })
    expect(h.board.activity(child.id).map(entry => entry.kind)).toEqual(['created', 'status_changed', 'due_date_changed', 'properties_changed'])
    expect(h.board.projectProgress(project.id)).toMatchObject({ total: 2, ratio: 0.5, byCategory: { done: 1, unstarted: 1 } })

    await h.board.deleteLabel(owner.principal, label.id)
    expect(h.board.getIssue(child.id)?.labelIds).toEqual([])
    expect(await code(h.board.deleteIssue(member.principal, parent.id))).toBe('forbidden')
    await h.board.deleteIssue(owner.principal, parent.id)
    expect(h.board.getIssue(child.id)?.parentId).toBeNull()
  })

  it('lets a run token write as its agent within its own workspace only', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const ws = await h.workspace(owner, 'agent', 'AGT')
    const issue = await h.board.createIssue(owner.principal, ws.id, { title: 'Work' })
    const runPrincipal: Principal = { kind: 'agent-run', agentId: 'agent-1' as AgentId, runId: 'run-1', workspaceId: ws.id }
    const comment = await h.board.addComment(runPrincipal, issue.id, { body: 'Done, see PR' })
    expect(comment.author).toEqual({ kind: 'agent', agentId: 'agent-1', runId: 'run-1' })
    const foreign: Principal = { ...runPrincipal, workspaceId: 'ws-other' as WorkspaceId }
    expect(await code(h.board.addComment(foreign, issue.id, { body: 'nope' }))).toBe('forbidden')
    expect(await code(h.board.subscribe(runPrincipal, issue.id, true))).toBe('forbidden')
  })

  it('enforces agent Access when assigning: an admin cannot assign an owner-only agent', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const admin = await h.user('a@example.com')
    const ws = await h.workspace(owner, 'access', 'ACC', [[admin, 'admin']])
    const now = new Date().toISOString()
    const agent: AgentDefinition = {
      id: 'agent-private' as AgentId, workspaceId: ws.id, ownerId: owner.user.id, name: 'Private', description: '', instructions: '',
      conversationStarters: [], provider: 'dsh', runtimeId: null, model: null, thinkingLevel: null, skillIds: [],
      access: { mode: 'owner-only' }, maxConcurrentRuns: 6, envCredentialRefs: {}, extraCliArgs: [], mcpServers: [],
      archived: false, createdAt: now, updatedAt: now,
    }
    h.ctx.provide('teamAgents', { getAgent: (id: AgentId) => (id === agent.id ? agent : undefined), getSquad: () => undefined } as never)
    await settle()
    const issue = await h.board.createIssue(admin.principal, ws.id, { title: 'Needs agent' })
    expect(await code(h.board.updateIssue(admin.principal, issue.id, { assignee: { kind: 'agent', agentId: agent.id } }))).toBe('forbidden')
    expect(await code(h.board.updateIssue(owner.principal, issue.id, { assignee: { kind: 'agent', agentId: agent.id } }))).toBe('ok')
    expect(await code(h.board.updateIssue(owner.principal, issue.id, { assignee: { kind: 'agent', agentId: 'ghost' as AgentId } }))).toBe('invalid')
  })
})

describe('comments and mentions', () => {
  it('parses mentions into Comment.mentions, flags /note, and threads replies', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const member = await h.user('m@example.com')
    const ws = await h.workspace(owner, 'cmt', 'CMT', [[member, 'member']])
    const issue = await h.board.createIssue(owner.principal, ws.id, { title: 'Discuss' })
    const body = [
      `${renderMention('Reviewer', { kind: 'agent', agentId: 'agent-7' as AgentId })} please look,`,
      `cc ${renderMention('M', { kind: 'member', userId: member.user.id })} and ${renderMention('M', { kind: 'member', userId: member.user.id })}`,
      `see ${renderMention('CMT-1', { kind: 'issue', issueId: issue.id })}; plain @someone does nothing`,
      '```', '[@x](mention://agent/ignored)', '```',
    ].join('\n')
    const comment = await h.board.addComment(owner.principal, issue.id, { body })
    expect(comment.mentions).toEqual([
      { kind: 'agent', agentId: 'agent-7' }, { kind: 'member', userId: member.user.id }, { kind: 'issue', issueId: issue.id },
    ])
    expect(comment.isNote).toBe(false)
    const note = await h.board.addComment(member.principal, issue.id, { body: '/note just for humans', parentId: comment.id })
    expect(note).toMatchObject({ isNote: true, parentId: comment.id })
    expect(await code(h.board.addComment(owner.principal, issue.id, { body: 'x', parentId: 'cmt_missing' as never }))).toBe('invalid')
    expect(h.board.listComments(issue.id).map(c => c.id)).toEqual([comment.id, note.id])
  })
})

describe('subscriptions and inbox', () => {
  const inboxOf = (h: BoardHarness, member: { user: { id: string } }, ws: WorkspaceId, archived = false) =>
    h.board.inbox(member.user.id as never, ws, { archived }).items as StoredInboxItem[]

  it('auto-subscribes creator, assignee, commenters, and mentioned members; never notifies the actor', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const bob = await h.user('bob@example.com')
    const carol = await h.user('carol@example.com')
    const dave = await h.user('dave@example.com')
    const ws = await h.workspace(owner, 'inbox', 'INB', [[bob, 'member'], [carol, 'member'], [dave, 'member']])
    const issue = await h.board.createIssue(owner.principal, ws.id, {
      title: 'Ship it',
      description: `ping ${renderMention('Carol', { kind: 'member', userId: carol.user.id })}`,
      assignee: { kind: 'member', userId: bob.user.id },
    })
    expect(h.board.subscribers(issue.id)).toEqual([owner.user.id, bob.user.id, carol.user.id].sort())
    expect(inboxOf(h, owner, ws.id)).toHaveLength(0)
    expect(inboxOf(h, bob, ws.id).map(item => item.reason)).toEqual(['assigned'])
    expect(inboxOf(h, carol, ws.id).map(item => item.reason)).toEqual(['mention'])

    await h.board.addComment(dave.principal, issue.id, { body: 'I can help' })
    expect(h.board.subscribers(issue.id)).toContain(dave.user.id)
    // Merged per issue: Bob still has exactly one entry, now unread with both reasons.
    const [bobItem] = inboxOf(h, bob, ws.id)
    expect(inboxOf(h, bob, ws.id)).toHaveLength(1)
    expect(bobItem).toMatchObject({ reason: 'comment', reasons: ['assigned', 'comment'], mergedCount: 2, read: false })
    expect(inboxOf(h, dave, ws.id)).toHaveLength(0)

    await h.board.markInbox(bob.user.id, [bobItem!.id], { read: true })
    await h.board.updateIssue(owner.principal, issue.id, { priority: 'urgent' })
    expect(inboxOf(h, bob, ws.id)[0]).toMatchObject({ reason: 'priority_or_dates', read: false, mergedCount: 3 })
    expect(await code(h.board.markInbox(carol.user.id, [bobItem!.id], { read: true }))).toBe('forbidden')
  })

  it('stops ordinary updates after unsubscribing while direct mentions still notify; @all reaches members only', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const bob = await h.user('bob@example.com')
    const ws = await h.workspace(owner, 'unsub', 'UNS', [[bob, 'member']])
    const issue = await h.board.createIssue(bob.principal, ws.id, { title: 'Mine' })
    await h.board.subscribe(bob.principal, issue.id, false)
    await h.board.addComment(owner.principal, issue.id, { body: 'update' })
    expect(inboxOf(h, bob, ws.id)).toHaveLength(0)
    await h.board.addComment(owner.principal, issue.id, { body: `hey ${renderMention('Bob', { kind: 'member', userId: bob.user.id })}` })
    expect(inboxOf(h, bob, ws.id).map(item => item.reason)).toEqual(['mention'])
    // Commenting does not override an explicit unsubscribe.
    await h.board.addComment(bob.principal, issue.id, { body: 'thanks' })
    expect(h.board.subscribers(issue.id)).not.toContain(bob.user.id)
    const everyone = await h.board.createIssue(owner.principal, ws.id, { title: 'All hands' })
    await h.board.addComment(owner.principal, everyone.id, { body: `${renderMention('all', { kind: 'all' })} please read` })
    expect(h.board.inbox(bob.user.id, ws.id).items.some(item => item.issueId === everyone.id && item.reason === 'mention')).toBe(true)
  })

  it('notifies on agent run failure and auto-archives it on hand-back statuses (not blocked)', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const bob = await h.user('bob@example.com')
    const ws = await h.workspace(owner, 'fail', 'FAIL', [[bob, 'member']])
    const issue = await h.board.createIssue(owner.principal, ws.id, { title: 'Flaky', status: 'in_progress' })
    await h.board.subscribe(bob.principal, issue.id, true)
    const failRun = (issueId: IssueId): Run => ({
      id: `run-${Math.random()}`, workspaceId: ws.id, agentId: 'agent-1', trigger: { kind: 'assignment', issueId }, status: 'failed',
      runtimeId: null, attempt: 2, maxAttempts: 2, failureReason: 'timeout', failureMessage: 'slow', backendSessionRef: null,
      workdir: null, notBefore: null, createdAt: new Date().toISOString(), claimedAt: null, startedAt: null,
      finishedAt: new Date().toISOString(), usage: null, resultSummary: null,
    }) as Run
    const failed = failRun(issue.id)
    h.ctx.emit('team/run-changed', failed, { ...failed, status: 'running' })
    await settle()
    const owners = inboxOf(h, owner, ws.id)
    expect(owners.map(item => item.reason)).toEqual(['agent_run_failed'])
    expect(inboxOf(h, bob, ws.id).map(item => item.reason)).toEqual(['agent_run_failed'])

    // blocked hands over but keeps failures worth reading.
    await h.board.updateIssue(bob.principal, issue.id, { status: 'blocked' })
    expect(inboxOf(h, owner, ws.id, true)).toHaveLength(0)

    // A fresh failure, then hand-back (in_review): failure-only entries archive; the status notice is a new entry.
    const ownerItem = inboxOf(h, owner, ws.id)[0]!
    await h.board.markInbox(owner.user.id, [ownerItem.id], { archived: true })
    h.ctx.emit('team/run-changed', failRun(issue.id), undefined)
    await settle()
    await h.board.updateIssue(bob.principal, issue.id, { status: 'in_review' })
    const archived = inboxOf(h, owner, ws.id, true)
    expect(archived.some(item => item.reasons.every(r => r === 'agent_run_failed'))).toBe(true)
    expect(inboxOf(h, owner, ws.id).map(item => item.reasons)).toEqual([['status']])
  })

  it('delivers an autopilot auto-pause notice to the creator and collaborators (members only, not manual pauses)', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const bob = await h.user('bob@example.com')
    const ws = await h.workspace(owner, 'auto', 'AUTO', [[bob, 'member']])
    const autopilot = {
      id: 'ap_1', workspaceId: ws.id, name: 'Nightly', runbook: '', assignee: { kind: 'agent', agentId: 'agent-1' }, projectId: null,
      mode: 'run_only', subscriberIds: [], collaboratorIds: [bob.user.id, 'u-left'], triggers: [], status: 'paused',
      pausedReason: 'paused manually', createdBy: owner.user.id, createdAt: new Date().toISOString(),
    } as unknown as Autopilot
    h.ctx.emit('team/autopilot-changed', autopilot)
    await settle()
    expect(inboxOf(h, owner, ws.id)).toHaveLength(0)
    h.ctx.emit('team/autopilot-changed', { ...autopilot, pausedReason: 'auto-paused: 45 of 50 runs failed in the last 7 days' })
    await settle()
    for (const member of [owner, bob]) {
      expect(inboxOf(h, member, ws.id).map(item => [item.reason, item.issueId])).toEqual([['autopilot_paused', null]])
    }
  })

  it('bubbles sub-issue status changes to parent subscribers', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const bob = await h.user('bob@example.com')
    const ws = await h.workspace(owner, 'bub', 'BUB', [[bob, 'member']])
    const parent = await h.board.createIssue(bob.principal, ws.id, { title: 'Epic' })
    const child = await h.board.createIssue(owner.principal, ws.id, { title: 'Part', parentId: parent.id })
    await h.board.updateIssue(owner.principal, child.id, { status: 'done' })
    expect(inboxOf(h, bob, ws.id).map(item => [item.issueId, item.reason])).toEqual([[parent.id, 'status']])
  })
})

describe('events', () => {
  it('emits team/* only after the write is durable and readable', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const ws = await h.workspace(owner, 'evt', 'EVT')
    const seen: string[] = []
    const board = h.board
    h.ctx.on('team/issue-created', (issue: Issue) => {
      seen.push(`created:${board.getIssue(issue.id)?.number}`)
    })
    h.ctx.on('team/issue-updated', (issue: Issue, previous: Issue) => {
      seen.push(`updated:${previous.status}->${board.getIssue(issue.id)?.status}`)
    })
    h.ctx.on('team/comment-created', (comment) => {
      seen.push(`comment:${board.listComments(comment.issueId).some(c => c.id === comment.id)}`)
    })
    h.ctx.on('team/activity', (entry) => {
      seen.push(`activity:${entry.kind}:${board.activity(entry.issueId).some(e => e.id === entry.id)}`)
    })
    const issue = await h.board.createIssue(owner.principal, ws.id, { title: 'E' })
    await h.board.updateIssue(owner.principal, issue.id, { status: 'todo' })
    await h.board.addComment(owner.principal, issue.id, { body: 'hello' })
    // A rejected write emits nothing.
    await code(h.board.updateIssue(owner.principal, issue.id, { title: 'x' }, { expectedRevision: 1 }))
    expect(seen).toEqual([
      'created:1', 'activity:created:true', 'updated:backlog->todo', 'activity:status_changed:true', 'comment:true',
    ])
  })
})
