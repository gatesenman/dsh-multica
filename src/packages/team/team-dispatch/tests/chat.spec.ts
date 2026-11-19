import { afterEach, describe, expect, it } from 'vitest'
import type { ChatMessage } from '@deepseek-ai/dsh-team-contracts'
import { agentInput, ALICE, asUser, bootTeam, OWNER, WS } from './fakes.ts'
import { finish, RT, start } from './helpers.ts'
import type { Team } from './helpers.ts'

let team: Team | undefined
afterEach(async () => {
  await team?.dispose()
  team = undefined
})

async function setup() {
  const t = team = await bootTeam()
  const runtime = t.fakes.runtimes.add(RT)
  const agent = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Helper', { access: { mode: 'owner-only' } }))
  return { t, runtime, agent }
}

describe('chat', () => {
  it('send → one chat run; completion → agent reply in the same chat', async () => {
    const { t, runtime, agent } = await setup()
    const chat = await t.chat!.create(asUser(OWNER), WS, agent.id, { title: 'Ideas' })
    const emitted: ChatMessage[] = []
    t.ctx.on('team/chat-message', (m) => { emitted.push(m) })
    const { message, run } = await t.chat!.send(asUser(OWNER), chat.id, 'What should we build next?')
    expect(run).toMatchObject({ status: 'queued', agentId: agent.id, trigger: { kind: 'chat', chatSessionId: chat.id, messageId: message.id } })
    expect(message.runId).toBe(run.id)
    expect(t.chat!.messages(chat.id).map(m => m.runId)).toEqual([run.id])

    const [claimed] = await t.runs.claim([RT], 1)
    const assignment = await t.dispatch!.buildAssignment(claimed!, runtime)
    expect(assignment.prompt.user).toContain('What should we build next?')
    expect(assignment.prompt.user).toContain('### Olivia Owner')
    expect(assignment.prompt.system).toContain('We ship the harness. Be concise.')
    expect(assignment.runToken).toBe(`run-token-${run.id}`)

    await t.runs.markRunning(run.id, { workdir: '/w', backendSessionRef: 's' })
    await finish(t, run.id, 'A team board.')
    const messages = t.chat!.messages(chat.id)
    expect(messages.map(m => [m.author.kind, m.text])).toEqual([['member', 'What should we build next?'], ['agent', 'A team board.']])
    expect(messages[1]).toMatchObject({ runId: run.id, index: 1 })
    expect(emitted.map(m => m.text)).toEqual(['What should we build next?', 'A team board.'])
    // Write-back is idempotent.
    await t.dispatch!.writeBack(t.runs.get(run.id)!)
    expect(t.chat!.messages(chat.id)).toHaveLength(2)
  })

  it('/clear hides earlier messages from the rendered prompt but keeps history', async () => {
    const { t, runtime, agent } = await setup()
    const chat = await t.chat!.create(asUser(OWNER), WS, agent.id)
    for (const text of ['alpha secret', 'beta secret']) {
      const { run } = await t.chat!.send(asUser(OWNER), chat.id, text)
      await start(t, run.id)
      await finish(t, run.id, `ack ${text}`)
    }
    await t.chat!.clearContext(asUser(OWNER), chat.id)
    expect(t.chat!.get(chat.id)!.contextStartIndex).toBe(4)
    const { run } = await t.chat!.send(asUser(OWNER), chat.id, 'gamma question')
    const [claimed] = await t.runs.claim([RT], 1)
    expect(claimed!.id).toBe(run.id)
    const { prompt } = await t.dispatch!.buildAssignment(claimed!, runtime)
    expect(prompt.user).toContain('gamma question')
    expect(prompt.user).not.toContain('alpha')
    expect(prompt.user).not.toContain('beta')
    expect(t.chat!.messages(chat.id)).toHaveLength(5)
  })

  it('renders only messages up to the triggering one', async () => {
    const { t, runtime, agent } = await setup()
    const chat = await t.chat!.create(asUser(OWNER), WS, agent.id)
    const first = await t.chat!.send(asUser(OWNER), chat.id, 'first')
    await t.chat!.send(asUser(OWNER), chat.id, 'second')
    const [claimed] = await t.runs.claim([RT], 1)
    expect(claimed!.id).toBe(first.run.id)
    const { prompt } = await t.dispatch!.buildAssignment(claimed!, runtime)
    expect(prompt.user).toContain('first')
    expect(prompt.user).not.toContain('second')
  })

  it('is private and enforces Access on create and send', async () => {
    const { t, agent } = await setup()
    await expect(t.chat!.create(asUser(ALICE), WS, agent.id)).rejects.toMatchObject({ code: 'forbidden' })
    const chat = await t.chat!.create(asUser(OWNER), WS, agent.id)
    await expect(t.chat!.send(asUser(ALICE), chat.id, 'hi')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(t.chat!.clearContext(asUser(ALICE), chat.id)).rejects.toMatchObject({ code: 'forbidden' })
    expect(t.chat!.list(asUser(ALICE), WS)).toEqual([])
    expect(t.chat!.list(asUser(OWNER), WS).map(c => c.id)).toEqual([chat.id])
    await expect(t.chat!.send(asUser(OWNER), chat.id, '   ')).rejects.toMatchObject({ code: 'invalid' })
    const updated = await t.chat!.update(asUser(OWNER), chat.id, { title: 'Renamed', pinned: true })
    expect(updated).toMatchObject({ title: 'Renamed', pinned: true })
  })

  it('re-points the project context after creation; later runs see the new project (contracts v3)', async () => {
    const { t, runtime, agent } = await setup()
    const alpha = await t.fakes.board.createProject(asUser(OWNER), WS, { name: 'Alpha' })
    const far = await t.fakes.board.createProject(asUser(OWNER), 'ws_other' as never, { name: 'Far' })
    const chat = await t.chat!.create(asUser(OWNER), WS, agent.id)
    expect(chat.projectId).toBeNull()
    await expect(t.chat!.update(asUser(ALICE), chat.id, { projectId: alpha.id })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(t.chat!.update(asUser(OWNER), chat.id, { projectId: far.id })).rejects.toMatchObject({ code: 'not_found' })
    await expect(t.chat!.update(asUser(OWNER), chat.id, { projectId: 'p-missing' as never })).rejects.toMatchObject({ code: 'not_found' })
    expect((await t.chat!.update(asUser(OWNER), chat.id, { projectId: alpha.id })).projectId).toBe(alpha.id)
    await t.chat!.send(asUser(OWNER), chat.id, 'hello')
    const [claimed] = await t.runs.claim([RT], 1)
    expect((await t.dispatch!.buildAssignment(claimed!, runtime)).prompt.user).toContain('Alpha')
    expect((await t.chat!.update(asUser(OWNER), chat.id, { projectId: null })).projectId).toBeNull()
  })

  it('posts a failure notice when a chat run fails for good', async () => {
    const { t, agent } = await setup()
    const chat = await t.chat!.create(asUser(OWNER), WS, agent.id)
    const { run } = await t.chat!.send(asUser(OWNER), chat.id, 'hello')
    await t.runs.fail(run.id, 'agent_error.provider_auth_or_access', 'bad key')
    await t.dispatch!.idle()
    expect(t.chat!.messages(chat.id).at(-1)).toMatchObject({ author: { kind: 'system' }, text: 'The run failed (agent_error.provider_auth_or_access): bad key' })
  })
})
