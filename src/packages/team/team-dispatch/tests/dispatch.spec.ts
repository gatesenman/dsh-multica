import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderMention } from '@deepseek-ai/dsh-team-contracts'
import type { AgentDefinition, AutopilotRunId } from '@deepseek-ai/dsh-team-contracts'
import { agentInput, ALICE, asUser, bootTeam, OWNER, WS } from './fakes.ts'
import { active, finish, RT, settle, start } from './helpers.ts'
import type { Team } from './helpers.ts'

let team: Team | undefined
afterEach(async () => {
  await team?.dispose()
  team = undefined
})

const mention = (a: AgentDefinition) => renderMention(a.name, { kind: 'agent', agentId: a.id })

async function setup() {
  const t = team = await bootTeam()
  const runtime = t.fakes.runtimes.add(RT, { machineId: 'm-1' as never })
  const bot = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Bot'))
  const other = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Other'))
  return { t, runtime, bot, other }
}

describe('assignment triggers', () => {
  it('runs on assignment except in backlog, done, or to a member, and never twice for the same assignee', async () => {
    const { t, bot, other } = await setup()
    await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'b', status: 'backlog', assignee: { kind: 'agent', agentId: bot.id } })
    await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'm', status: 'todo', assignee: { kind: 'member', userId: ALICE } })
    await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'd', status: 'done', assignee: { kind: 'agent', agentId: bot.id } })
    await settle(t)
    expect(active(t)).toEqual([])
    const issue = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 't', status: 'todo', assignee: { kind: 'agent', agentId: bot.id } })
    await settle(t)
    expect(active(t).map(r => [r.agentId, r.trigger])).toEqual([[bot.id, { kind: 'assignment', issueId: issue.id }]])
    await t.fakes.board.updateIssue(asUser(OWNER), issue.id, { title: 'renamed', priority: 'high' })
    await settle(t)
    expect(active(t)).toHaveLength(1)
    await t.fakes.board.updateIssue(asUser(OWNER), issue.id, { assignee: { kind: 'agent', agentId: other.id } })
    await settle(t)
    expect(active(t).map(r => r.agentId)).toEqual([bot.id, other.id])
  })

  it('does not run an agent the assigning user may not run', async () => {
    const { t } = await setup()
    const priv = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Private', { access: { mode: 'owner-only' } }))
    await t.fakes.board.createIssue(asUser(ALICE), WS, { title: 'x', status: 'todo', assignee: { kind: 'agent', agentId: priv.id } })
    await settle(t)
    expect(active(t)).toEqual([])
  })
})

describe('comment triggers', () => {
  it('mentions, @all and /note suppression, reply routing, and coalescing', async () => {
    const { t, bot, other } = await setup()
    const issue = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'x', status: 'todo' })
    await t.fakes.board.addComment(asUser(OWNER), issue.id, { body: `/note ${mention(bot)} later` })
    await t.fakes.board.addComment(asUser(OWNER), issue.id, { body: '[@all](mention://all) standup at 10' })
    await settle(t)
    expect(active(t)).toEqual([])
    const c1 = await t.fakes.board.addComment(asUser(OWNER), issue.id, { body: `${mention(bot)} take a look` })
    const c2 = await t.fakes.board.addComment(asUser(ALICE), issue.id, { body: `${mention(bot)} and also this` })
    await settle(t)
    expect(active(t).map(r => [r.agentId, r.trigger])).toEqual([[bot.id, { kind: 'mention', issueId: issue.id, commentIds: [c1.id, c2.id] }]])
    const run = active(t)[0]!
    await start(t, run.id)
    await finish(t, run.id, 'Looked at it, all good.')
    const reply = t.fakes.board.comments.at(-1)!
    expect(reply).toMatchObject({ author: { kind: 'agent', agentId: bot.id }, parentId: c1.id, body: 'Looked at it, all good.' })
    // A human reply in the agent's thread routes back to the agent; other agents stay quiet.
    const c3 = await t.fakes.board.addComment(asUser(ALICE), issue.id, { body: 'Thanks! Can you double-check the tests?', parentId: reply.id })
    await settle(t)
    expect(active(t).map(r => [r.agentId, r.trigger])).toEqual([[bot.id, { kind: 'reply', issueId: issue.id, commentIds: [c3.id] }]])
    expect(active(t).some(r => r.agentId === other.id)).toBe(false)
  })
})

