import { afterEach, describe, expect, it } from 'vitest'
import type { ChatSessionId, Run } from '@deepseek-ai/dsh-team-contracts'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import {
  AGENT, FakeProvider, MEMBER, OUTSIDER, WS, harness, member, owner, waitFor, type Harness,
} from './fakes.ts'

let h: Harness | undefined
afterEach(async () => {
  await h?.ctx.fiber.dispose()
  h = undefined
})

async function setup(config = {}) {
  h = await harness({ config })
  const provider = new FakeProvider('telegram')
  h.ctx.effect(() => h!.service.registerProvider(provider))
  const installation = await h.service.install(owner, WS, {
    provider: 'telegram', agentId: AGENT, credentialRefs: {}, settings: {}, secrets: { botToken: '123:abc' },
  })
  await waitFor(() => provider.started.has(installation.id))
  await h.service.bindUser(owner, installation.id, 'ext_member', MEMBER)
  return { h, provider, installation }
}

describe('installations', () => {
  it('stores secrets in ctx.credentials and only reference names on the installation', async () => {
    const { h, installation } = await setup()
    expect(installation.credentialRefs.botToken).toMatch(/^DSH_TEAM_CHANNEL_CHI_[A-Z0-9]+_BOT_TOKEN$/)
    expect(JSON.stringify(installation)).not.toContain('123:abc')
    expect(h.credentials.values.get(installation.credentialRefs.botToken!)).toBe('123:abc')
    expect(h.service.installations(WS).map(i => i.id)).toEqual([installation.id])
  })

  it('requires an owner or admin', async () => {
    const { h } = await setup()
    await expect(h.service.install(member, WS, {
      provider: 'telegram', agentId: AGENT, credentialRefs: {}, settings: {}, secrets: { botToken: 'x:y' },
    })).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('enforces one bot ⇄ one agent', async () => {
    const { h } = await setup()
    await expect(h.service.install(owner, WS, {
      provider: 'telegram', agentId: 'agent_2' as never, credentialRefs: {}, settings: {}, secrets: { botToken: '123:abc' },
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects installations without a bot identity or with malformed refs', async () => {
    const { h } = await setup()
    await expect(h.service.install(owner, WS, {
      provider: 'lark', agentId: AGENT, credentialRefs: {}, settings: {}, secrets: {},
    })).rejects.toMatchObject({ code: 'invalid' })
    await expect(h.service.install(owner, WS, {
      provider: 'telegram', agentId: AGENT, credentialRefs: { botToken: 'not a ref' }, settings: {}, secrets: {},
    })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('uninstall stops the transport, removes routing, and removes managed secrets', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: 'hello' })
    const signal = provider.started.get(installation.id)!.signal
    await h.service.uninstall(owner, installation.id)
    expect(signal.aborted).toBe(true)
    expect(h.credentials.values.size).toBe(0)
    expect(h.service.installations(WS)).toEqual([])
    expect(h.service.boundUser(installation.id, 'ext_member')).toBeUndefined()
    expect([...h.chat.chats.values()][0]!.channelBinding).toBeNull()
  })

  it('persists installations, bindings, and routes across a restart', async () => {
    const { h: first, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: 'hello', conversationKey: 'dm:9' })
    const pool = first.pool
    const credentials = first.credentials
    await first.ctx.fiber.dispose()
    h = await harness({ pool, credentials })
    const again = new FakeProvider('telegram')
    h.ctx.effect(() => h!.service.registerProvider(again))
    await waitFor(() => again.started.has(installation.id))
    expect(h.service.boundUser(installation.id, 'ext_member')).toBe(MEMBER)
    // The route survived: an agent message for the chat is delivered without any new inbound traffic.
    h.ctx.emit('team/chat-message', {
      id: 'x', chatSessionId: 'chat_1' as ChatSessionId, index: 1, author: { kind: 'agent', agentId: AGENT }, text: 'later', attachmentIds: [], runId: null, at: new Date().toISOString(),
    })
    await again.waitForSends(1)
    expect(again.sent[0]).toMatchObject({ conversationKey: 'dm:9', text: 'later' })
  })
})

describe('provider registration (HMR safety)', () => {
  it('disposing the registering fiber stops installations and removes the provider', async () => {
    h = await harness()
    const provider = new FakeProvider('telegram')
    const fiber = h.ctx.plugin({ name: 'fixture-provider', apply: ctx => ctx.effect(() => h!.service.registerProvider(provider)) })
    await fiber
    const installation = await h.service.install(owner, WS, {
      provider: 'telegram', agentId: AGENT, credentialRefs: {}, settings: {}, secrets: { botToken: '1:x' },
    })
    await waitFor(() => provider.started.has(installation.id))
    expect(h.service.providerKinds()).toEqual(['telegram'])
    await fiber.dispose()
    expect(provider.started.get(installation.id)!.signal.aborted).toBe(true)
    expect(h.service.providerKinds()).toEqual([])
    // A second registration of the same kind works after disposal.
    const next = new FakeProvider('telegram')
    h.ctx.effect(() => h!.service.registerProvider(next))
    await waitFor(() => next.started.has(installation.id))
  })

  it('rejects a second provider of the same kind', async () => {
    h = await harness()
    h.service.registerProvider(new FakeProvider('slack'))
    expect(() => h!.service.registerProvider(new FakeProvider('slack'))).toThrow(/already registered/)
  })

  it('restarts a provider whose start() failed after the configured delay', async () => {
    h = await harness({ config: { restartDelayMs: 10 } })
    let attempts = 0
    const flaky = new FakeProvider('telegram')
    const start = flaky.start.bind(flaky)
    flaky.start = async (installation, onMessage, signal) => {
      if (++attempts < 3) throw new Error('boom')
      return start(installation, onMessage, signal)
    }
    h.service.registerProvider(flaky)
    const installation = await h.service.install(owner, WS, {
      provider: 'telegram', agentId: AGENT, credentialRefs: {}, settings: {}, secrets: { botToken: '1:x' },
    })
    await waitFor(() => flaky.started.has(installation.id))
    expect(attempts).toBe(3)
  })
})

describe('inbound pipeline', () => {
  it('ignores group messages that do not mention the bot, and duplicate deliveries', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: 'chatter', isDirect: false, mentionedBot: false, conversationKey: 'g:1' })
    expect(h.chat.sends).toEqual([])
    await provider.inbound(installation.id, { text: 'hey bot', isDirect: false, mentionedBot: true, conversationKey: 'g:1', externalMessageId: 'dup' })
    await provider.inbound(installation.id, { text: 'hey bot', isDirect: false, mentionedBot: true, conversationKey: 'g:1', externalMessageId: 'dup' })
    expect(h.chat.sends.map(s => s.text)).toEqual(['hey bot'])
  })

  it('drops messages that claim another installation', async () => {
    const { h, provider, installation } = await setup()
    await provider.started.get(installation.id)!.onMessage({
      installationId: 'chi_other' as never, conversationKey: 'dm:1', externalMessageId: 'z', externalUserId: 'ext_member',
      isDirect: true, mentionedBot: false, text: 'hi', receivedAt: new Date().toISOString(),
    })
    expect(h.chat.sends).toEqual([])
  })

  it('unlinked users get a one-time binding code that links them when redeemed', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: 'hi', externalUserId: 'ext_new', conversationKey: 'dm:new' })
    expect(h.chat.sends).toEqual([])
    const reply = provider.sent.at(-1)!
    expect(reply.conversationKey).toBe('dm:new')
    const code = /Link code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(reply.text)![1]!
    await expect(h.service.redeemBindingCode({ kind: 'user', userId: OUTSIDER }, code)).rejects.toMatchObject({ code: 'forbidden' })
    // The failed attempt consumed the code (single use).
    await provider.inbound(installation.id, { text: 'hi again', externalUserId: 'ext_new', conversationKey: 'dm:new' })
    const code2 = /Link code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(provider.sent.at(-1)!.text)![1]!
    expect(await h.service.redeemBindingCode(owner, code2.toLowerCase())).toEqual({ installationId: installation.id, externalUserId: 'ext_new' })
    await expect(h.service.redeemBindingCode(owner, code2)).rejects.toMatchObject({ code: 'not_found' })
    await provider.inbound(installation.id, { text: 'now linked', externalUserId: 'ext_new', conversationKey: 'dm:new' })
    expect(h.chat.sends.at(-1)).toMatchObject({ text: 'now linked', principal: owner })
  })

  it('expired binding codes are rejected', async () => {
    const { h, provider, installation } = await setup({ bindingCodeTtlMs: 1000 })
    await provider.inbound(installation.id, { text: 'hi', externalUserId: 'ext_new' })
    const code = /Link code: (\S+)/.exec(provider.sent.at(-1)!.text)![1]!
    const realNow = Date.now
    Date.now = () => realNow() + 5000
    try {
      await expect(h.service.redeemBindingCode(owner, code)).rejects.toMatchObject({ code: 'not_found' })
    } finally {
      Date.now = realNow
    }
  })

  it('bound users who left the workspace are refused', async () => {
    const { h, provider, installation } = await setup()
    h.workspaces.roles.delete(MEMBER)
    await provider.inbound(installation.id, { text: 'hi' })
    expect(h.chat.sends).toEqual([])
    expect(provider.sent.at(-1)!.text).toMatch(/not a member/)
  })

  it('unbindUser is allowed for the bound user and admins only', async () => {
    const { h, installation } = await setup()
    await expect(h.service.unbindUser({ kind: 'user', userId: OUTSIDER }, installation.id, 'ext_member')).rejects.toMatchObject({ code: 'forbidden' })
    await h.service.unbindUser(member, installation.id, 'ext_member')
    expect(h.service.boundUser(installation.id, 'ext_member')).toBeUndefined()
    await expect(h.service.bindUser(owner, installation.id, 'ext_x', OUTSIDER)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('bindUser requires an owner/admin principal (contracts v2)', async () => {
    const { h, installation } = await setup()
    await expect(h.service.bindUser(member, installation.id, 'ext_y', MEMBER)).rejects.toMatchObject({ code: 'forbidden' })
    expect(h.service.boundUser(installation.id, 'ext_y')).toBeUndefined()
    await h.service.bindUser(owner, installation.id, 'ext_y', MEMBER)
    expect(h.service.boundUser(installation.id, 'ext_y')).toBe(MEMBER)
  })

  it('setEnabled toggles an installation for managers only', async () => {
    const { h, installation } = await setup()
    await expect(h.service.setEnabled(member, installation.id, false)).rejects.toMatchObject({ code: 'forbidden' })
    expect((await h.service.setEnabled(owner, installation.id, false)).enabled).toBe(false)
    expect(h.service.getInstallation(installation.id)?.enabled).toBe(false)
    expect((await h.service.setEnabled(owner, installation.id, true)).enabled).toBe(true)
  })
})

describe('commands', () => {
  it('/issue creates an issue assigned to the installation agent', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: '/issue Fix login\nSteps: open the page' })
    expect(h.board.issues).toHaveLength(1)
    expect(h.board.issues[0]).toMatchObject({ title: 'Fix login', description: 'Steps: open the page', assignee: { kind: 'agent', agentId: AGENT } })
    expect(provider.sent.at(-1)!.text).toBe('Created DEMO-1: Fix login')
    await provider.inbound(installation.id, { text: '/issue' })
    expect(provider.sent.at(-1)!.text).toMatch(/^Usage: \/issue/)
  })

  it('/new starts a fresh chat for the conversation and detaches the old one', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: 'first' })
    await provider.inbound(installation.id, { text: '/new second topic' })
    const [a, b] = [...h.chat.chats.values()]
    expect(a!.channelBinding).toBeNull()
    expect(b!.channelBinding).toEqual({ installationId: installation.id, conversationKey: 'dm:1' })
    expect(h.chat.sends.map(s => [s.chatSessionId, s.text])).toEqual([[a!.id, 'first'], [b!.id, 'second topic']])
    await provider.inbound(installation.id, { text: 'third' })
    expect(h.chat.sends.at(-1)!.chatSessionId).toBe(b!.id)
    // Agent output for the detached chat no longer reaches the platform.
    h.ctx.emit('team/chat-message', { id: 'late', chatSessionId: a!.id, index: 9, author: { kind: 'agent', agentId: AGENT }, text: 'stale', attachmentIds: [], runId: null, at: new Date().toISOString() })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(provider.sent.map(s => s.text)).not.toContain('stale')
  })

  it('/clear calls teamChat.clearContext on the bound chat', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: '/clear' })
    expect(provider.sent.at(-1)!.text).toBe('Nothing to clear yet.')
    await provider.inbound(installation.id, { text: 'hello' })
    await provider.inbound(installation.id, { text: '/clear' })
    expect(h.chat.cleared).toEqual(['chat_1'])
    expect(provider.sent.at(-1)!.text).toMatch(/^Context cleared/)
  })

  it('reports service errors to the user without internals', async () => {
    const { h, provider, installation } = await setup()
    h.chat.failWith = new TeamError('forbidden', 'secret detail')
    await provider.inbound(installation.id, { text: 'hello' })
    expect(provider.sent.at(-1)!.text).toBe('You do not have access to this agent.')
    h.chat.failWith = new Error('kaboom') as never
    await provider.inbound(installation.id, { text: 'hello' })
    expect(provider.sent.at(-1)!.text).toBe('Something went wrong while handling your message.')
  })
})

