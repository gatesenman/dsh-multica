/** In-memory fakes of the other team-plane services plus a real storage-domain composition. */
import { vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type {
  AgentDefinition, AgentId, Autopilot, EnqueueRunInput, Issue, IssueId, Principal, Run, RunId, Runtime, Squad,
  SquadId, UserId, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import TeamAutopilotService from '../src/index.ts'

export const WS = 'ws1' as WorkspaceId
export const OWNER = 'u-owner' as UserId
export const ADMIN = 'u-admin' as UserId
export const MEMBER = 'u-member' as UserId
export const OUTSIDER = 'u-outsider' as UserId
export const AGENT = 'agent-1' as AgentId
export const PRIVATE_AGENT = 'agent-private' as AgentId
export const SQUAD = 'squad-1' as SquadId

export const user = (userId: UserId): Principal => ({ kind: 'user', userId })

const now = '2026-10-01T00:00:00.000Z'

export function agent(id: AgentId, patch: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    id, workspaceId: WS, ownerId: OWNER, name: id, description: '', instructions: '', conversationStarters: [],
    provider: 'dsh', runtimeId: null, model: null, thinkingLevel: null, skillIds: [], access: { mode: 'workspace' },
    maxConcurrentRuns: 6, envCredentialRefs: {}, extraCliArgs: [], mcpServers: [], archived: false,
    createdAt: now, updatedAt: now, ...patch,
  }
}

/** Fakes + recorded calls. */
export class Fakes {
  roles = new Map<UserId, 'owner' | 'admin' | 'member'>([[OWNER, 'owner'], [ADMIN, 'admin'], [MEMBER, 'member']])
  agents = new Map<AgentId, AgentDefinition>([
    [AGENT, agent(AGENT)],
    [PRIVATE_AGENT, agent(PRIVATE_AGENT, { access: { mode: 'owner-only' } })],
  ])
  squads = new Map<SquadId, Squad>([[SQUAD, {
    id: SQUAD, workspaceId: WS, name: 'Squad', leaderAgentId: AGENT, members: [], instructions: '', createdBy: OWNER,
    archived: false, createdAt: now,
  }]])
  runtimes: Runtime[] = [{
    id: 'rt-1' as never, workspaceId: WS, ownerId: OWNER, machineId: 'm1' as never, machineLabel: 'laptop', provider: 'dsh',
    profileName: null, cliVersion: null, visibility: 'public', availability: 'online', lastHeartbeatAt: now,
    maxConcurrentRuns: 20, models: [],
  }]
  issues: Issue[] = []
  createIssueCalls: { principal: Principal; input: Record<string, unknown> }[] = []
  enqueued: (EnqueueRunInput & { runId: RunId })[] = []
  secrets = new Map<string, string>()
  boardFails = false

  constructor(private readonly ctx: Context) {}

  install(options: { webServer?: boolean } = {}): void {
    this.ctx.provide('teamWorkspaces', { roleOf: (_ws: WorkspaceId, userId: UserId) => this.roles.get(userId) } as never)
    this.ctx.provide('teamAccess', {
      canManageWorkspace: (p: Principal) => p.kind === 'user' && ['owner', 'admin'].includes(this.roles.get(p.userId) ?? ''),
      canRunAgent: (p: Principal, a: AgentDefinition) => p.kind === 'user'
        && (a.access.mode === 'workspace' || (a.access.mode === 'owner-only' && a.ownerId === p.userId)
          || (a.access.mode === 'members' && a.access.userIds.includes(p.userId))),
    } as never)
    this.ctx.provide('teamAgents', {
      getAgent: (id: AgentId) => this.agents.get(id),
      getSquad: (id: SquadId) => this.squads.get(id),
    } as never)
    this.ctx.provide('teamRuntimes', {
      get: (id: string) => this.runtimes.find(r => r.id === id),
      list: () => this.runtimes,
    } as never)
    this.ctx.provide('teamBoard', {
      createIssue: async (principal: Principal, workspaceId: WorkspaceId, input: Record<string, unknown>) => {
        if (this.boardFails) throw new Error('board down')
        this.createIssueCalls.push({ principal, input })
        const issue = {
          id: `issue-${String(this.issues.length + 1)}` as IssueId, workspaceId, number: this.issues.length + 1,
          title: input['title'], status: 'todo',
        } as unknown as Issue
        this.issues.push(issue)
        return issue
      },
    } as never)
    this.ctx.provide('teamRuns', {
      enqueue: async (input: EnqueueRunInput) => {
        const runId = `run-${String(this.enqueued.length + 1)}` as RunId
        this.enqueued.push({ ...input, runId })
        return { id: runId, status: 'queued', trigger: input.trigger, agentId: input.agentId } as unknown as Run
      },
    } as never)
    this.ctx.provide('credentials', {
      resolve: async (ref: string) => this.secrets.has(ref) ? { value: this.secrets.get(ref)!, source: 'memory' } : undefined,
      set: async (ref: string, value: string) => { this.secrets.set(ref, value) },
      unset: async (ref: string) => { this.secrets.delete(ref) },
    } as never)
    if (options.webServer !== false) this.ctx.provide('webServer', { register: () => () => {} } as never)
  }

  /** Emit a terminal run change, as the run queue would. */
  finishRun(run: Partial<Run> & { id: RunId; trigger: Run['trigger'] }, status: 'completed' | 'failed' | 'cancelled'): void {
    this.ctx.emit('team/run-changed', { failureReason: status === 'failed' ? 'timeout' : null, ...run, status } as Run, undefined)
  }
}

/** Boot storage + fakes + the autopilot service; `pool` survives restarts. */
export async function boot(pool = new MemoryMediaPool(), options: { now?: () => number; fakes?: (f: Fakes) => void } = {}) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const fakes = new Fakes(ctx)
  fakes.install()
  options.fakes?.(fakes)
  const clock = options.now
  if (clock !== undefined) vi.spyOn(TeamAutopilotService.prototype, 'now').mockImplementation(() => clock())
  const fiber = await ctx.plugin(TeamAutopilotService, { scheduler: false })
  await fiber.await()
  const service = ctx.get('teamAutopilots') as unknown as TeamAutopilotService
  return { ctx, fiber, service, fakes, pool, settle: async () => { await service.whenIdle() } }
}

export function autopilotInput(patch: Partial<Autopilot> = {}): Parameters<TeamAutopilotService['create']>[2] {
  return {
    name: 'Nightly triage',
    runbook: 'Triage new issues.',
    assignee: { kind: 'agent', agentId: AGENT },
    projectId: null,
    mode: 'create_issue',
    subscriberIds: [],
    collaboratorIds: [],
    triggers: [],
    ...patch,
  }
}

export function webhookTrigger(id: string, patch: Record<string, unknown> = {}): Autopilot['triggers'][number] {
  return { id, kind: 'webhook', tokenHash: 'x'.repeat(16), tokenHint: '', signingSecretRef: null, filters: [], enabled: true, ...patch } as never
}

export function scheduleTrigger(id: string, cron: string, timeZone: string): Autopilot['triggers'][number] {
  return { id, kind: 'schedule', cron, timeZone, enabled: true } as never
}
