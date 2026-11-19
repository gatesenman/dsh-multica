import { afterEach, describe, expect, it } from 'vitest'
import { renderMention } from '@deepseek-ai/dsh-team-contracts'
import { agentInput, ALICE, asUser, bootTeam, OWNER, WS } from './fakes.ts'
import { active, finish, RT, settle, start } from './helpers.ts'
import type { Team } from './helpers.ts'

let team: Team | undefined
afterEach(async () => {
  await team?.dispose()
  team = undefined
})

describe('squad scenario', () => {
  it('assign → leader only; leader @member → member; member update → leader; leader self-comment → nothing', async () => {
    const t = team = await bootTeam()
    const runtime = t.fakes.runtimes.add(RT)
    const lead = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Lead'))
    const dev = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Dev'))
    const qa = await t.agents.createAgent(asUser(OWNER), WS, agentInput('QA'))
    const squad = await t.agents.createSquad(asUser(OWNER), WS, {
      name: 'Core', leaderAgentId: lead.id, instructions: 'Route code to Dev, tests to QA.',
      members: [{ kind: 'agent', agentId: dev.id, role: 'implements' }, { kind: 'agent', agentId: qa.id, role: 'tests' }, { kind: 'member', userId: ALICE, role: 'product' }],
    })

    // 1. Assign to the squad → exactly one run, for the leader.
    const issue = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'Add login', status: 'todo', assignee: { kind: 'squad', squadId: squad.id } })
    await settle(t)
    let runs = active(t)
    expect(runs.map(r => [r.agentId, r.trigger.kind])).toEqual([[lead.id, 'squad-leader']])
    const leadRun = runs[0]!

    // The leader's assignment carries the system-managed protocol, roster links, and squad instructions.
    const claimed = await t.runs.claim([RT], 1)
    const assignment = await t.dispatch!.buildAssignment(claimed[0]!, runtime)
    expect(assignment.prompt.system).toContain('## Squad protocol (system-managed)')
    expect(assignment.prompt.system).toContain(`- ${renderMention('Dev', { kind: 'agent', agentId: dev.id })} — implements`)
    expect(assignment.prompt.system).toContain(`- ${renderMention('QA', { kind: 'agent', agentId: qa.id })} — tests`)
    expect(assignment.prompt.system).toContain(`- ${renderMention('Alice', { kind: 'member', userId: ALICE })} (person) — product`)
    expect(assignment.prompt.system).toContain('Route code to Dev, tests to QA.')
    expect(assignment.prompt.user).toContain('Your squad was assigned this issue.')
    await t.runs.markRunning(leadRun.id, { workdir: '/w/lead', backendSessionRef: null })
    await settle(t)
    expect(t.fakes.board.getIssue(issue.id)!.status).toBe('in_progress')

    // 2. Leader delegates with a mention → member run; the leader's own comment does not re-run the leader.
    await finish(t, leadRun.id, `${renderMention('Dev', { kind: 'agent', agentId: dev.id })} please implement the login form.`)
    runs = active(t)
    expect(runs.map(r => [r.agentId, r.trigger.kind])).toEqual([[dev.id, 'mention']])
    expect(t.fakes.board.getIssue(issue.id)!.status).toBe('in_progress')
    const devRun = runs[0]!
    const devAssignment = await t.dispatch!.buildAssignment((await t.runs.claim([RT], 1))[0]!, runtime)
    expect(devAssignment.prompt.system).not.toContain('Squad protocol')
    expect(devAssignment.prompt.user).toContain('please implement the login form.')
    expect(devAssignment.prompt.user).toMatch(/### Lead — .* \[new\]/)

    // 3. Member posts an update without mentions → the leader re-runs with that comment highlighted.
    await t.runs.markRunning(devRun.id, { workdir: '/w/dev', backendSessionRef: null })
    await finish(t, devRun.id, 'Login form implemented; PR #12 is up.')
    runs = active(t)
    expect(runs.map(r => [r.agentId, r.trigger.kind])).toEqual([[lead.id, 'squad-leader']])
    const devComment = t.fakes.board.comments.at(-1)!
    expect(devComment.author).toMatchObject({ kind: 'agent', agentId: dev.id })
    expect(runs[0]!.trigger).toMatchObject({ commentIds: [devComment.id] })
    expect(t.fakes.board.getIssue(issue.id)!.status).toBe('in_progress')

    // 4. Leader self-comment (no mentions) → no new run.
    const rerun = runs[0]!
    await start(t, rerun.id)
    const before = t.runs.list({ workspaceId: WS }).items.length
    await finish(t, rerun.id, 'All done: login shipped and verified.')
    expect(active(t)).toEqual([])
    expect(t.runs.list({ workspaceId: WS }).items.length).toBe(before)
    await t.fakes.board.addComment({ kind: 'agent-run', agentId: lead.id, runId: rerun.id, workspaceId: WS }, issue.id, { body: 'One more note from the lead.' })
    await settle(t)
    expect(active(t)).toEqual([])
    // The leader's non-delegating final result hands the issue to review.
    expect(t.fakes.board.getIssue(issue.id)!.status).toBe('in_review')
  })

  it('previews the leader for a human comment and the member for a delegation', async () => {
    const t = team = await bootTeam()
    const lead = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Lead'))
    const dev = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Dev', { access: { mode: 'owner-only' } }))
    const squad = await t.agents.createSquad(asUser(OWNER), WS, { name: 'S', leaderAgentId: lead.id, instructions: '', members: [{ kind: 'agent', agentId: dev.id, role: '' }] })
    const issue = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'x', status: 'backlog', assignee: { kind: 'squad', squadId: squad.id } })
    await settle(t)
    expect(active(t)).toEqual([]) // backlog: no assignment run
    await t.fakes.board.updateIssue(asUser(OWNER), issue.id, { status: 'todo' })
    await settle(t)
    expect(active(t).map(r => r.agentId)).toEqual([lead.id]) // leaving backlog triggers the assignment
    expect(await t.dispatch!.previewCommentTriggers(asUser(ALICE), issue.id, 'how is it going?', null))
      .toEqual([{ agentId: lead.id, via: 'squad-leader', blockedReason: null }])
    expect(await t.dispatch!.previewCommentTriggers(asUser(ALICE), issue.id, `${renderMention('Dev', { kind: 'agent', agentId: dev.id })} help`, null))
      .toEqual([{ agentId: dev.id, via: 'mention', blockedReason: 'access_denied' }])
    expect(await t.dispatch!.previewCommentTriggers(asUser(ALICE), issue.id, '/note just a note', null)).toEqual([])
  })
})
