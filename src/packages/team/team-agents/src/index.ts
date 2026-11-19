/**
 * Agent definitions, squads, and the workspace skill store (`ctx.teamAgents`).
 *
 * Every mutation checks Access through `ctx.teamAccess` (and workspace
 * membership through `ctx.teamWorkspaces` when mounted) inside the operation,
 * validates against the contract zod schemas, persists through the
 * `team-agents` storage domain, and emits `team/agent-changed` /
 * `team/squad-changed` after the write.
 * @module @deepseek-ai/dsh-team-agents
 */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { AgentDefinition, Skill, Squad, TeamError, TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import type {
  AgentId, Principal, SkillId, SkillSource, SquadId, TeamAgentDirectory, UserId, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { teamAgentsDomain } from './spec.ts'
import { loadSkillFromUrl, parseSkill, selectSkillRoot, unpackArchive } from './skills.ts'
import type { FetchLike, ParsedSkill } from './skills.ts'

export { teamAgentsDomain } from './spec.ts'
export {
  classifyUrl, loadSkillFromUrl, normalizeSkillName, parseSkill, readFrontMatter, selectSkillRoot, unpackArchive, SKILL_LIMITS,
} from './skills.ts'
export type { FetchLike, ParsedSkill, SkillFiles, SkillUrlSource } from './skills.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** @deprecated `refreshSkill` is part of `TeamAgentDirectory` (contracts v2); kept as an alias for existing imports. */
export type TeamAgentDirectoryExt = TeamAgentDirectory

type AgentInput = Parameters<TeamAgentDirectory['createAgent']>[2]
type SquadInput = Parameters<TeamAgentDirectory['createSquad']>[2]
type SkillInput = Parameters<TeamAgentDirectory['upsertSkill']>[2]

/** Fields a patch may never change. */
const AGENT_IMMUTABLE = ['id', 'workspaceId', 'ownerId', 'createdAt', 'updatedAt', 'archived'] as const

export class TeamAgentDirectoryService extends Service implements TeamAgentDirectoryExt {
  static inject = ['storageDomain', 'teamAccess']

  /**
   * Fetch used for URL skill imports. A seam for tests and for hosts that
   * route outbound HTTP through a proxy; defaults to the global `fetch`.
   */
  skillFetch: FetchLike = (url, init) => globalThis.fetch(url, init)

  private domain?: Domain<typeof teamAgentsDomain>
  private tail: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context) {
    super(ctx, 'teamAgents')
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(teamAgentsDomain)
    this.ctx.effect(() => () => domain.close(), 'teamAgents.domainClose')
    this.domain = domain
  }

  // ── agents ─────────────────────────────────────────────────────────────────

  listAgents(workspaceId: WorkspaceId, principal: Principal): readonly AgentDefinition[] {
    return [...this.agents().entries()].map(([, a]) => a)
      .filter(a => a.workspaceId === workspaceId && this.ctx.teamAccess.canViewAgent(principal, a))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  getAgent(agentId: AgentId): AgentDefinition | undefined {
    return this.agents().get(agentId)
  }

  async createAgent(principal: Principal, workspaceId: WorkspaceId, input: AgentInput): Promise<AgentDefinition> {
    const userId = this.requireMemberUser(principal, workspaceId)
    return this.locked(async () => {
      const now = new Date().toISOString()
      const agent = parse(AgentDefinition, {
        ...input, id: randomUUID(), workspaceId, ownerId: userId, archived: false, createdAt: now, updatedAt: now,
      })
      this.assertAgentNameFree(agent)
      this.assertSkillsExist(workspaceId, agent.skillIds)
      await this.agents().put(agent.id, agent)
      return agent
    }, agent => this.ctx.emit('team/agent-changed', agent))
  }

  async updateAgent(principal: Principal, agentId: AgentId, patch: Partial<AgentDefinition>): Promise<AgentDefinition> {
    return this.locked(async () => {
      const current = this.requireAgent(agentId)
      if (!this.ctx.teamAccess.canEditAgent(principal, current)) throw new TeamError('forbidden', `cannot edit agent ${agentId}`)
      const immutable: ReadonlySet<string> = new Set(AGENT_IMMUTABLE)
      const clean = Object.fromEntries(Object.entries(patch).filter(([key]) => !immutable.has(key)))
      const next = parse(AgentDefinition, { ...current, ...clean, updatedAt: new Date().toISOString() })
      this.assertAgentNameFree(next)
      this.assertSkillsExist(next.workspaceId, next.skillIds)
      await this.agents().put(next.id, next)
      return next
    }, agent => this.ctx.emit('team/agent-changed', agent))
  }

  async setArchived(principal: Principal, agentId: AgentId, archived: boolean): Promise<void> {
    const agent = await this.locked(async () => {
      const current = this.requireAgent(agentId)
      if (!this.ctx.teamAccess.canEditAgent(principal, current)) throw new TeamError('forbidden', `cannot archive agent ${agentId}`)
      if (current.archived === archived) return current
      if (!archived) this.assertAgentNameFree({ ...current, archived: false })
      const next = { ...current, archived, updatedAt: new Date().toISOString() }
      await this.agents().put(next.id, next)
      return next
    }, agent => this.ctx.emit('team/agent-changed', agent))
    if (!archived) return
    // Archiving cancels every unfinished run of the agent. The archive is
    // already durable, so the queue also refuses new enqueues for it.
    const runs = this.ctx.get('teamRuns')
    if (runs === undefined) return
    // Bounded: each pass cancels one page; a run finishing concurrently is skipped.
    for (let pass = 0; pass < 1000; pass++) {
      const page = runs.list({ workspaceId: agent.workspaceId, agentId: agent.id, active: true })
      if (page.items.length === 0) break
      for (const run of page.items) {
        try {
          await runs.cancel(principal, run.id)
        } catch (error) {
          // A run that finished concurrently is fine; anything else is surfaced.
          if (!(error instanceof TeamError && error.code === 'conflict')) throw error
        }
      }
    }
  }

  // ── squads ─────────────────────────────────────────────────────────────────

  listSquads(workspaceId: WorkspaceId): readonly Squad[] {
    return [...this.squads().entries()].map(([, s]) => s)
      .filter(s => s.workspaceId === workspaceId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  }

  getSquad(squadId: SquadId): Squad | undefined {
    return this.squads().get(squadId)
  }

  async createSquad(principal: Principal, workspaceId: WorkspaceId, input: SquadInput): Promise<Squad> {
    const userId = this.requireMemberUser(principal, workspaceId)
    return this.locked(async () => {
      const squad = parse(Squad, {
        ...input, id: randomUUID(), workspaceId, createdBy: userId, archived: false, createdAt: new Date().toISOString(),
      })
      this.assertSquadValid(squad)
      await this.squads().put(squad.id, squad)
      return squad
    }, squad => this.ctx.emit('team/squad-changed', squad))
  }

  async updateSquad(principal: Principal, squadId: SquadId, patch: Partial<Pick<Squad, 'name' | 'leaderAgentId' | 'members' | 'instructions'>>): Promise<Squad> {
    return this.locked(async () => {
      const current = this.requireSquad(squadId)
      this.requireSquadEditor(principal, current)
      const next = parse(Squad, {
        ...current,
        ...pick(patch, ['name', 'leaderAgentId', 'members', 'instructions']),
      })
      this.assertSquadValid(next)
      await this.squads().put(next.id, next)
      return next
    }, squad => this.ctx.emit('team/squad-changed', squad))
  }

  async archiveSquad(principal: Principal, squadId: SquadId): Promise<void> {
    await this.locked(async () => {
      const current = this.requireSquad(squadId)
      this.requireSquadEditor(principal, current)
      const next = { ...current, archived: true }
      await this.squads().put(next.id, next)
      return next
    }, squad => this.ctx.emit('team/squad-changed', squad))
  }

  // ── skills ─────────────────────────────────────────────────────────────────

  listSkills(workspaceId: WorkspaceId): readonly Skill[] {
    return [...this.skills().entries()].map(([, s]) => s)
      .filter(s => s.workspaceId === workspaceId)
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  getSkill(skillId: SkillId): Skill | undefined {
    return this.skills().get(skillId)
  }

  async upsertSkill(principal: Principal, workspaceId: WorkspaceId, input: SkillInput): Promise<Skill> {
    const userId = this.requireMemberUser(principal, workspaceId)
    return this.locked(async () => this.storeSkill(userId, workspaceId, input))
  }

  async importSkill(
    principal: Principal, workspaceId: WorkspaceId, from: { kind: 'archive'; bytes: Uint8Array } | { kind: 'url'; url: string },
  ): Promise<Skill> {
    const userId = this.requireMemberUser(principal, workspaceId)
    let parsed: ParsedSkill
    let source: SkillSource
    if (from.kind === 'archive') {
      const { files, rootName } = selectSkillRoot(unpackArchive(from.bytes))
      parsed = parseSkill(files, rootName || 'skill')
      source = { kind: 'archive' }
    } else {
      parsed = await loadSkillFromUrl(from.url, this.skillFetch)
      source = { kind: 'url', url: from.url }
    }
    // Import is an upsert by name: re-importing replaces the same-name skill in place.
    return this.locked(async () => {
      const existing = this.listSkills(workspaceId).find(s => s.name === parsed.name)
      return this.storeSkill(userId, workspaceId, {
        ...(existing === undefined ? {} : { id: existing.id }),
        name: parsed.name, description: parsed.description, files: parsed.files, source,
      })
    })
  }

  async refreshSkill(principal: Principal, skillId: SkillId): Promise<Skill> {
    const skill = this.getSkill(skillId)
    if (skill === undefined) throw new TeamError('not_found', `skill ${skillId} not found`)
    const userId = this.requireMemberUser(principal, skill.workspaceId)
    if (skill.source.kind !== 'url') throw new TeamError('invalid', `skill ${skill.name} was not imported from a URL`)
    const source = skill.source
    const parsed = await loadSkillFromUrl(source.url, this.skillFetch)
    return this.locked(async () => {
      const current = this.getSkill(skillId)
      if (current === undefined) throw new TeamError('not_found', `skill ${skillId} was deleted during refresh`)
      // The stored name is kept so agent bindings and materialized dirs stay stable.
      return this.storeSkill(userId, current.workspaceId, {
        id: current.id, name: current.name, description: parsed.description, files: parsed.files, source,
      })
    })
  }

  async deleteSkill(principal: Principal, skillId: SkillId): Promise<void> {
    const skill = this.getSkill(skillId)
    if (skill === undefined) throw new TeamError('not_found', `skill ${skillId} not found`)
    this.requireMemberUser(principal, skill.workspaceId)
    const touched = await this.locked(async () => {
      await this.skills().delete(skillId)
      const changed: AgentDefinition[] = []
      for (const [, agent] of [...this.agents().entries()]) {
        if (!agent.skillIds.includes(skillId)) continue
        const next = { ...agent, skillIds: agent.skillIds.filter(id => id !== skillId), updatedAt: new Date().toISOString() }
        await this.agents().put(next.id, next)
        changed.push(next)
      }
      return changed
    })
    for (const agent of touched) this.ctx.emit('team/agent-changed', agent)
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private async storeSkill(userId: UserId, workspaceId: WorkspaceId, input: SkillInput): Promise<Skill> {
    const id = input.id ?? (randomUUID() as SkillId)
    const existing = input.id === undefined ? undefined : this.skills().get(input.id)
    if (existing !== undefined && existing.workspaceId !== workspaceId) throw new TeamError('not_found', `skill ${id} not found`)
    const skill = parse(Skill, { ...input, id, workspaceId, createdBy: existing?.createdBy ?? userId, updatedAt: new Date().toISOString() })
    const clash = this.listSkills(workspaceId).find(s => s.name === skill.name && s.id !== skill.id)
    if (clash !== undefined) throw new TeamError('conflict', `a skill named '${skill.name}' already exists`)
    await this.skills().put(skill.id, skill)
    return skill
  }

  private requireMemberUser(principal: Principal, workspaceId: WorkspaceId): UserId {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only workspace members can manage agents, squads, and skills')
    const workspaces = this.ctx.get('teamWorkspaces')
    if (workspaces !== undefined && workspaces.roleOf(workspaceId, principal.userId) === undefined) {
      throw new TeamError('forbidden', `not a member of workspace ${workspaceId}`)
    }
    return principal.userId
  }

  private requireSquadEditor(principal: Principal, squad: Squad): void {
    this.requireMemberUser(principal, squad.workspaceId)
    if (principal.kind === 'user' && principal.userId === squad.createdBy) return
    if (!this.ctx.teamAccess.canManageWorkspace(principal, squad.workspaceId)) {
      throw new TeamError('forbidden', `cannot edit squad ${squad.id}`)
    }
  }

  private assertAgentNameFree(agent: AgentDefinition): void {
    if (agent.archived) return
    const lower = agent.name.toLowerCase()
    const clash = [...this.agents().entries()].some(([, a]) =>
      a.id !== agent.id && a.workspaceId === agent.workspaceId && !a.archived && a.name.toLowerCase() === lower)
    if (clash) throw new TeamError('conflict', `an agent named '${agent.name}' already exists`)
  }

  private assertSkillsExist(workspaceId: WorkspaceId, skillIds: readonly SkillId[]): void {
    for (const id of skillIds) {
      if (this.skills().get(id)?.workspaceId !== workspaceId) throw new TeamError('invalid', `unknown skill ${id}`)
    }
  }

  private assertSquadValid(squad: Squad): void {
    const leader = this.getAgent(squad.leaderAgentId)
    if (leader === undefined || leader.workspaceId !== squad.workspaceId || leader.archived) {
      throw new TeamError('invalid', `squad leader ${squad.leaderAgentId} is not an active agent of this workspace`)
    }
    const seen = new Set<string>()
    for (const member of squad.members) {
      const key = member.kind === 'agent' ? `a:${member.agentId}` : `m:${member.userId}`
      if (seen.has(key)) throw new TeamError('invalid', 'duplicate squad member')
      seen.add(key)
      if (member.kind === 'agent') {
        if (member.agentId === squad.leaderAgentId) throw new TeamError('invalid', 'the leader is not listed as a member')
        const agent = this.getAgent(member.agentId)
        if (agent === undefined || agent.workspaceId !== squad.workspaceId) throw new TeamError('invalid', `unknown agent ${member.agentId}`)
      }
    }
  }

  private requireAgent(agentId: AgentId): AgentDefinition {
    const agent = this.agents().get(agentId)
    if (agent === undefined) throw new TeamError('not_found', `agent ${agentId} not found`)
    return agent
  }

  private requireSquad(squadId: SquadId): Squad {
    const squad = this.squads().get(squadId)
    if (squad === undefined) throw new TeamError('not_found', `squad ${squadId} not found`)
    return squad
  }

  /** Serialize read-check-write sequences; `emit` runs after the write committed and the lock is released. */
  private async locked<T>(fn: () => Promise<T>, emit?: (value: T) => void): Promise<T> {
    const result = this.tail.then(fn)
    this.tail = result.catch(() => {})
    const value = await result
    emit?.(value)
    return value
  }

  private agents(): KvTable<AgentId, AgentDefinition> {
    return this.open().table('agents')
  }

  private squads(): KvTable<SquadId, Squad> {
    return this.open().table('squads')
  }

  private skills(): KvTable<SkillId, Skill> {
    return this.open().table('skills')
  }

  private open(): Domain<typeof teamAgentsDomain> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team-agents is not initialized')
    return this.domain
  }
}

type SafeParser<T> = { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { message: string } } }

function parse<T>(schema: SafeParser<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new TeamError('invalid', result.error.message)
  return result.data
}

function pick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {}
  for (const key of keys) if (obj[key] !== undefined) out[key] = obj[key]
  return out
}

export default TeamAgentDirectoryService
