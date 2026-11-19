/**
 * `ctx.teamWorkspaces`: tenant workspaces (slug, issue prefix, shared context),
 * memberships with owner/admin/member roles, and invitations over the
 * `team_workspaces` storage domain. Role rules are enforced inside each
 * operation: owners and admins manage, only owners touch the owner role, and
 * a workspace always keeps at least one owner.
 * @module @deepseek-ai/dsh-team-auth/src/workspaces
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  TeamError, Workspace as WorkspaceSchema,
  type Membership, type Principal, type TeamWorkspaceService, type UserId, type Workspace, type WorkspaceId, type WorkspaceRole,
} from '@deepseek-ai/dsh-team-contracts'
import { SerialQueue } from './crypto.ts'
import { membershipKey, workspaceDomainSpec } from './spec.ts'
import type { Invitation, TeamAuthExtension, TeamWorkspaceExtension } from './types.ts'

/** Invitation lifetime. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** Role → may manage settings and members. */
export function isManagerRole(role: WorkspaceRole | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

/**
 * Pure role-change decision shared by `setRole` and tests.
 * @param actorRole - Acting user's role (undefined when not a member).
 * @param targetRole - Target's current role.
 * @param nextRole - Requested role.
 * @param ownerCount - Owners currently in the workspace.
 * @returns null when allowed, otherwise the denial.
 */
export function roleChangeDenial(
  actorRole: WorkspaceRole | undefined, targetRole: WorkspaceRole, nextRole: WorkspaceRole, ownerCount: number,
): TeamError | null {
  if (!isManagerRole(actorRole)) return new TeamError('forbidden', 'only owners and admins manage members')
  if ((targetRole === 'owner' || nextRole === 'owner') && actorRole !== 'owner') {
    return new TeamError('forbidden', 'only owners can grant or change the owner role')
  }
  if (targetRole === 'owner' && nextRole !== 'owner' && ownerCount <= 1) {
    return new TeamError('conflict', 'a workspace must keep at least one owner')
  }
  return null
}

/** The workspace and membership service (`ctx.teamWorkspaces`). */
export class TeamWorkspaces extends Service implements TeamWorkspaceService, TeamWorkspaceExtension {
  static inject = ['storageDomain', 'teamAuth']

  private domain?: Domain<typeof workspaceDomainSpec>
  private readonly serial = new SerialQueue()

  constructor(ctx: Context) {
    super(ctx, 'teamWorkspaces')
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(workspaceDomainSpec)
    this.ctx.effect(() => () => domain.close(), 'teamWorkspaces.domainClose')
    this.domain = domain
  }

  private requireDomain(): Domain<typeof workspaceDomainSpec> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team workspace storage is not open')
    return this.domain
  }

  private get workspaces() { return this.requireDomain().table('workspaces') }
  private get memberships() { return this.requireDomain().table('memberships') }
  private get invitationTable() { return this.requireDomain().table('invitations') }

  private requireUser(principal: Principal): UserId {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only signed-in members manage workspaces')
    if (!this.ctx.teamAuth.getUser(principal.userId)) throw new TeamError('unauthenticated', 'unknown user')
    return principal.userId
  }

  private requireWorkspace(workspaceId: WorkspaceId): Workspace {
    const workspace = this.workspaces.get(workspaceId)
    if (!workspace || workspace.archived) throw new TeamError('not_found', 'unknown workspace')
    return workspace
  }

  list(principal: Principal): readonly Workspace[] {
    if (principal.kind === 'agent-run') {
      const workspace = this.workspaces.get(principal.workspaceId)
      return workspace && !workspace.archived ? [workspace] : []
    }
    const out: Workspace[] = []
    for (const [, workspace] of this.workspaces.entries()) {
      if (!workspace.archived && this.roleOf(workspace.id, principal.userId)) out.push(workspace)
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  get(workspaceId: WorkspaceId): Workspace | undefined {
    return this.workspaces.get(workspaceId)
  }

  /**
   * Find a workspace by its slug.
   * @param slug - URL slug.
   * @returns the workspace, or undefined.
   */
  getBySlug(slug: string): Workspace | undefined {
    for (const [, workspace] of this.workspaces.entries()) if (workspace.slug === slug) return workspace
    return undefined
  }

  create(principal: Principal, input: { slug: string; name: string; issuePrefix: string }): Promise<Workspace> {
    return this.serial.run(async () => {
      const userId = this.requireUser(principal)
      const now = new Date().toISOString()
      const parsed = WorkspaceSchema.safeParse({
        id: `ws_${randomUUID()}`, slug: input.slug, name: input.name, issuePrefix: input.issuePrefix, createdAt: now,
      })
      if (!parsed.success) throw new TeamError('invalid', `invalid workspace: ${parsed.error.issues.map(i => i.path.join('.')).join(', ')}`)
      if (this.getBySlug(parsed.data.slug)) throw new TeamError('conflict', `workspace slug '${parsed.data.slug}' is taken`)
      await this.workspaces.put(parsed.data.id, parsed.data)
      await this.memberships.put(membershipKey(parsed.data.id, userId), {
        workspaceId: parsed.data.id, userId, role: 'owner', joinedAt: now,
      })
      return parsed.data
    })
  }

  update(
    principal: Principal, workspaceId: WorkspaceId, patch: Partial<Pick<Workspace, 'name' | 'description' | 'context' | 'issuePrefix'>>,
  ): Promise<Workspace> {
    return this.serial.run(async () => {
      const userId = this.requireUser(principal)
      const current = this.requireWorkspace(workspaceId)
      if (!isManagerRole(this.roleOf(workspaceId, userId))) throw new TeamError('forbidden', 'only owners and admins edit workspace settings')
      const next = WorkspaceSchema.safeParse({
        ...current,
        ...patch.name === undefined ? {} : { name: patch.name },
        ...patch.description === undefined ? {} : { description: patch.description },
        ...patch.context === undefined ? {} : { context: patch.context },
        ...patch.issuePrefix === undefined ? {} : { issuePrefix: patch.issuePrefix },
      })
      if (!next.success) throw new TeamError('invalid', `invalid workspace patch: ${next.error.issues.map(i => i.path.join('.')).join(', ')}`)
      await this.workspaces.put(workspaceId, next.data)
      return next.data
    })
  }

  members(workspaceId: WorkspaceId): readonly Membership[] {
    const out: Membership[] = []
    for (const [, membership] of this.memberships.entries()) if (membership.workspaceId === workspaceId) out.push(membership)
    return out.sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.userId.localeCompare(b.userId))
  }

  roleOf(workspaceId: WorkspaceId, userId: UserId): WorkspaceRole | undefined {
    return this.memberships.get(membershipKey(workspaceId, userId))?.role
  }

  private ownerCount(workspaceId: WorkspaceId): number {
    return this.members(workspaceId).filter(member => member.role === 'owner').length
  }

  invite(
    principal: Principal, workspaceId: WorkspaceId, email: string, role: Exclude<WorkspaceRole, 'owner'>,
  ): Promise<{ invitationId: string }> {
    return this.serial.run(async () => {
      const userId = this.requireUser(principal)
      this.requireWorkspace(workspaceId)
      if (!isManagerRole(this.roleOf(workspaceId, userId))) throw new TeamError('forbidden', 'only owners and admins invite')
      if ((role as string) === 'owner') throw new TeamError('invalid', 'invite as admin or member, then promote')
      const normalized = email.trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+$/.test(normalized)) throw new TeamError('invalid', 'invalid email')
      const existingUser = (this.ctx.teamAuth as Partial<TeamAuthExtension>).findUserByEmail?.(normalized)
      if (existingUser && this.roleOf(workspaceId, existingUser.id)) throw new TeamError('conflict', 'already a member')
      const createdAt = new Date()
      const invitation: Invitation = {
        id: `inv_${randomUUID()}`, workspaceId, email: normalized, role, invitedBy: userId,
        createdAt: createdAt.toISOString(), expiresAt: new Date(createdAt.getTime() + INVITATION_TTL_MS).toISOString(),
        acceptedAt: null, revoked: false,
      }
      await this.invitationTable.put(invitation.id, invitation)
      this.ctx.logger.info('team invitation %s for %s to workspace %s', invitation.id, normalized, workspaceId)
      return { invitationId: invitation.id }
    })
  }

  invitations(workspaceId: WorkspaceId): readonly Invitation[] {
    const out: Invitation[] = []
    for (const [, invitation] of this.invitationTable.entries()) {
      if (invitation.workspaceId === workspaceId) out.push(invitation as Invitation)
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  acceptInvitation(principal: Principal, invitationId: string): Promise<void> {
    return this.serial.run(async () => {
      const userId = this.requireUser(principal)
      const invitation = this.invitationTable.get(invitationId)
      if (!invitation || invitation.revoked || invitation.acceptedAt !== null) throw new TeamError('not_found', 'unknown invitation')
      if (Date.parse(invitation.expiresAt) <= Date.now()) throw new TeamError('conflict', 'invitation expired')
      const user = this.ctx.teamAuth.getUser(userId)
      if (user?.email !== invitation.email) throw new TeamError('forbidden', 'invitation was sent to another email')
      const workspaceId = invitation.workspaceId as WorkspaceId
      this.requireWorkspace(workspaceId)
      const now = new Date().toISOString()
      if (!this.roleOf(workspaceId, userId)) {
        await this.memberships.put(membershipKey(workspaceId, userId), { workspaceId, userId, role: invitation.role, joinedAt: now })
      }
      await this.invitationTable.put(invitationId, { ...invitation, acceptedAt: now })
    })
  }

  revokeInvitation(principal: Principal, invitationId: string): Promise<void> {
    return this.serial.run(async () => {
      const userId = this.requireUser(principal)
      const invitation = this.invitationTable.get(invitationId)
      if (!invitation) throw new TeamError('not_found', 'unknown invitation')
      if (!isManagerRole(this.roleOf(invitation.workspaceId as WorkspaceId, userId))) throw new TeamError('forbidden', 'only owners and admins revoke')
      await this.invitationTable.put(invitationId, { ...invitation, revoked: true })
    })
  }

  setRole(principal: Principal, workspaceId: WorkspaceId, userId: UserId, role: WorkspaceRole): Promise<void> {
    return this.serial.run(async () => {
      const actorId = this.requireUser(principal)
      this.requireWorkspace(workspaceId)
      const target = this.memberships.get(membershipKey(workspaceId, userId))
      if (!target) throw new TeamError('not_found', 'not a member')
      const denial = roleChangeDenial(this.roleOf(workspaceId, actorId), target.role, role, this.ownerCount(workspaceId))
      if (denial) throw denial
      if (target.role === role) return
      await this.memberships.put(membershipKey(workspaceId, userId), { ...target, role })
    })
  }

  removeMember(principal: Principal, workspaceId: WorkspaceId, userId: UserId): Promise<void> {
    return this.serial.run(async () => {
      const actorId = this.requireUser(principal)
      this.requireWorkspace(workspaceId)
      const target = this.memberships.get(membershipKey(workspaceId, userId))
      if (!target) throw new TeamError('not_found', 'not a member')
      const actorRole = this.roleOf(workspaceId, actorId)
      const leaving = actorId === userId
      if (!leaving && !isManagerRole(actorRole)) throw new TeamError('forbidden', 'only owners and admins remove members')
      if (!leaving && target.role === 'owner' && actorRole !== 'owner') throw new TeamError('forbidden', 'only owners can remove an owner')
      if (target.role === 'owner' && this.ownerCount(workspaceId) <= 1) {
        throw new TeamError('conflict', 'a workspace must keep at least one owner')
      }
      await this.memberships.delete(membershipKey(workspaceId, userId))
    })
  }
}