describe('outbound routing and isolation', () => {
  it('each conversation (DM, thread, topic) gets its own chat and replies return to it', async () => {
    const { h, provider, installation } = await setup()
    h.chat.respond = text => `echo: ${text}`
    await provider.inbound(installation.id, { text: 'in dm', conversationKey: 'dm:1' })
    await provider.inbound(installation.id, { text: 'in thread', conversationKey: 'C1/T:100', isDirect: false, mentionedBot: true })
    await provider.inbound(installation.id, { text: 'in other thread', conversationKey: 'C1/T:200', isDirect: false, mentionedBot: true })
    await provider.waitForSends(3)
    expect(new Set(h.chat.sends.map(s => s.chatSessionId)).size).toBe(3)
    expect(provider.sent.map(s => [s.conversationKey, s.text]).sort()).toEqual([
      ['C1/T:100', 'echo: in thread'], ['C1/T:200', 'echo: in other thread'], ['dm:1', 'echo: in dm'],
    ])
  })

  it('two users in one thread get private chats but replies land in the same thread', async () => {
    const { h, provider, installation } = await setup()
    await h.service.bindUser(owner, installation.id, 'ext_owner', 'user_owner' as never)
    h.chat.respond = (text, chat) => `${chat.ownerId}: ${text}`
    await provider.inbound(installation.id, { text: 'a', conversationKey: 'C1/T:1', isDirect: false, mentionedBot: true })
    await provider.inbound(installation.id, { text: 'b', conversationKey: 'C1/T:1', isDirect: false, mentionedBot: true, externalUserId: 'ext_owner' })
    await provider.waitForSends(2)
    expect(h.chat.chats.size).toBe(2)
    expect(provider.sent.every(s => s.conversationKey === 'C1/T:1')).toBe(true)
    expect(provider.sent.map(s => s.text).sort()).toEqual(['user_member: a', 'user_owner: b'])
  })

  it('posts a notice for terminal run failures but not for pending auto-retries', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: 'hello' })
    const base = { trigger: { kind: 'chat', chatSessionId: 'chat_1', messageId: 'm' }, attempt: 1, maxAttempts: 2 } as unknown as Run
    h.ctx.emit('team/run-changed', { ...base, status: 'failed', failureReason: 'runtime_offline' } as Run, { ...base, status: 'running' } as Run)
    h.ctx.emit('team/run-changed', { ...base, status: 'failed', failureReason: 'agent_error.unknown' } as Run, { ...base, status: 'running' } as Run)
    h.ctx.emit('team/run-changed', { ...base, status: 'cancelled', failureReason: null } as Run, { ...base, status: 'queued' } as Run)
    await provider.waitForSends(2)
    expect(provider.sent.map(s => s.text)).toEqual(['The agent run failed (agent_error.unknown).', 'The agent run was cancelled.'])
  })

  it('does not echo member-authored chat messages', async () => {
    const { h, provider, installation } = await setup()
    await provider.inbound(installation.id, { text: 'hello' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(provider.sent).toEqual([])
    expect(h.chat.sends).toHaveLength(1)
  })
})

