/**
 * Durable run queue and run state machine (`ctx.teamRuns`).
 *
 * Every mutation runs inside one in-process lock, validates the move against
 * the contract `RUN_TRANSITIONS` table, persists through the `team-runs`
 * storage domain, and only then emits `team/run-changed` (commit point).
 * Claiming is atomic with respect to every other queue operation and honours
 * the agent's `maxConcurrentRuns` and the runtime's `maxConcurrentRuns`.
 * @module @deepseek-ai/dsh-team-runs
 */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { RUNTIME_TIMING, TeamError, TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import type {
  AgentDefinition, EnqueueRunInput, IssueId, Page, Principal, Run, RunCompletion, RunEvent, RunFailureReason, RunId,
  RunListFilter, RunStatus, RunTrigger, Runtime, RuntimeId, TeamRunQueue,
} from '@deepseek-ai/dsh-team-contracts'
import { teamRunsDomain } from './spec.ts'
import type { RunLogRecord } from './spec.ts'
import {
  assertTransition, isActive, isTerminal, mergeTriggers, PENDING_STATUSES, shouldAutoRetry, SLOT_HOLDING_STATUSES,
  triggerChatSessionId, triggerIssueId,
} from './transitions.ts'

export {
  assertTransition, canTransition, isActive, isTerminal, mergeTriggers, shouldAutoRetry, triggerChatSessionId,
  triggerCommentIds, triggerIssueId, PENDING_STATUSES, SLOT_HOLDING_STATUSES,
} from './transitions.ts'
export { teamRunsDomain, RunLogRecord } from './spec.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** Default runtime concurrency when the runtime registry does not know the runtime. */
const DEFAULT_RUNTIME_CONCURRENCY = 20
const PAGE_SIZE = 50

export interface Config {
  /** A queued run never claimed within this window fails with `queued_expired`. */
  queuedExpiryMs?: number
  /** Default `maxAttempts` for new runs (auto-retry ceiling). */
  maxAttempts?: number
  /** Delay before an auto-retry becomes claimable (the retry is `deferred` until then). */
  retryDelayMs?: number
  /** A run dispatched but never started within this window fails with `runtime_offline`. */
  dispatchedTimeoutMs?: number
  /** Housekeeping cadence (deferred promotion, expiry, dispatched timeouts); 0 disables the timer. */
  sweepIntervalMs?: number
  /** Per-run execution-log cap; older events are dropped first. */
  maxEventsPerRun?: number
}

/** Post-commit work collected inside the lock and run after it is released. */
type After = () => void | Promise<void>

/**
 * The host-side run queue. Board and runtime services are optional peers read
 * through `ctx.get`: without a board, failed runs simply do not move issue
 * status; without a runtime registry, runs are only claimable by their pinned
 * runtime and no `runs.available` push is sent.
 */
export class TeamRunQueueService extends Service implements TeamRunQueue {
  static inject = ['storageDomain', 'teamAgents', 'teamAccess']

  static Config: z<Config> = z.object({
    queuedExpiryMs: z.number().min(1000).default(2 * 60 * 60 * 1000),
    maxAttempts: z.number().step(1).min(1).max(10).default(2),
    retryDelayMs: z.number().min(0).default(10_000),
    dispatchedTimeoutMs: z.number().min(1000).default(RUNTIME_TIMING.dispatchedTimeoutMs),
    sweepIntervalMs: z.number().min(0).default(15_000),
    maxEventsPerRun: z.number().step(1).min(10).default(10_000),
  })

  private domain?: Domain<typeof teamRunsDomain>
  private tail: Promise<unknown> = Promise.resolve()
  private readonly config: Required<Config>
  /** Last issued `createdAt` (ms); creation stamps are strictly increasing so FIFO order is total. */
  private lastCreated = 0

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'teamRuns')
    this.config = {
      queuedExpiryMs: config.queuedExpiryMs ?? 2 * 60 * 60 * 1000,
      maxAttempts: config.maxAttempts ?? 2,
      retryDelayMs: config.retryDelayMs ?? 10_000,
      dispatchedTimeoutMs: config.dispatchedTimeoutMs ?? RUNTIME_TIMING.dispatchedTimeoutMs,
      sweepIntervalMs: config.sweepIntervalMs ?? 15_000,
      maxEventsPerRun: config.maxEventsPerRun ?? 10_000,
    }
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(teamRunsDomain)
    this.ctx.effect(() => () => domain.close(), 'teamRuns.domainClose')
    this.domain = domain
    for (const [, run] of domain.table('runs').entries()) this.lastCreated = Math.max(this.lastCreated, Date.parse(run.createdAt))
    if (this.config.sweepIntervalMs > 0) {
      this.ctx.effect(() => {
        const timer = setInterval(() => {
          this.sweep().catch((error: unknown) => this.ctx.logger.warn(`team-runs sweep failed: ${String(error)}`))
        }, this.config.sweepIntervalMs)
        timer.unref?.()
        return () => clearInterval(timer)
      }, 'teamRuns.sweep')
    }
  }

  // ── reads ──────────────────────────────────────────────────────────────────

  get(runId: RunId): Run | undefined {
    return this.runs().get(runId)
  }

  list(filter: RunListFilter): Page<Run> {
    const matches = [...this.runs().entries()]
      .map(([, run]) => run)
      .filter(run => run.workspaceId === filter.workspaceId)
      .filter(run => filter.agentId === undefined || run.agentId === filter.agentId)
      .filter(run => filter.issueId === undefined || this.issueOf(run) === filter.issueId)
      .filter(run => filter.chatSessionId === undefined || triggerChatSessionId(run.trigger) === filter.chatSessionId)
      .filter(run => filter.active === undefined || isActive(run.status) === filter.active)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    const offset = filter.cursor === undefined ? 0 : Number.parseInt(filter.cursor, 10)
    if (!Number.isInteger(offset) || offset < 0) throw new TeamError('invalid', `bad cursor '${filter.cursor}'`)
    const items = matches.slice(offset, offset + PAGE_SIZE)
    const next = offset + PAGE_SIZE < matches.length ? String(offset + PAGE_SIZE) : null
    return { items, nextCursor: next }
  }

  events(runId: RunId, options: { afterIndex?: number } = {}): readonly RunEvent[] {
    const log = this.logs().get(runId)
    if (log === undefined) return []
    const after = options.afterIndex ?? -1
    // Indices are absolute (dropped head events still count).
    return log.events.filter((_, i) => i + log.dropped > after)
  }

  /**
   * The issue a run works on, following `retry` triggers back to the
   * original run.
   * @param run - Run to inspect.
   * @returns the issue id, or null for chat / issue-less runs.
   */
  issueOf(run: Run): IssueId | null {
    return this.issueOfTrigger(run.trigger)
  }

  private issueOfTrigger(trigger: RunTrigger): IssueId | null {
    let current: RunTrigger | undefined = trigger
    for (let hops = 0; current !== undefined && hops < 32; hops++) {
      if (current.kind !== 'retry') return triggerIssueId(current)
      current = this.runs().get(current.previousRunId)?.trigger
    }
    return null
  }

  // ── enqueue / claim ────────────────────────────────────────────────────────

  async enqueue(input: EnqueueRunInput): Promise<Run> {
    return this.locked(async (after) => {
      const agent = this.requireAgent(input.agentId)
      if (agent.workspaceId !== input.workspaceId) {
        throw new TeamError('invalid', `agent ${agent.id} is not in workspace ${input.workspaceId}`)
      }
      if (agent.archived) throw new TeamError('conflict', `agent ${agent.id} is archived`)
      const now = this.now()
      const issueId = this.issueOfTrigger(input.trigger)
      if (issueId !== null) {
        // Dedup / coalescing: one waiting run per agent + issue.
        const pending = [...this.runs().entries()].map(([, r]) => r).find(r =>
          r.agentId === input.agentId && PENDING_STATUSES.has(r.status) && this.issueOf(r) === issueId)
        if (pending !== undefined) {
          const trigger = mergeTriggers(pending.trigger, input.trigger)
          if (trigger === pending.trigger) return pending
          const next = { ...pending, trigger }
          await this.put(next, pending, after)
          return next
        }
      }
      const notBefore = input.notBefore ?? null
      const status: RunStatus = notBefore !== null && Date.parse(notBefore) > now ? 'deferred' : 'queued'
      const run: Run = {
        id: randomUUID() as RunId,
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        trigger: input.trigger,
        status,
        runtimeId: input.runtimeId ?? agent.runtimeId ?? null,
        attempt: 1,
        maxAttempts: this.config.maxAttempts,
        failureReason: null,
        failureMessage: null,
        backendSessionRef: null,
        workdir: null,
        notBefore,
        createdAt: iso(this.createdStamp(now)),
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        usage: null,
        resultSummary: null,
      }
      await this.put(run, undefined, after)
      if (status === 'queued') after.push(() => this.announce(run, agent))
      return run
    })
  }

  async claim(runtimeIds: readonly RuntimeId[], slots: number): Promise<readonly Run[]> {
    if (!Number.isInteger(slots) || slots < 1) throw new TeamError('invalid', 'slots must be a positive integer')
    return this.locked(async (after) => {
      await this.sweepLocked(after)
      const registry = this.ctx.get('teamRuntimes')
      const all = [...this.runs().entries()].map(([, r]) => r)
      const agentLoad = new Map<string, number>()
      const runtimeLoad = new Map<string, number>()
      for (const run of all) {
        if (!SLOT_HOLDING_STATUSES.has(run.status)) continue
        agentLoad.set(run.agentId, (agentLoad.get(run.agentId) ?? 0) + 1)
        if (run.runtimeId !== null) runtimeLoad.set(run.runtimeId, (runtimeLoad.get(run.runtimeId) ?? 0) + 1)
      }
      const queued = all.filter(r => r.status === 'queued')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      const claimed: Run[] = []
      const now = this.now()
      for (const run of queued) {
        if (claimed.length >= slots) break
        const agent = this.ctx.teamAgents.getAgent(run.agentId)
        if (agent === undefined || agent.archived) continue
        if ((agentLoad.get(agent.id) ?? 0) >= agent.maxConcurrentRuns) continue
        const runtimeId = this.pickRuntime(run, agent, runtimeIds, registry, runtimeLoad)
        if (runtimeId === undefined) continue
        assertTransition(run, 'dispatched')
        const next: Run = { ...run, status: 'dispatched', runtimeId, claimedAt: iso(now) }
        await this.put(next, run, after)
        agentLoad.set(agent.id, (agentLoad.get(agent.id) ?? 0) + 1)
        runtimeLoad.set(runtimeId, (runtimeLoad.get(runtimeId) ?? 0) + 1)
        claimed.push(next)
      }
      return claimed
    })
  }

  // ── runtime progress ───────────────────────────────────────────────────────

  async markWaitingDirectory(runId: RunId, path: string): Promise<Run> {
    return this.move(runId, 'waiting_local_directory', run => ({ ...run, workdir: path }))
  }

  async markRunning(runId: RunId, info: { workdir: string; backendSessionRef: string | null }): Promise<Run> {
    return this.move(runId, 'running', run => ({
      ...run, workdir: info.workdir, backendSessionRef: info.backendSessionRef ?? run.backendSessionRef, startedAt: iso(this.now()),
    }))
  }

  async appendEvents(runId: RunId, events: readonly RunEvent[]): Promise<void> {
    if (events.length === 0) return
    let emitted: Run | undefined
    await this.locked(async () => {
      const run = this.requireRun(runId)
      if (isTerminal(run.status)) throw new TeamError('conflict', `run ${runId} is ${run.status}`)
      const log = this.logs().get(runId) ?? { runId, events: [], dropped: 0 }
      const merged = [...log.events, ...events]
      const overflow = Math.max(0, merged.length - this.config.maxEventsPerRun)
      const next: RunLogRecord = { runId, events: merged.slice(overflow), dropped: log.dropped + overflow }
      await this.logs().put(runId, next)
      emitted = run
    })
    if (emitted !== undefined) this.ctx.emit('team/run-events', emitted, events)
  }

  async complete(runId: RunId, result: RunCompletion): Promise<Run> {
    return this.move(runId, 'completed', run => ({
      ...run,
      finishedAt: iso(this.now()),
      resultSummary: result.resultSummary,
      usage: result.usage,
      backendSessionRef: result.backendSessionRef ?? run.backendSessionRef,
    }))
  }

  async fail(runId: RunId, reason: RunFailureReason, message: string): Promise<Run> {
    return this.locked(async after => this.failLocked(this.requireRun(runId), reason, message, after))
  }

  // ── user operations ────────────────────────────────────────────────────────

  async cancel(principal: Principal, runId: RunId): Promise<Run> {
    return this.locked(async (after) => {
      const run = this.requireRun(runId)
      this.requireControl(principal, run)
      return this.cancelLocked(run, after)
    })
  }

  async retry(principal: Principal, runId: RunId): Promise<Run> {
    const previous = this.requireRun(runId)
    this.requireControl(principal, previous)
    if (previous.status !== 'failed' && previous.status !== 'cancelled') {
      throw new TeamError('conflict', `run ${runId} is ${previous.status}; only failed or cancelled runs can be retried`)
    }
    return this.enqueue({
      workspaceId: previous.workspaceId,
      agentId: previous.agentId,
      trigger: previous.trigger.kind === 'retry' ? previous.trigger : { kind: 'retry', previousRunId: previous.id },
      runtimeId: previous.runtimeId,
    })
  }

  async steer(principal: Principal, runId: RunId, text: string): Promise<boolean> {
    const run = this.requireRun(runId)
    this.requireControl(principal, run)
    if (run.status !== 'running' || run.runtimeId === null) return false
    if (text.trim() === '') throw new TeamError('invalid', 'steer text is empty')
    const registry = this.ctx.get('teamRuntimes')
    if (registry === undefined) return false
    return registry.notify(run.runtimeId, { method: 'run.steer', params: { runId, text } })
  }

  /**
   * Housekeeping: promote due deferred runs, expire stale queued runs, and
   * fail dispatched runs whose runtime never started them. Runs on a timer;
   * exposed for tests and for runtimes that want an immediate pass.
   * @returns resolution after the pass committed.
   */
  async sweep(): Promise<void> {
    await this.locked(async after => this.sweepLocked(after))
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private async sweepLocked(after: After[]): Promise<void> {
    const now = this.now()
    for (const [, run] of [...this.runs().entries()]) {
      if (run.status === 'deferred' && run.notBefore !== null && Date.parse(run.notBefore) <= now) {
        assertTransition(run, 'queued')
        const next: Run = { ...run, status: 'queued' }
        await this.put(next, run, after)
        const agent = this.ctx.teamAgents.getAgent(run.agentId)
        if (agent !== undefined) after.push(() => this.announce(next, agent))
      } else if (run.status === 'queued') {
        const since = Date.parse(run.notBefore ?? run.createdAt)
        if (now - since >= this.config.queuedExpiryMs) {
          await this.failLocked(run, 'queued_expired', `not claimed within ${this.config.queuedExpiryMs} ms`, after)
        }
      } else if (run.status === 'dispatched' && run.claimedAt !== null) {
        if (now - Date.parse(run.claimedAt) >= this.config.dispatchedTimeoutMs) {
          await this.failLocked(run, 'runtime_offline', `runtime did not start the run within ${this.config.dispatchedTimeoutMs} ms`, after)
        }
      }
    }
  }

  private async failLocked(run: Run, reason: RunFailureReason, message: string, after: After[]): Promise<Run> {
    assertTransition(run, 'failed')
    const now = this.now()
    const failed: Run = {
      ...run, status: 'failed', failureReason: reason, failureMessage: message.slice(0, 8000), finishedAt: iso(now),
    }
    await this.put(failed, run, after)
    if (shouldAutoRetry(run, reason)) {
      const retry: Run = {
        ...failed,
        id: randomUUID() as RunId,
        status: this.config.retryDelayMs > 0 ? 'deferred' : 'queued',
        attempt: run.attempt + 1,
        failureReason: null,
        failureMessage: null,
        notBefore: this.config.retryDelayMs > 0 ? iso(now + this.config.retryDelayMs) : null,
        createdAt: iso(this.createdStamp(now)),
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        usage: null,
        resultSummary: null,
        // A runtime that went away is not re-pinned unless the agent pins it.
        runtimeId: reason === 'runtime_offline' || reason === 'runtime_recovery'
          ? this.ctx.teamAgents.getAgent(run.agentId)?.runtimeId ?? null
          : run.runtimeId,
      }
      await this.put(retry, undefined, after)
      if (retry.status === 'queued') {
        const agent = this.ctx.teamAgents.getAgent(run.agentId)
        if (agent !== undefined) after.push(() => this.announce(retry, agent))
      }
      return failed
    }
    const issueId = this.issueOf(run)
    if (issueId !== null) after.push(() => this.releaseIssue(failed, issueId))
    return failed
  }

  private async cancelLocked(run: Run, after: After[]): Promise<Run> {
    assertTransition(run, 'cancelled')
    const next: Run = {
      ...run, status: 'cancelled', failureReason: 'cancelled', finishedAt: iso(this.now()),
    }
    await this.put(next, run, after)
    if (SLOT_HOLDING_STATUSES.has(run.status) && run.runtimeId !== null) {
      const runtimeId = run.runtimeId
      after.push(() => { this.ctx.get('teamRuntimes')?.notify(runtimeId, { method: 'run.cancel', params: { runId: run.id } }) })
    }
    return next
  }

  /** A finally failed run hands its issue back: `in_progress → todo` when no other run is active on it. */
  private async releaseIssue(run: Run, issueId: IssueId): Promise<void> {
    const board = this.ctx.get('teamBoard')
    if (board === undefined) return
    const issue = board.getIssue(issueId)
    if (issue === undefined || issue.status !== 'in_progress') return
    const otherActive = [...this.runs().entries()].some(([, r]) => r.id !== run.id && isActive(r.status) && this.issueOf(r) === issueId)
    if (otherActive) return
    await board.updateIssue(
      { kind: 'agent-run', agentId: run.agentId, runId: run.id, workspaceId: run.workspaceId },
      issueId,
      { status: 'todo' },
    )
  }

  private pickRuntime(
    run: Run, agent: AgentDefinition, offered: readonly RuntimeId[],
    registry: Context['teamRuntimes'] | undefined, load: Map<string, number>,
  ): RuntimeId | undefined {
    const candidates = run.runtimeId !== null ? offered.filter(id => id === run.runtimeId) : offered
    for (const id of candidates) {
      const runtime: Runtime | undefined = registry?.get(id)
      if (run.runtimeId === null) {
        // Unpinned runs need registry facts to prove eligibility.
        if (runtime === undefined) continue
        if (!this.runtimeServes(runtime, agent)) continue
      } else if (runtime !== undefined && runtime.workspaceId !== agent.workspaceId) {
        continue
      }
      const capacity = runtime?.maxConcurrentRuns ?? DEFAULT_RUNTIME_CONCURRENCY
      if ((load.get(id) ?? 0) >= capacity) continue
      return id
    }
    return undefined
  }

  private runtimeServes(runtime: Runtime, agent: AgentDefinition): boolean {
    return runtime.workspaceId === agent.workspaceId
      && runtime.provider === agent.provider
      && runtime.availability !== 'offline'
      && (runtime.visibility === 'public' || runtime.ownerId === agent.ownerId)
  }

  /** Push `runs.available` to the runtimes that could claim this run. */
  private announce(run: Run, agent: AgentDefinition): void {
    const registry = this.ctx.get('teamRuntimes')
    if (registry === undefined) return
    const targets = run.runtimeId !== null
      ? [run.runtimeId]
      : registry.list(run.workspaceId).filter(rt => this.runtimeServes(rt, agent)).map(rt => rt.id)
    for (const id of targets) registry.notify(id, { method: 'runs.available', params: { runtimeIds: [id] } })
  }

  private requireControl(principal: Principal, run: Run): void {
    const agent = this.ctx.teamAgents.getAgent(run.agentId)
    if (agent === undefined) throw new TeamError('not_found', `agent ${run.agentId} not found`)
    const access = this.ctx.teamAccess
    if (principal.kind === 'agent-run' && principal.runId === run.id) return
    if (!access.canRunAgent(principal, agent) && !access.canEditAgent(principal, agent)) {
      throw new TeamError('forbidden', `not allowed to control runs of agent ${agent.id}`)
    }
  }

  private async move(runId: RunId, to: RunStatus, patch: (run: Run) => Run): Promise<Run> {
    return this.locked(async (after) => {
      const run = this.requireRun(runId)
      assertTransition(run, to)
      const next = { ...patch(run), status: to }
      await this.put(next, run, after)
      return next
    })
  }

  private async put(run: Run, previous: Run | undefined, after: After[]): Promise<void> {
    await this.runs().put(run.id, run)
    after.push(() => { this.ctx.emit('team/run-changed', run, previous) })
  }

  /** Serialize every queue mutation; post-commit work runs after the lock is released. */
  private async locked<T>(fn: (after: After[]) => Promise<T>): Promise<T> {
    const after: After[] = []
    const result = this.tail.then(() => fn(after))
    this.tail = result.catch(() => {})
    const value = await result
    for (const task of after) {
      try {
        await task()
      } catch (error) {
        this.ctx.logger.warn(`team-runs post-commit task failed: ${String(error)}`)
      }
    }
    return value
  }

  private requireRun(runId: RunId): Run {
    const run = this.runs().get(runId)
    if (run === undefined) throw new TeamError('not_found', `run ${runId} not found`)
    return run
  }

  private requireAgent(agentId: AgentDefinition['id']): AgentDefinition {
    const agent = this.ctx.teamAgents.getAgent(agentId)
    if (agent === undefined) throw new TeamError('not_found', `agent ${agentId} not found`)
    return agent
  }

  private runs(): KvTable<RunId, Run> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team-runs is not initialized')
    return this.domain.table('runs')
  }

  private logs(): KvTable<RunId, RunLogRecord> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team-runs is not initialized')
    return this.domain.table('logs')
  }

  private createdStamp(now: number): number {
    this.lastCreated = Math.max(now, this.lastCreated + 1)
    return this.lastCreated
  }

  private now(): number {
    return Date.now()
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

export default TeamRunQueueService
