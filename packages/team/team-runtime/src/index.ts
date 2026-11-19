/**
 * Host-side runtime registry and daemon gateway (`ctx.teamRuntimes`).
 *
 * Owns runtime records (machine × backend × workspace), heartbeat-derived
 * availability per `RUNTIME_TIMING`, the claim path from daemons into
 * `ctx.teamRuns`, `runs.available` pushes, and cancel/steer forwarding. Daemons
 * reach it over WebSocket at `/api/team/daemon/ws`, over the HTTP fallback at
 * `/api/team/daemon/<method>`, or in-process through {@link TeamRuntimeGateway.attachDaemon}.
 * @module @deepseek-ai/dsh-team-runtime
 */
import { createHash } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  RUNTIME_TIMING, RunAssignment, Runtime, TEAM_CONTRACTS_VERSION, TERMINAL_RUN_STATUSES, TeamError,
  type ClaimResult, type DaemonNotification, type DaemonRequest, type Principal, type RegisterResult,
  type Run, type RunFailureReason, type RunId, type RuntimeId, type WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { availabilityAt } from './availability.ts'
import { mountGateway } from './gateway.ts'
import type { DaemonPrincipal, DaemonSink, TeamRuntimeGateway } from './types.ts'

export * from './wire.ts'
export { availabilityAt } from './availability.ts'
export type { AvailabilityTiming } from './availability.ts'
export type * from './types.ts'
export { DAEMON_NOTIFICATIONS_PATH, mountGateway, type GatewayOptions } from './gateway.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** Durable runtime records; availability is re-derived from heartbeats at runtime. */
export const teamRuntimeDomain = defineDomain({
  name: 'team_runtime',
  version: 1,
  tables: { runtimes: domainTable<string, Runtime>(Runtime) },
})

/** Plugin configuration. Timing defaults mirror `RUNTIME_TIMING`. */
export interface Config {
  /** Expected daemon heartbeat interval; also the sweep period. */
  heartbeatIntervalMs?: number
  /** Silence after which a runtime is offline and its active runs fail with `runtime_offline`. */
  offlineAfterMs?: number
  /** A claimed run that never starts within this window fails with `timeout`. */
  dispatchedTimeoutMs?: number
  /** How long an HTTP long-poll notification queue survives without a poll. */
  reconnectGraceMs?: number
  /** Call `ctx.teamDispatch.writeBack` after a run reaches a terminal state through this gateway. */
  writeBack?: boolean
  /** Maximum accepted HTTP or WebSocket frame size in bytes. */
  maxFrameBytes?: number
}

export const Config: z<Config> = z.object({
  heartbeatIntervalMs: z.natural().min(1).default(RUNTIME_TIMING.heartbeatIntervalMs),
  offlineAfterMs: z.natural().min(1).default(RUNTIME_TIMING.offlineAfterMs),
  dispatchedTimeoutMs: z.natural().min(1).default(RUNTIME_TIMING.dispatchedTimeoutMs),
  reconnectGraceMs: z.natural().min(1).default(RUNTIME_TIMING.reconnectGraceMs),
  writeBack: z.boolean().default(true),
  maxFrameBytes: z.natural().min(1024).default(4 * 1024 * 1024),
})

type ResolvedConfig = Required<Config>

/** In-memory facts about one daemon machine since this Host process started. */
interface MachineState {
  readonly machineId: string
  userId: string
  label: string
  lastHeartbeatMs: number | undefined
  deregistered: boolean
  maxConcurrentRuns: number
  readonly runtimeIds: Set<RuntimeId>
  readonly sinks: Set<DaemonSink>
}

/** A run this gateway dispatched to a machine and has not seen settle. */
interface TrackedRun {
  readonly machineId: string
  readonly runtimeId: RuntimeId
  phase: 'dispatched' | 'waiting' | 'running'
  readonly claimedAtMs: number
}

/** Deterministic runtime id for one machine × backend × profile × workspace tuple. */
export function runtimeIdFor(machineId: string, provider: string, profileName: string | null, workspaceId: string): RuntimeId {
  const digest = createHash('sha256').update([machineId, provider, profileName ?? '', workspaceId].join('\0')).digest('hex')
  return `rt_${digest.slice(0, 24)}` as RuntimeId
}

