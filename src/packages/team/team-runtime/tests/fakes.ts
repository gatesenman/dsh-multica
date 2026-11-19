/**
 * In-memory fakes of the team services WS-C consumes (`teamRuns`,
 * `teamDispatch`, `teamAuth`, `teamAgents`), mounted as ordinary Cordis
 * services so the code under test reaches them only through `ctx.*`.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import {
  AgentDefinition, Run, RUN_TRANSITIONS, TeamError,
  type AgentId, type Principal, type RunAssignment, type RunCompletion, type RunEvent, type RunFailureReason, type RunId,
  type Runtime, type RuntimeId, type UserId, type WorkspaceId, AUTO_RETRYABLE_REASONS,
} from '@deepseek-ai/dsh-team-contracts'
import TeamRuntimeService, { type Config } from '../src/index.ts'

export const OWNER = 'u_owner' as UserId
export const WORKSPACE = 'ws_1' as WorkspaceId
const ISO = '2026-10-10T00:00:00.000Z'

export function agent(id: string, provider: AgentDefinition['provider'] = 'dsh', patch: Partial<AgentDefinition> = {}): AgentDefinition {
  return AgentDefinition.parse({
    id, workspaceId: WORKSPACE, ownerId: OWNER, name: id, provider, createdAt: ISO, updatedAt: ISO, ...patch,
  })
}

/** Atomic in-memory run queue honouring `RUN_TRANSITIONS`. */
export class FakeRunQueue {
  readonly runs = new Map<RunId, Run>()
  readonly eventLog = new Map<RunId, RunEvent[]>()
  readonly claimedBy = new Map<RunId, RuntimeId[]>()
  private seq = 0

  constructor(private readonly ctx: Context, private readonly agents: FakeAgents) {}

  async enqueue(input: { agentId: AgentId; workspaceId?: WorkspaceId; runtimeId?: RuntimeId | null }): Promise<Run> {
    const run = Run.parse({
      id: `run_${++this.seq}`, workspaceId: input.workspaceId ?? WORKSPACE, agentId: input.agentId,
      trigger: { kind: 'assignment', issueId: 'is_1' }, status: 'queued', runtimeId: input.runtimeId ?? null, createdAt: ISO,
    })
    this.put(run, undefined)
    return run
  }

  get(runId: RunId): Run | undefined {
    return this.runs.get(runId)
  }

  list(): { items: Run[]; nextCursor: null } {
    return { items: [...this.runs.values()], nextCursor: null }
  }

  async claim(runtimeIds: readonly RuntimeId[], slots: number): Promise<readonly Run[]> {
    const runtimes = runtimeIds.map(id => this.ctx.get('teamRuntimes')?.get(id)).filter((r): r is Runtime => r !== undefined)
    const claimed: Run[] = []
    for (const run of this.runs.values()) {
      if (claimed.length >= slots) break
      if (run.status !== 'queued') continue
      const provider = this.agents.getAgent(run.agentId)?.provider
      const runtime = runtimes.find(r => r.workspaceId === run.workspaceId && r.provider === provider
        && (run.runtimeId === null || run.runtimeId === r.id))
      if (runtime === undefined) continue
      const next = { ...run, status: 'dispatched' as const, runtimeId: runtime.id, claimedAt: new Date().toISOString() }
      this.claimedBy.set(run.id, [...this.claimedBy.get(run.id) ?? [], runtime.id])
      this.put(next, run)
      claimed.push(next)
    }
    return claimed
  }

  async markWaitingDirectory(runId: RunId): Promise<Run> {
    return this.transition(runId, 'waiting_local_directory', {})
  }

  async markRunning(runId: RunId, info: { workdir: string; backendSessionRef: string | null }): Promise<Run> {
    return this.transition(runId, 'running', { workdir: info.workdir, backendSessionRef: info.backendSessionRef, startedAt: new Date().toISOString() })
  }

  async appendEvents(runId: RunId, events: readonly RunEvent[]): Promise<void> {
    this.eventLog.set(runId, [...this.eventLog.get(runId) ?? [], ...events])
  }

  events(runId: RunId): readonly RunEvent[] {
    return this.eventLog.get(runId) ?? []
  }

  async complete(runId: RunId, result: RunCompletion): Promise<Run> {
    return this.transition(runId, 'completed', { ...result, finishedAt: new Date().toISOString() })
  }

  async fail(runId: RunId, reason: RunFailureReason, message: string): Promise<Run> {
    const run = this.require(runId)
    if (AUTO_RETRYABLE_REASONS.has(reason) && run.attempt < run.maxAttempts) {
      const next = { ...run, status: 'queued' as const, attempt: run.attempt + 1, failureReason: reason, failureMessage: message, runtimeId: null }
      this.put(next, run)
      return next
    }
    return this.transition(runId, 'failed', { failureReason: reason, failureMessage: message, finishedAt: new Date().toISOString() })
  }

