/**
 * `ctx.teamAccess`: the single policy point. Decisions are pure reads of the
 * workspace membership table (and, for agent-run principals, the acting
 * agent's owner through the optional `teamAgents` directory). Workspace roles
 * govern settings only; running an agent follows the agent's Access and is
 * never bypassed by owner or admin.
 * @module @deepseek-ai/dsh-team-auth/src/access
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {
  AgentAccess, AgentDefinition, Principal, Runtime, TeamAccessPolicy, UserId, WorkspaceId, WorkspaceRole,
} from '@deepseek-ai/dsh-team-contracts'

/**
 * Pure Access decision for a human: may `userId` (holding `role` in the
 * agent's workspace) run an agent with this owner and Access?
 * @param userId - Acting user.
 * @param role - The user's role in the agent's workspace; undefined when not a member.
 * @param agent - Owner and Access of the agent.
 * @returns whether the run is allowed. Role never widens the answer.
 */
export function userMayRun(
  userId: UserId,
  role: WorkspaceRole | undefined,
  agent: { readonly ownerId: UserId; readonly access: AgentAccess; readonly archived?: boolean },
): boolean {
  if (role === undefined || agent.archived === true) return false
  switch (agent.access.mode) {
    case 'owner-only': return agent.ownerId === userId
    case 'workspace': return true
    case 'members': return agent.ownerId === userId || agent.access.userIds.includes(userId)
  }
}

/** The Access policy service (`ctx.teamAccess`). */
export class TeamAccess extends Service implements TeamAccessPolicy {
  static inject = ['teamWorkspaces']

  constructor(ctx: Context) {
    super(ctx, 'teamAccess')
  }

  private role(principal: Principal, workspaceId: WorkspaceId): WorkspaceRole | undefined {
    if (principal.kind !== 'user') return undefined
    return this.ctx.teamWorkspaces.roleOf(workspaceId, principal.userId)
  }

  /**
   * Whether a principal may read and write the workspace's work graph.
   * Members of any role and run tokens of that workspace qualify; daemons do not.
   * @param principal - Acting principal.
   * @param workspaceId - Target workspace.
   * @returns the decision.
   */
  canAccessWorkspace(principal: Principal, workspaceId: WorkspaceId): boolean {
    if (principal.kind === 'agent-run') return principal.workspaceId === workspaceId
    return this.role(principal, workspaceId) !== undefined
  }

  canManageWorkspace(principal: Principal, workspaceId: WorkspaceId): boolean {
    const role = this.role(principal, workspaceId)
    return role === 'owner' || role === 'admin'
  }

  canViewAgent(principal: Principal, agent: AgentDefinition): boolean {
    return this.canAccessWorkspace(principal, agent.workspaceId)
  }

  canEditAgent(principal: Principal, agent: AgentDefinition): boolean {
    if (principal.kind !== 'user') return false
    const role = this.role(principal, agent.workspaceId)
    if (role === undefined) return false
    return agent.ownerId === principal.userId || role === 'owner' || role === 'admin'
  }

  canRunAgent(principal: Principal, agent: AgentDefinition): boolean {
    if (agent.archived) return false
    switch (principal.kind) {
      case 'user':
        return userMayRun(principal.userId, this.role(principal, agent.workspaceId), agent)
      case 'agent-run': {
        // An agent acting inside a run carries its owner's Access, never more.
        if (principal.workspaceId !== agent.workspaceId) return false
        if (agent.access.mode === 'workspace') return true
        const acting = this.ctx.get('teamAgents')?.getAgent(principal.agentId)
        if (!acting || acting.workspaceId !== agent.workspaceId) return false
        return userMayRun(acting.ownerId, this.ctx.teamWorkspaces.roleOf(agent.workspaceId, acting.ownerId), agent)
      }
      case 'daemon':
        return false
    }
  }

  canUseRuntime(principal: Principal, runtime: Runtime): boolean {
    switch (principal.kind) {
      case 'daemon':
        return principal.userId === runtime.ownerId
      case 'agent-run':
        return principal.workspaceId === runtime.workspaceId && runtime.visibility === 'public'
      case 'user':
        if (this.role(principal, runtime.workspaceId) === undefined) return false
        return runtime.visibility === 'public' || runtime.ownerId === principal.userId
    }
  }
}
