/**
 * Role matrix and agent Access: roles govern settings only; running an agent
 * follows its Access and owner/admin never bypass it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentDefinition, AgentId, Principal, Runtime, UserId, WorkspaceId, WorkspaceRole } from '@deepseek-ai/dsh-team-contracts'
import { roleChangeDenial, userMayRun } from '../src/index.ts'
import { bootIdentity, removeDir, type IdentityHarness } from './harness.ts'

const roles: (WorkspaceRole | undefined)[] = ['owner', 'admin', 'member', undefined]

describe('role change matrix (pure)', () => {
  const cases: [WorkspaceRole | undefined, WorkspaceRole, WorkspaceRole, number, string | null][] = [
    // actor, target current, next, owners, expected denial code
    ['owner', 'member', 'admin', 1, null],
    ['owner', 'member', 'owner', 1, null],
    ['owner', 'owner', 'admin', 2, null],
    ['owner', 'owner', 'member', 1, 'conflict'],
    ['admin', 'member', 'admin', 1, null],
    ['admin', 'admin', 'member', 1, null],
    ['admin', 'member', 'owner', 1, 'forbidden'],
    ['admin', 'owner', 'member', 2, 'forbidden'],
    ['member', 'member', 'admin', 1, 'forbidden'],
    [undefined, 'member', 'admin', 1, 'forbidden'],
  ]
  it.each(cases)('actor %s changes %s → %s with %d owner(s) ⇒ %s', (actor, target, next, owners, expected) => {
    expect(roleChangeDenial(actor, target, next, owners)?.code ?? null).toBe(expected)
  })
})

describe('Access matrix (pure)', () => {
  const owner = 'u-owner' as UserId
  const other = 'u-other' as UserId
  const listed = 'u-listed' as UserId
  const modes: Record<string, AgentDefinition['access']> = {
    'owner-only': { mode: 'owner-only' },
    workspace: { mode: 'workspace' },
    members: { mode: 'members', userIds: [listed] },
  }
  it('role never widens Access; non-members never run', () => {
    for (const role of roles) {
      for (const [modeName, access] of Object.entries(modes)) {
        const agent = { ownerId: owner, access }
        const expectOther = role !== undefined && modeName === 'workspace'
        expect(userMayRun(other, role, agent), `${role ?? 'non-member'} other on ${modeName}`).toBe(expectOther)
        expect(userMayRun(owner, role, agent), `${role ?? 'non-member'} owner on ${modeName}`).toBe(role !== undefined)
        expect(userMayRun(listed, role, agent), `${role ?? 'non-member'} listed on ${modeName}`)
          .toBe(role !== undefined && modeName !== 'owner-only')
      }
    }
  })
  it('archived agents never run', () => {
    expect(userMayRun(owner, 'owner', { ownerId: owner, access: { mode: 'workspace' }, archived: true })).toBe(false)
  })
})

describe('TeamAccess service', () => {
  let h: IdentityHarness | undefined
  afterEach(async () => {
    await h?.dispose()
    if (h) await removeDir(h.dir)
    h = undefined
  })

  const agentOf = (workspaceId: WorkspaceId, ownerId: UserId, access: AgentDefinition['access']): AgentDefinition => ({
    id: `agt-${Math.random()}` as AgentId, workspaceId, ownerId, name: 'Rev', description: '', instructions: '', conversationStarters: [],
    provider: 'dsh', runtimeId: null, model: null, thinkingLevel: null, skillIds: [], access, maxConcurrentRuns: 6,
    envCredentialRefs: {}, extraCliArgs: [], mcpServers: [], archived: false,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  })

  it('admin cannot run an owner-only agent but can manage the workspace and edit it', async () => {
    h = await bootIdentity()
    const owner = await h.user('owner@example.com')
    const admin = await h.user('admin@example.com')
    const member = await h.user('member@example.com')
    const outsider = await h.user('outsider@example.com')
    const ws = await h.workspaces.create(owner.principal, { slug: 'acme', name: 'Acme', issuePrefix: 'ACM' })
    for (const [who, role] of [[admin, 'admin'], [member, 'member']] as const) {
      const { invitationId } = await h.workspaces.invite(owner.principal, ws.id, who.user.email, role)
      await h.workspaces.acceptInvitation(who.principal, invitationId)
    }
    const ownerOnly = agentOf(ws.id, owner.user.id, { mode: 'owner-only' })
    expect(h.access.canRunAgent(owner.principal, ownerOnly)).toBe(true)
    expect(h.access.canRunAgent(admin.principal, ownerOnly)).toBe(false)
    expect(h.access.canRunAgent(member.principal, ownerOnly)).toBe(false)
    expect(h.access.canEditAgent(admin.principal, ownerOnly)).toBe(true)
    expect(h.access.canEditAgent(member.principal, ownerOnly)).toBe(false)
    expect(h.access.canManageWorkspace(admin.principal, ws.id)).toBe(true)
    expect(h.access.canManageWorkspace(member.principal, ws.id)).toBe(false)

    const shared = agentOf(ws.id, owner.user.id, { mode: 'workspace' })
    expect(h.access.canRunAgent(member.principal, shared)).toBe(true)
    expect(h.access.canRunAgent(outsider.principal, shared)).toBe(false)
    expect(h.access.canViewAgent(outsider.principal, shared)).toBe(false)

    const specific = agentOf(ws.id, owner.user.id, { mode: 'members', userIds: [member.user.id] })
    expect(h.access.canRunAgent(member.principal, specific)).toBe(true)
    expect(h.access.canRunAgent(admin.principal, specific)).toBe(false)

    const daemon: Principal = { kind: 'daemon', userId: owner.user.id, machineId: 'm1' }
    expect(h.access.canRunAgent(daemon, shared)).toBe(false)
  })

  it('agent-run principals carry their owner Access, never more', async () => {
    h = await bootIdentity()
    const owner = await h.user('o@example.com')
    const member = await h.user('m@example.com')
    const ws = await h.workspaces.create(owner.principal, { slug: 'w', name: 'W', issuePrefix: 'W' })
    const inv = await h.workspaces.invite(owner.principal, ws.id, member.user.email, 'member')
    await h.workspaces.acceptInvitation(member.principal, inv.invitationId)
    const ownersPrivate = agentOf(ws.id, owner.user.id, { mode: 'owner-only' })
    const ownersLeader = agentOf(ws.id, owner.user.id, { mode: 'workspace' })
    const membersAgent = agentOf(ws.id, member.user.id, { mode: 'workspace' })
    const agents = new Map([ownersPrivate, ownersLeader, membersAgent].map(agent => [agent.id, agent]))
    h.ctx.provide('teamAgents', { getAgent: (id: AgentId) => agents.get(id) } as never)
    await new Promise(resolve => setTimeout(resolve, 10))
    const asRun = (agent: AgentDefinition): Principal => ({ kind: 'agent-run', agentId: agent.id, runId: 'r1', workspaceId: ws.id })
    expect(h.access.canRunAgent(asRun(ownersLeader), ownersPrivate)).toBe(true)
    expect(h.access.canRunAgent(asRun(membersAgent), ownersPrivate)).toBe(false)
    expect(h.access.canRunAgent(asRun(membersAgent), ownersLeader)).toBe(true)
    expect(h.access.canRunAgent({ kind: 'agent-run', agentId: ownersLeader.id, runId: 'r', workspaceId: 'other' as WorkspaceId }, ownersLeader))
      .toBe(false)
  })

  it('private runtimes serve only their owner; daemons only their own', async () => {
    h = await bootIdentity()
    const owner = await h.user('o2@example.com')
    const admin = await h.user('a2@example.com')
    const ws = await h.workspaces.create(owner.principal, { slug: 'rt', name: 'RT', issuePrefix: 'RT' })
    const inv = await h.workspaces.invite(owner.principal, ws.id, admin.user.email, 'admin')
    await h.workspaces.acceptInvitation(admin.principal, inv.invitationId)
    const runtime = { workspaceId: ws.id, ownerId: owner.user.id, visibility: 'private' } as Runtime
    expect(h.access.canUseRuntime(owner.principal, runtime)).toBe(true)
    expect(h.access.canUseRuntime(admin.principal, runtime)).toBe(false)
    expect(h.access.canUseRuntime(admin.principal, { ...runtime, visibility: 'public' })).toBe(true)
    expect(h.access.canUseRuntime({ kind: 'daemon', userId: owner.user.id, machineId: 'x' }, runtime)).toBe(true)
    expect(h.access.canUseRuntime({ kind: 'daemon', userId: admin.user.id, machineId: 'x' }, runtime)).toBe(false)
  })
})