  async cancel(_principal: Principal, runId: RunId): Promise<Run> {
    return this.transition(runId, 'cancelled', { finishedAt: new Date().toISOString() })
  }

  async retry(): Promise<Run> {
    throw new TeamError('invalid', 'not supported by the fake')
  }

  async steer(_principal: Principal, runId: RunId, text: string): Promise<boolean> {
    const run = this.require(runId)
    if (run.runtimeId === null) return false
    return this.ctx.get('teamRuntimes')?.notify(run.runtimeId, { method: 'run.steer', params: { runId, text } }) ?? false
  }

  private require(runId: RunId): Run {
    const run = this.runs.get(runId)
    if (run === undefined) throw new TeamError('not_found', `run ${runId}`)
    return run
  }

  private transition(runId: RunId, status: Run['status'], patch: Partial<Run>): Run {
    const run = this.require(runId)
    if (!RUN_TRANSITIONS[run.status].includes(status)) throw new TeamError('conflict', `${run.status} → ${status}`)
    const next = Run.parse({ ...run, ...patch, status })
    this.put(next, run)
    return next
  }

  private put(run: Run, previous: Run | undefined): void {
    this.runs.set(run.id, run)
    this.ctx.emit('team/run-changed', run, previous)
  }
}

export class FakeAgents {
  readonly agents = new Map<string, AgentDefinition>()
  getAgent(id: AgentId): AgentDefinition | undefined {
    return this.agents.get(id)
  }
}

export class FakeDispatcher {
  readonly prompts = new Map<string, string>()
  readonly writtenBack: Run[] = []
  workdir: RunAssignment['workdir'] = { kind: 'fresh' }
  constructor(private readonly agents: FakeAgents) {}

  async buildAssignment(run: Run): Promise<RunAssignment> {
    const definition = this.agents.getAgent(run.agentId)
    if (definition === undefined) throw new Error(`unknown agent ${run.agentId}`)
    return {
      run, agent: definition, skills: [],
      prompt: { system: 'You are a team agent.', user: this.prompts.get(run.agentId) ?? 'Say hello.' },
      runToken: 'run-token-0123456789', serverUrl: 'http://127.0.0.1:9', workdir: this.workdir,
    }
  }

  async writeBack(run: Run): Promise<void> {
    this.writtenBack.push(run)
  }
}

/** Bearer `daemon:<userId>:<machineId>` authenticates as that daemon. */
export class FakeAuth {
  async authenticate(headers: Readonly<Record<string, string | string[] | undefined>>): Promise<Principal | null> {
    const header = headers['authorization']
    const value = Array.isArray(header) ? header[0] : header
    const match = /^Bearer daemon:([^:]+):(.*)$/.exec(value ?? '')
    if (match === null) return value?.startsWith('Bearer user:') ? { kind: 'user', userId: value.slice(12) as UserId } as Principal : null
    return { kind: 'daemon', userId: match[1], machineId: match[2] } as Principal
  }

  async ensureLocalOwner(): Promise<{ id: UserId }> {
    return { id: OWNER }
  }

  async issueDaemonToken(userId: UserId): Promise<{ token: string }> {
    return { token: `daemon:${userId}:` }
  }
}

export interface Host {
  readonly ctx: Context
  readonly runs: FakeRunQueue
  readonly agents: FakeAgents
  readonly dispatch: FakeDispatcher
  readonly registry: TeamRuntimeService
  readonly root: string
}

/** Mount storage, the fakes, and the runtime registry on a fresh root context. */
export async function mountHost(config: Config = {}, extra?: (ctx: Context) => Promise<void> | void): Promise<Host> {
  const root = mkdtempSync(join(tmpdir(), 'wsc-host-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  const agents = new FakeAgents()
  const dispatch = new FakeDispatcher(agents)
  let runs!: FakeRunQueue
  await ctx.plugin({
    name: 'fake-team-services',
    apply(fakeCtx: Context) {
      runs = new FakeRunQueue(fakeCtx, agents)
      fakeCtx.provide('teamRuns', runs)
      fakeCtx.provide('teamDispatch', dispatch)
      fakeCtx.provide('teamAuth', new FakeAuth())
      fakeCtx.provide('teamAgents', agents)
    },
  })
  await extra?.(ctx)
  await ctx.plugin(TeamRuntimeService, config)
  const registry = await waitFor(() => ctx.get('teamRuntimes') as TeamRuntimeService | undefined)
  return { ctx, runs, agents, dispatch, registry, root }
}

/** Poll until `probe` returns a defined value (real timers). */
export async function waitFor<T>(probe: () => T | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value !== undefined && value !== false) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