describe('buildAssignment', () => {
  it('renders workspace context, project, issue, comments, skills, workdir hint, and run token', async () => {
    const { t, runtime } = await setup()
    const skill = await t.agents.upsertSkill(asUser(OWNER), WS, { name: 'review', description: 'Code review checklist', files: { 'SKILL.md': '# review' }, source: { kind: 'manual' } })
    const agent = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Rev', { skillIds: [skill.id], instructions: 'Review carefully.' }))
    const project = await t.fakes.board.createProject(asUser(OWNER), WS, { name: 'Harness', description: 'The dsh repo', resources: [{ kind: 'git', url: 'https://example.com/dsh.git', ref: 'main' }] })
    const issue = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'Fix flaky test', description: 'It fails on CI.', status: 'todo', projectId: project.id, assignee: { kind: 'agent', agentId: agent.id } })
    await t.fakes.board.addComment(asUser(ALICE), issue.id, { body: 'Seen in run 42.' })
    await settle(t)
    const [run] = await t.runs.claim([RT], 10)
    const a = await t.dispatch!.buildAssignment(run!, runtime)
    expect(a.prompt.system).toContain('Review carefully.')
    expect(a.prompt.system).toContain('## Workspace context\n\nWe ship the harness. Be concise.')
    expect(a.prompt.system).toContain('- review: Code review checklist')
    expect(a.prompt.user).toContain('## Issue DSH-1: Fix flaky test')
    expect(a.prompt.user).toContain('It fails on CI.')
    expect(a.prompt.user).toContain('## Project: Harness')
    expect(a.prompt.user).toContain('### Alice')
    expect(a.prompt.user).toContain('Seen in run 42.')
    expect(a.skills.map(s => s.id)).toEqual([skill.id])
    expect(a.workdir).toEqual({ kind: 'git', url: 'https://example.com/dsh.git', ref: 'main' })
    expect(a.runToken).toBe(`run-token-${run!.id}`)
    expect(a.serverUrl).toBe('http://team.test')
    expect(t.fakes.auth.issued).toEqual([run!.id])
  })

  it('prefers a reused workdir, then a local directory on the same machine', async () => {
    const { t, runtime, bot } = await setup()
    const project = await t.fakes.board.createProject(asUser(OWNER), WS, { name: 'P', resources: [{ kind: 'git', url: 'g' }, { kind: 'local-directory', machineId: 'm-1', path: '/src/p' }] })
    await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'x', status: 'todo', projectId: project.id, assignee: { kind: 'agent', agentId: bot.id } })
    await settle(t)
    const [run] = await t.runs.claim([RT], 1)
    expect((await t.dispatch!.buildAssignment(run!, runtime)).workdir).toEqual({ kind: 'local-directory', path: '/src/p' })
    expect((await t.dispatch!.buildAssignment({ ...run!, workdir: '/old' }, runtime)).workdir).toEqual({ kind: 'reuse', path: '/old' })
  })
})

describe('writeBack', () => {
  it('comments once, moves todo → in_progress → in_review, and records final failures', async () => {
    const { t, bot } = await setup()
    const issue = await t.fakes.board.createIssue(asUser(OWNER), WS, { title: 'x', status: 'todo', assignee: { kind: 'agent', agentId: bot.id } })
    await settle(t)
    const run = active(t)[0]!
    await start(t, run.id)
    expect(t.fakes.board.getIssue(issue.id)!.status).toBe('in_progress')
    const done = await finish(t, run.id, 'Fixed in abc123.')
    await t.dispatch!.writeBack(done)
    expect(t.fakes.board.comments.filter(c => c.author.kind === 'agent').map(c => c.body)).toEqual(['Fixed in abc123.'])
    expect(t.fakes.board.getIssue(issue.id)!.status).toBe('in_review')
    await expect(t.dispatch!.writeBack(active(t)[0] ?? { ...done, status: 'running' })).rejects.toMatchObject({ code: 'conflict' })

    await t.fakes.board.updateIssue(asUser(OWNER), issue.id, { status: 'in_progress' })
    const second = await t.runs.enqueue({ workspaceId: WS, agentId: bot.id, trigger: { kind: 'assignment', issueId: issue.id } })
    await t.runs.fail(second.id, 'agent_error.process_failure', 'exit 1')
    await settle(t)
    expect(t.fakes.board.activity(issue.id).map(a => a.kind)).toEqual(['agent_run_failed'])
    expect(t.fakes.board.getIssue(issue.id)!.status).toBe('todo')
  })

  it('leaves autopilot outcomes to team-autopilot (no write-back call into the autopilot service)', async () => {
    const { t, bot } = await setup()
    // A private method of the same name existed on team-autopilot; write-back must never duck-type into it.
    const recordRunOutcome = vi.fn(async () => {})
    t.ctx.provide('teamAutopilots', { list: () => [], runs: () => [], triggerContext: () => undefined, recordRunOutcome } as never)
    const run = await t.runs.enqueue({ workspaceId: WS, agentId: bot.id, trigger: { kind: 'autopilot', autopilotRunId: 'ap-run-1' as AutopilotRunId, issueId: null } })
    await start(t, run.id)
    await finish(t, run.id, 'Report sent.')
    expect(t.runs.get(run.id)?.status).toBe('completed')
    expect(recordRunOutcome).not.toHaveBeenCalled()
  })
})