describe('installation lookup', () => {
  it('returns installations by id', async () => {
    const { h, installation } = await setup()
    expect(h.service.getInstallation(installation.id)).toEqual(installation)
    expect(h.service.getInstallation('missing' as never)).toBeUndefined()
  })
})

describe('bindings list and agent switch (contracts v3)', () => {
  it('lists every binding to managers and only their own rows to members', async () => {
    const { h, installation } = await setup()
    await h.service.bindUser(owner, installation.id, 'ext_owner', 'user_owner' as never)
    const rows = h.service.bindings(owner, installation.id)
    expect(rows.map(r => [r.externalUserId, r.userId])).toEqual([['ext_member', MEMBER], ['ext_owner', 'user_owner']])
    for (const r of rows) {
      expect(r.installationId).toBe(installation.id)
      expect(Number.isNaN(Date.parse(r.boundAt))).toBe(false)
    }
    expect(h.service.bindings(member, installation.id).map(r => r.externalUserId)).toEqual(['ext_member'])
    expect(() => h.service.bindings({ kind: 'user', userId: OUTSIDER }, installation.id)).toThrow(TeamError)
    expect(() => h.service.bindings(owner, 'chi_missing' as never)).toThrow(/not found/)
    await h.service.unbindUser(owner, installation.id, 'ext_member')
    expect(h.service.bindings(owner, installation.id).map(r => r.externalUserId)).toEqual(['ext_owner'])
  })

  it('setAgent re-points the bot for managers, keeps bindings, and starts a fresh chat on the next message', async () => {
    const { h, provider, installation } = await setup()
    const agents = new Map([
      ['agent_1', { id: 'agent_1', workspaceId: WS, archived: false }],
      ['agent_2', { id: 'agent_2', workspaceId: WS, archived: false }],
      ['agent_old', { id: 'agent_old', workspaceId: WS, archived: true }],
      ['agent_far', { id: 'agent_far', workspaceId: 'ws_2', archived: false }],
    ])
    h.ctx.provide('teamAgents', { getAgent: (id: string) => agents.get(id) } as never)
    await provider.inbound(installation.id, { text: 'first' })
    const [before] = [...h.chat.chats.values()]
    expect(before!.agentId).toBe(AGENT)

    await expect(h.service.setAgent(member, installation.id, 'agent_2' as never)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(h.service.setAgent(owner, installation.id, 'agent_old' as never)).rejects.toMatchObject({ code: 'conflict' })
    await expect(h.service.setAgent(owner, installation.id, 'agent_far' as never)).rejects.toMatchObject({ code: 'not_found' })
    await expect(h.service.setAgent(owner, installation.id, 'agent_nope' as never)).rejects.toMatchObject({ code: 'not_found' })

    const updated = await h.service.setAgent(owner, installation.id, 'agent_2' as never)
    expect(updated.agentId).toBe('agent_2')
    expect(h.service.getInstallation(installation.id)?.agentId).toBe('agent_2')
    expect(h.service.boundUser(installation.id, 'ext_member')).toBe(MEMBER)
    expect(h.chat.chats.get(before!.id)!.channelBinding).toBeNull()
    // The transport was not restarted.
    expect(provider.started.get(installation.id)!.signal.aborted).toBe(false)

    await provider.inbound(installation.id, { text: 'second' })
    const after = [...h.chat.chats.values()].at(-1)!
    expect(after.id).not.toBe(before!.id)
    expect(after.agentId).toBe('agent_2')
    expect(h.chat.sends.at(-1)).toMatchObject({ chatSessionId: after.id, text: 'second' })
  })
})
