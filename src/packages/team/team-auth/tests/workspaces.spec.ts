/** Workspaces, memberships, invitations, and the owner rules, through the real service over sqlite. */
import { afterEach, describe, expect, it } from 'vitest'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import { bootIdentity, removeDir, type IdentityHarness } from './harness.ts'

let h: IdentityHarness | undefined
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

describe('team workspaces', () => {
  it('creates with slug + prefix, makes the creator owner, and rejects duplicates and bad input', async () => {
    h = await bootIdentity()
    const alice = await h.user('alice@example.com')
    const ws = await h.workspaces.create(alice.principal, { slug: 'acme', name: 'Acme', issuePrefix: 'ACM' })
    expect(ws).toMatchObject({ slug: 'acme', issuePrefix: 'ACM', context: '', archived: false })
    expect(h.workspaces.roleOf(ws.id, alice.user.id)).toBe('owner')
    expect(h.workspaces.list(alice.principal).map(w => w.id)).toEqual([ws.id])
    expect(await code(h.workspaces.create(alice.principal, { slug: 'acme', name: 'Again', issuePrefix: 'AG' }))).toBe('conflict')
    expect(await code(h.workspaces.create(alice.principal, { slug: 'Bad Slug', name: 'x', issuePrefix: 'X' }))).toBe('invalid')
    expect(await code(h.workspaces.create(alice.principal, { slug: 'ok', name: 'x', issuePrefix: 'lower' }))).toBe('invalid')
    expect(await code(h.workspaces.create({ kind: 'daemon', userId: alice.user.id, machineId: 'm' }, { slug: 'd', name: 'd', issuePrefix: 'D' })))
      .toBe('forbidden')
  })

  it('invites by email; only the invitee accepts; members cannot manage', async () => {
    h = await bootIdentity()
    const owner = await h.user('owner@example.com')
    const bob = await h.user('bob@example.com')
    const eve = await h.user('eve@example.com')
    const ws = await h.workspaces.create(owner.principal, { slug: 'team', name: 'Team', issuePrefix: 'TM' })
    const { invitationId } = await h.workspaces.invite(owner.principal, ws.id, 'BOB@example.com', 'member')
    expect(await code(h.workspaces.acceptInvitation(eve.principal, invitationId))).toBe('forbidden')
    await h.workspaces.acceptInvitation(bob.principal, invitationId)
    expect(h.workspaces.roleOf(ws.id, bob.user.id)).toBe('member')
    expect(await code(h.workspaces.acceptInvitation(bob.principal, invitationId))).toBe('not_found')
    expect(await code(h.workspaces.invite(bob.principal, ws.id, 'eve@example.com', 'member'))).toBe('forbidden')
    expect(await code(h.workspaces.invite(owner.principal, ws.id, 'eve@example.com', 'owner' as never))).toBe('invalid')
    expect(await code(h.workspaces.update(bob.principal, ws.id, { context: 'x' }))).toBe('forbidden')
    const updated = await h.workspaces.update(owner.principal, ws.id, { context: 'Shared context', issuePrefix: 'TEAM' })
    expect(updated).toMatchObject({ context: 'Shared context', issuePrefix: 'TEAM', slug: 'team' })
  })

  it('keeps at least one owner and lets only owners touch the owner role', async () => {
    h = await bootIdentity()
    const owner = await h.user('o@example.com')
    const admin = await h.user('a@example.com')
    const member = await h.user('m@example.com')
    const ws = await h.workspaces.create(owner.principal, { slug: 'own', name: 'Own', issuePrefix: 'OWN' })
    for (const [who, role] of [[admin, 'admin'], [member, 'member']] as const) {
      const inv = await h.workspaces.invite(owner.principal, ws.id, who.user.email, role)
      await h.workspaces.acceptInvitation(who.principal, inv.invitationId)
    }
    // Last owner cannot step down or leave.
    expect(await code(h.workspaces.setRole(owner.principal, ws.id, owner.user.id, 'admin'))).toBe('conflict')
    expect(await code(h.workspaces.removeMember(owner.principal, ws.id, owner.user.id))).toBe('conflict')
    // Admin cannot grant, change, or remove owner.
    expect(await code(h.workspaces.setRole(admin.principal, ws.id, member.user.id, 'owner'))).toBe('forbidden')
    expect(await code(h.workspaces.setRole(admin.principal, ws.id, owner.user.id, 'member'))).toBe('forbidden')
    expect(await code(h.workspaces.removeMember(admin.principal, ws.id, owner.user.id))).toBe('forbidden')
    // Admin manages members; member manages nobody but may leave.
    await h.workspaces.setRole(admin.principal, ws.id, member.user.id, 'admin')
    await h.workspaces.setRole(admin.principal, ws.id, member.user.id, 'member')
    expect(await code(h.workspaces.setRole(member.principal, ws.id, admin.user.id, 'member'))).toBe('forbidden')
    // Owner promotes a second owner, then may step down.
    await h.workspaces.setRole(owner.principal, ws.id, admin.user.id, 'owner')
    await h.workspaces.setRole(owner.principal, ws.id, owner.user.id, 'member')
    expect(h.workspaces.members(ws.id).filter(m => m.role === 'owner').map(m => m.userId)).toEqual([admin.user.id])
    await h.workspaces.removeMember(member.principal, ws.id, member.user.id)
    expect(h.workspaces.roleOf(ws.id, member.user.id)).toBeUndefined()
  })

  it('serializes concurrent demotions so the last owner always remains', async () => {
    h = await bootIdentity()
    const a = await h.user('a1@example.com')
    const b = await h.user('b1@example.com')
    const ws = await h.workspaces.create(a.principal, { slug: 'race', name: 'Race', issuePrefix: 'RC' })
    const inv = await h.workspaces.invite(a.principal, ws.id, b.user.email, 'admin')
    await h.workspaces.acceptInvitation(b.principal, inv.invitationId)
    await h.workspaces.setRole(a.principal, ws.id, b.user.id, 'owner')
    const results = await Promise.all([
      code(h.workspaces.setRole(a.principal, ws.id, a.user.id, 'member')),
      code(h.workspaces.setRole(b.principal, ws.id, b.user.id, 'member')),
    ])
    expect(results.sort()).toEqual(['conflict', 'ok'])
    expect(h.workspaces.members(ws.id).filter(m => m.role === 'owner')).toHaveLength(1)
  })
})