function requireDaemon(principal: Principal): DaemonPrincipal {
  if (principal.kind !== 'daemon') throw new TeamError('forbidden', 'daemon credentials required')
  return principal
}

/** Host registry implementing the contract `TeamRuntimeRegistry`. */
export class TeamRuntimeService extends Service implements TeamRuntimeGateway {
  static inject = ['teamRuns', 'teamDispatch', 'storageDomain']
  static Config: z<Config> = Config

  private readonly config: ResolvedConfig
  private domain!: Domain<typeof teamRuntimeDomain>
  private readonly records = new Map<RuntimeId, Runtime>()
  private readonly machines = new Map<string, MachineState>()
  private readonly tracked = new Map<RunId, TrackedRun>()
  private readonly locks = new Map<string, Promise<unknown>>()
  private closed = false
  private readonly writes = new Set<Promise<unknown>>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'teamRuntimes')
    this.config = config as ResolvedConfig
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(teamRuntimeDomain)
    // Stop new writes, drain the ones already in flight, then close the domain.
    this.ctx.effect(() => async () => {
      this.closed = true
      await Promise.allSettled([...this.writes])
      await domain.close()
    }, 'teamRuntimes.domainClose')
    this.domain = domain
    for (const [id, stored] of domain.table('runtimes').entries()) {
      // No daemon has heartbeated this Host process yet.
      this.records.set(id as RuntimeId, { ...stored, availability: 'offline' })
    }
    this.ctx.effect(() => {
      const timer = setInterval(() => {
        // A sweep racing shutdown (storage closing under it) is not a Host failure.
        this.sweep().catch((error: unknown) => {
          if (!this.closed) this.ctx.logger.warn('teamRuntimes: sweep failed: %s', error instanceof Error ? error.message : String(error))
        })
      }, this.config.heartbeatIntervalMs)
      return () => clearInterval(timer)
    }, 'teamRuntimes.sweep')
    this.ctx.on('team/run-changed', (run, previous) => { this.onRunChanged(run, previous) })
    this.ctx.inject(['webServer', 'teamAuth'], (webCtx) => {
      mountGateway(webCtx, this, this.config)
    })
  }

  // ── TeamRuntimeRegistry ──────────────────────────────────────────────────

  list(workspaceId: WorkspaceId): readonly Runtime[] {
    return [...this.records.values()].filter(runtime => runtime.workspaceId === workspaceId).map(runtime => this.live(runtime))
  }

  get(runtimeId: RuntimeId): Runtime | undefined {
    const runtime = this.records.get(runtimeId)
    return runtime === undefined ? undefined : this.live(runtime)
  }

  notify(runtimeId: RuntimeId, notification: DaemonNotification): boolean {
    const runtime = this.records.get(runtimeId)
    if (runtime === undefined) return false
    return this.deliver(runtime.machineId, notification)
  }

  async setVisibility(principal: Principal, runtimeId: RuntimeId, visibility: Runtime['visibility']): Promise<Runtime> {
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'only members change runtime visibility')
    const runtime = this.records.get(runtimeId)
    if (runtime === undefined) throw new TeamError('not_found', `runtime ${runtimeId} not found`)
    const role = this.ctx.get('teamWorkspaces')?.roleOf(runtime.workspaceId, principal.userId)
    if (runtime.ownerId !== principal.userId && role !== 'owner' && role !== 'admin') {
      throw new TeamError('forbidden', 'only the runtime owner or a workspace admin may change visibility')
    }
    if (runtime.visibility === visibility) return this.live(runtime)
    return this.store({ ...runtime, visibility })
  }

  attachDaemon(principal: DaemonPrincipal, machineId: string, sink: DaemonSink): () => void {
    const machine = this.machines.get(machineId)
    if (machine !== undefined && machine.userId !== principal.userId) {
      throw new TeamError('forbidden', `machine ${machineId} belongs to another user`)
    }
    if (principal.machineId !== '' && principal.machineId !== machineId) {
      throw new TeamError('forbidden', 'daemon token is bound to another machine')
    }
    const state = machine ?? this.ensureMachine(machineId, principal.userId)
    state.sinks.add(sink)
    let attached = true
    return () => {
      if (!attached) return
      attached = false
      state.sinks.delete(sink)
    }
  }

  async handleDaemonRequest(principal: Principal, request: DaemonRequest): Promise<RegisterResult | ClaimResult | { ok: true }> {
    const daemon = requireDaemon(principal)
    switch (request.method) {
      case 'register':
        return this.serialized(request.params.machineId, () => this.register(daemon, request.params))
      case 'heartbeat':
        return this.serialized(request.params.machineId, () => this.heartbeat(daemon, request.params))
      case 'deregister':
        return this.serialized(request.params.machineId, () => this.deregister(daemon, request.params.machineId))
      case 'claim': {
        // Serialize claims per machine so concurrent claims cannot overrun its concurrency.
        const machineId = this.records.get(request.params.runtimeIds[0] as RuntimeId)?.machineId ?? ''
        return this.serialized(`claim:${machineId}`, () => this.claim(daemon, request.params.runtimeIds, request.params.slots))
      }
      case 'run.started': {
        const { runId, workdir, backendSessionRef } = request.params
        const tracked = this.authorizeRun(daemon, runId)
        await this.ctx.teamRuns.markRunning(runId, { workdir, backendSessionRef })
        tracked.phase = 'running'
        return { ok: true }
      }
      case 'run.waiting-directory': {
        const tracked = this.authorizeRun(daemon, request.params.runId)
        await this.ctx.teamRuns.markWaitingDirectory(request.params.runId, request.params.path)
        tracked.phase = 'waiting'
        return { ok: true }
      }
      case 'run.events':
        this.authorizeRun(daemon, request.params.runId)
        await this.ctx.teamRuns.appendEvents(request.params.runId, request.params.events)
        return { ok: true }
      case 'run.completed': {
        const { runId, resultSummary, usage, backendSessionRef } = request.params
        this.authorizeRun(daemon, runId)
        if (this.isTerminal(runId)) {
          this.tracked.delete(runId)
          return { ok: true }
        }
        const run = await this.ctx.teamRuns.complete(runId, { resultSummary, usage, backendSessionRef })
        this.tracked.delete(runId)
        await this.writeBack(run)
        return { ok: true }
      }
      case 'run.failed': {
        const { runId, reason, message } = request.params
        this.authorizeRun(daemon, runId)
        if (this.isTerminal(runId)) {
          this.tracked.delete(runId)
          return { ok: true }
        }
        this.tracked.delete(runId)
        await this.failRun(runId, reason, message)
        return { ok: true }
      }
    }
  }

  // ── daemon operations ────────────────────────────────────────────────────

  private async register(daemon: DaemonPrincipal, params: Extract<DaemonRequest, { method: 'register' }>['params']): Promise<RegisterResult> {
    if (daemon.machineId !== '' && daemon.machineId !== params.machineId) {
      throw new TeamError('forbidden', 'daemon token is bound to another machine')
    }
    const existing = this.machines.get(params.machineId)
    if (existing !== undefined && existing.userId !== daemon.userId) {
      throw new TeamError('forbidden', `machine ${params.machineId} belongs to another user`)
    }
    const workspaces = this.ctx.get('teamWorkspaces')
    for (const workspaceId of params.workspaceIds) {
      if (workspaces !== undefined && workspaces.roleOf(workspaceId, daemon.userId) === undefined) {
        throw new TeamError('forbidden', `not a member of workspace ${workspaceId}`)
      }
    }
    const machine = existing ?? this.ensureMachine(params.machineId, daemon.userId)
    machine.label = params.machineLabel
    machine.deregistered = false
    machine.lastHeartbeatMs = Date.now()
    machine.maxConcurrentRuns = params.maxConcurrentRuns
    const now = new Date(machine.lastHeartbeatMs).toISOString()
    const keep = new Set<RuntimeId>()
    const runtimes: Runtime[] = []
    for (const workspaceId of params.workspaceIds) {
      for (const backend of params.backends) {
        const id = runtimeIdFor(params.machineId, backend.provider, backend.profileName, workspaceId)
        keep.add(id)
        const previous = this.records.get(id)
        runtimes.push(await this.store(Runtime.parse({
          id,
          workspaceId,
          ownerId: daemon.userId,
          machineId: params.machineId,
          machineLabel: params.machineLabel,
          provider: backend.provider,
          profileName: backend.profileName,
          cliVersion: backend.cliVersion,
          visibility: previous?.visibility ?? 'private',
          availability: 'online',
          lastHeartbeatAt: now,
          maxConcurrentRuns: params.maxConcurrentRuns,
          models: backend.models,
        })))
      }
    }
    // Backends this machine no longer advertises go offline but keep their records.
    for (const id of machine.runtimeIds) {
      if (keep.has(id)) continue
      const stale = this.records.get(id)
      if (stale !== undefined && stale.availability !== 'offline') await this.store({ ...stale, availability: 'offline' })
    }
    machine.runtimeIds.clear()
    for (const id of keep) machine.runtimeIds.add(id)
    return { runtimes }
  }

  private async heartbeat(daemon: DaemonPrincipal, params: { machineId: string; activeRunIds: readonly RunId[] }): Promise<{ ok: true }> {
    const machine = this.requireMachine(daemon, params.machineId)
    if (machine.deregistered) throw new TeamError('not_found', `machine ${params.machineId} is not registered`)
    machine.lastHeartbeatMs = Date.now()
    await this.refreshMachine(machine)
    const active = new Set(params.activeRunIds)
    for (const [runId, tracked] of [...this.tracked]) {
      // Only runs the daemon already acknowledged can be lost; dispatched ones may still be in flight.
      if (tracked.machineId !== machine.machineId || tracked.phase === 'dispatched' || active.has(runId)) continue
      this.tracked.delete(runId)
      await this.failRun(runId, 'runtime_recovery', 'the runtime no longer reports this run as active')
    }
    return { ok: true }
  }

  private async deregister(daemon: DaemonPrincipal, machineId: string): Promise<{ ok: true }> {
    const machine = this.requireMachine(daemon, machineId)
    machine.deregistered = true
    machine.lastHeartbeatMs = undefined
    await this.refreshMachine(machine)
    await this.failMachineRuns(machine.machineId, 'runtime_offline', 'the runtime deregistered')
    return { ok: true }
  }

  private async claim(daemon: DaemonPrincipal, runtimeIds: readonly RuntimeId[], slots: number): Promise<ClaimResult> {
    if (runtimeIds.length === 0) return { assignments: [] }
    const runtimes = runtimeIds.map((id) => {
      const runtime = this.records.get(id)
      if (runtime === undefined) throw new TeamError('not_found', `runtime ${id} not found`)
      const machine = this.requireMachine(daemon, runtime.machineId)
      if (machine.deregistered) throw new TeamError('not_found', `machine ${runtime.machineId} is not registered`)
      return runtime
    })
    const first = runtimes[0]
    if (first === undefined) return { assignments: [] }
    const machineId = first.machineId
    if (runtimes.some(runtime => runtime.machineId !== machineId)) {
      throw new TeamError('invalid', 'one claim may only name runtimes of one machine')
    }
    const machine = this.machines.get(machineId)
    if (machine === undefined) throw new TeamError('not_found', `machine ${machineId} is not registered`)
    const active = [...this.tracked.values()].filter(tracked => tracked.machineId === machineId).length
    const capacity = Math.min(slots, Math.max(0, machine.maxConcurrentRuns - active))
    if (capacity === 0) return { assignments: [] }
    const runs = await this.ctx.teamRuns.claim(runtimeIds, capacity)
    const assignments: RunAssignment[] = []
    for (const run of runs) {
      const other = this.tracked.get(run.id)
      if (other !== undefined && other.machineId !== machineId) {
        this.ctx.logger.warn(`team-runtime: run ${run.id} was claimed twice; keeping machine ${other.machineId}`)
        continue
      }
      const runtime = this.pickRuntime(run, runtimes)
      this.tracked.set(run.id, { machineId, runtimeId: runtime.id, phase: 'dispatched', claimedAtMs: Date.now() })
      let assignment: RunAssignment
      try {
        assignment = RunAssignment.parse(await this.ctx.teamDispatch.buildAssignment(run, this.live(runtime)))
      } catch (error: unknown) {
        this.tracked.delete(run.id)
        await this.failRun(run.id, 'environment_prepare_failed', `could not build the run assignment: ${messageOf(error)}`)
        continue
      }
      if (runtime.visibility === 'private' && assignment.agent.ownerId !== runtime.ownerId) {
        this.tracked.delete(run.id)
        await this.failRun(run.id, 'agent_blocked', `runtime ${runtime.id} is private to its owner`)
        continue
      }
      assignments.push(assignment)
    }
    return { assignments }
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private ensureMachine(machineId: string, userId: string): MachineState {
    const state: MachineState = {
      machineId,
      userId,
      label: machineId,
      lastHeartbeatMs: undefined,
      deregistered: false,
      maxConcurrentRuns: RUNTIME_DEFAULT_CONCURRENCY,
      runtimeIds: new Set(),
      sinks: new Set(),
    }
    this.machines.set(machineId, state)
    return state
  }

  private requireMachine(daemon: DaemonPrincipal, machineId: string): MachineState {
    if (daemon.machineId !== '' && daemon.machineId !== machineId) {
      throw new TeamError('forbidden', 'daemon token is bound to another machine')
    }
    const machine = this.machines.get(machineId)
    if (machine === undefined || machine.runtimeIds.size === 0) {
      throw new TeamError('not_found', `machine ${machineId} is not registered`)
    }
    if (machine.userId !== daemon.userId) throw new TeamError('forbidden', `machine ${machineId} belongs to another user`)
    return machine
  }

  /** The daemon may only report on runs this Host dispatched to its machine. */
  private authorizeRun(daemon: DaemonPrincipal, runId: RunId): TrackedRun {
    const tracked = this.tracked.get(runId)
    if (tracked !== undefined) {
      this.requireMachine(daemon, tracked.machineId)
      return tracked
    }
    // After a Host restart the durable run row still names its runtime.
    const run = this.ctx.teamRuns.get(runId)
    const runtime = run?.runtimeId === null || run === undefined ? undefined : this.records.get(run.runtimeId)
    if (runtime === undefined) throw new TeamError('forbidden', `run ${runId} was not dispatched to this daemon`)
    this.requireMachine(daemon, runtime.machineId)
    const recovered: TrackedRun = {
      machineId: runtime.machineId,
      runtimeId: runtime.id,
      phase: run?.status === 'dispatched' ? 'dispatched' : 'running',
      claimedAtMs: Date.now(),
    }
    this.tracked.set(runId, recovered)
    return recovered
  }

  private pickRuntime(run: Run, runtimes: readonly Runtime[]): Runtime {
    const pinned = run.runtimeId === null ? undefined : runtimes.find(runtime => runtime.id === run.runtimeId)
    if (pinned !== undefined) return pinned
    const inWorkspace = runtimes.filter(runtime => runtime.workspaceId === run.workspaceId)
    const provider = this.ctx.get('teamAgents')?.getAgent(run.agentId)?.provider
    return inWorkspace.find(runtime => runtime.provider === provider) ?? inWorkspace[0] ?? runtimes[0] as Runtime
  }

  private isTerminal(runId: RunId): boolean {
    const run = this.ctx.teamRuns.get(runId)
    return run !== undefined && TERMINAL_RUN_STATUSES.has(run.status)
  }

  private async failRun(runId: RunId, reason: RunFailureReason, message: string): Promise<void> {
    try {
      const run = await this.ctx.teamRuns.fail(runId, reason, message)
      if (run.status === 'failed') await this.writeBack(run)
    } catch (error: unknown) {
      this.ctx.logger.warn(`team-runtime: failing run ${runId} (${reason}) was rejected: ${messageOf(error)}`)
    }
  }

  private async failMachineRuns(machineId: string, reason: RunFailureReason, message: string): Promise<void> {
    for (const [runId, tracked] of [...this.tracked]) {
      if (tracked.machineId !== machineId) continue
      this.tracked.delete(runId)
      await this.failRun(runId, reason, message)
    }
  }

  private async writeBack(run: Run): Promise<void> {
    if (!this.config.writeBack) return
    try {
      await this.ctx.teamDispatch.writeBack(run)
    } catch (error: unknown) {
      this.ctx.logger.warn(`team-runtime: write-back for run ${run.id} failed: ${messageOf(error)}`)
    }
  }

  private live(runtime: Runtime): Runtime {
    const machine = this.machines.get(runtime.machineId)
    if (machine === undefined || !machine.runtimeIds.has(runtime.id)) return { ...runtime, availability: 'offline' }
    return {
      ...runtime,
      availability: availabilityAt(machine.lastHeartbeatMs, Date.now(), this.config),
      lastHeartbeatAt: machine.lastHeartbeatMs === undefined ? runtime.lastHeartbeatAt : new Date(machine.lastHeartbeatMs).toISOString(),
    }
  }

  /** Persist changed availability for every runtime of a machine, then publish. */
  private async refreshMachine(machine: MachineState): Promise<void> {
    for (const id of machine.runtimeIds) {
      const stored = this.records.get(id)
      if (stored === undefined) continue
      const live = this.live(stored)
      if (live.availability !== stored.availability) await this.store(live)
    }
  }

  /** Durable write, then cache update and event (commit point). */
  private async store(runtime: Runtime): Promise<Runtime> {
    if (this.closed) return runtime
    const write = Promise.resolve(this.domain.table('runtimes').put(runtime.id, runtime))
    this.writes.add(write)
    try {
      await write
    } finally {
      this.writes.delete(write)
    }
    this.records.set(runtime.id, runtime)
    this.ctx.emit('team/runtime-changed', runtime)
    return runtime
  }

  private deliver(machineId: string, notification: DaemonNotification): boolean {
    const machine = this.machines.get(machineId)
    if (machine === undefined || machine.sinks.size === 0) return false
    for (const sink of [...machine.sinks]) {
      try {
        sink(notification)
      } catch (error: unknown) {
        this.ctx.logger.warn(`team-runtime: notification to machine ${machineId} failed: ${messageOf(error)}`)
      }
    }
    return true
  }

  private onRunChanged(run: Run, previous: Run | undefined): void {
    if (run.status === 'queued' && previous?.status !== 'queued') {
      this.pushAvailable(run)
      return
    }
    const tracked = this.tracked.get(run.id)
    if (tracked === undefined || !TERMINAL_RUN_STATUSES.has(run.status)) return
    this.tracked.delete(run.id)
    if (run.status === 'cancelled') this.notify(tracked.runtimeId, { method: 'run.cancel', params: { runId: run.id } })
  }

  /** Tell each eligible connected machine that a run is claimable. */
  private pushAvailable(run: Run): void {
    const agent = this.ctx.get('teamAgents')?.getAgent(run.agentId)
    const byMachine = new Map<string, RuntimeId[]>()
    for (const stored of this.records.values()) {
      if (stored.workspaceId !== run.workspaceId) continue
      if (run.runtimeId !== null && stored.id !== run.runtimeId) continue
      const runtime = this.live(stored)
      if (runtime.availability === 'offline') continue
      if (agent !== undefined && (agent.provider !== runtime.provider
        || (runtime.visibility === 'private' && agent.ownerId !== runtime.ownerId))) continue
      byMachine.set(runtime.machineId, [...byMachine.get(runtime.machineId) ?? [], runtime.id])
    }
    for (const [machineId, runtimeIds] of byMachine) {
      this.deliver(machineId, { method: 'runs.available', params: { runtimeIds } })
    }
  }

  /** Periodic availability refresh, offline failure, and dispatched-timeout enforcement. */
  private async sweep(): Promise<void> {
    if (this.closed) return
    const now = Date.now()
    for (const machine of this.machines.values()) {
      await this.refreshMachine(machine)
      if (machine.runtimeIds.size > 0 && availabilityAt(machine.lastHeartbeatMs, now, this.config) === 'offline') {
        await this.failMachineRuns(machine.machineId, 'runtime_offline', 'the runtime stopped heartbeating')
      }
    }
    for (const [runId, tracked] of [...this.tracked]) {
      if (tracked.phase !== 'dispatched' || now - tracked.claimedAtMs < this.config.dispatchedTimeoutMs) continue
      this.tracked.delete(runId)
      await this.failRun(runId, 'timeout', 'the runtime did not start the run in time')
    }
  }

  /** Serialize register/heartbeat/deregister for one machine. */
  private serialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve()
    const next = previous.then(operation, operation)
    const settled = next.catch(() => {})
    this.locks.set(key, settled)
    void settled.then(() => { if (this.locks.get(key) === settled) this.locks.delete(key) })
    return next
  }
}

/** Default per-machine concurrency before registration states one. */
const RUNTIME_DEFAULT_CONCURRENCY = 20

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default TeamRuntimeService
