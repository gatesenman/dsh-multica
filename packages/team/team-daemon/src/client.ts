/**
 * The daemon loop: detect backends, register runtimes, heartbeat, claim runs
 * into concurrency slots, prepare each run's directory and skills, drive the
 * backend, and report progress. Transport-agnostic; the Cordis service in
 * `index.ts` supplies the transport and backends.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  type ClaimResult, type DaemonNotification, type DaemonRequest, type RegisterResult,
  type RunAssignment, type RunEvent, type RunFailureReason, type RunId, type RunOutcome, type RunReporter,
  type RuntimeId, type WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { DaemonWireError } from '@deepseek-ai/dsh-team-runtime'
import { runEnv } from './env.ts'
import { DEFAULT_SKILL_DIRECTORIES, materializeSkills } from './skills.ts'
import type { DaemonTransport } from './transport.ts'
import type { DaemonRunBackend, DetectedBackend } from './types.ts'
import type { WorkdirManager } from './workdir.ts'

/** Minimal logger surface (Cordis logger compatible). */
export interface DaemonLogger {
  info(format: string, ...args: unknown[]): void
  warn(format: string, ...args: unknown[]): void
  debug(format: string, ...args: unknown[]): void
}

/** Inputs for {@link DaemonClient}. */
export interface DaemonClientOptions {
  readonly transport: DaemonTransport
  /** Current backend registrations (re-read on {@link DaemonClient.refresh}). */
  readonly backends: () => readonly DaemonRunBackend[]
  /** Workspaces to serve; re-evaluated every heartbeat. */
  readonly workspaceIds: () => Promise<readonly WorkspaceId[]> | readonly WorkspaceId[]
  readonly machineId: string
  readonly machineLabel: string
  readonly daemonVersion: string
  readonly maxConcurrentRuns: number
  readonly heartbeatIntervalMs: number
  readonly workdirs: WorkdirManager
  /** JSON file listing run ids in flight, for reclaim after a crash or restart. */
  readonly stateFile: string
  readonly logger: DaemonLogger
}

/** Maximum bytes of one `tool-result` output on the wire (the contract bound). */
const MAX_TOOL_OUTPUT = 65_536

interface ActiveRun {
  readonly assignment: RunAssignment
  readonly controller: AbortController
  readonly backend: DaemonRunBackend | undefined
  /** The Host cancelled the run; no terminal report is sent. */
  hostCancelled: boolean
  readonly done: Promise<void>
}

/** One daemon process's connection to a team Host. */
export class DaemonClient {
  private runtimes = new Map<RuntimeId, RegisterResult['runtimes'][number]>()
  private signature: string | undefined
  private readonly active = new Map<RunId, ActiveRun>()
  private timer: ReturnType<typeof setInterval> | undefined
  private claiming: Promise<void> | undefined
  private claimAgain = false
  private stopped = false
  private registering: Promise<void> | undefined
  private readonly detectController = new AbortController()
  private detected: DetectedBackend[] | undefined
  /** Runs a previous process left in flight; failed as `runtime_recovery` after registration. */
  private reclaim: RunId[] = []

  constructor(private readonly options: DaemonClientOptions) {}

  /** Runs currently executing on this daemon. */
  activeRunIds(): RunId[] {
    return [...this.active.keys()]
  }

  /** Registered runtimes from the last successful registration. */
  registeredRuntimes(): readonly RegisterResult['runtimes'][number][] {
    return [...this.runtimes.values()]
  }

  /** Connect, reclaim crashed runs, register, and start heartbeating. */
  async start(): Promise<void> {
    this.reclaim = await this.readState()
    this.options.transport.onReconnect(() => {
      this.signature = undefined
      void this.ensureRegistered().catch(error => this.warn('re-register after reconnect failed', error))
    })
    this.timer = setInterval(() => { void this.tick() }, this.options.heartbeatIntervalMs)
    this.timer.unref?.()
    try {
      await this.ensureRegistered()
    } catch (error: unknown) {
      // The heartbeat tick keeps retrying registration.
      this.warn('initial registration failed', error)
      return
    }
    this.claimSoon()
  }

  /** Re-detect backends and re-register (after a backend registers or unregisters). */
  refresh(): void {
    this.detected = undefined
    this.signature = undefined
    void this.ensureRegistered().then(() => { this.claimSoon() }, error => this.warn('re-register failed', error))
  }

  /** Stop claiming, fail in-flight runs as `runtime_offline`, and deregister. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.detectController.abort()
    if (this.timer !== undefined) clearInterval(this.timer)
    for (const run of this.active.values()) run.controller.abort(new Error('daemon stopping'))
    await Promise.allSettled([...this.active.values()].map(run => run.done))
    if (this.runtimes.size > 0) {
      await this.options.transport.request({ method: 'deregister', params: { machineId: this.options.machineId as never } })
        .catch(error => this.warn('deregister failed', error))
    }
    await this.options.transport.close()
  }

  private async detect(): Promise<DetectedBackend[]> {
    if (this.detected !== undefined) return this.detected
    const found: DetectedBackend[] = []
    for (const backend of this.options.backends()) {
      try {
        const result = await backend.detect(this.detectController.signal)
        if (result !== null) found.push({ provider: backend.provider, cliVersion: result.cliVersion, models: result.models })
      } catch (error: unknown) {
        this.warn(`detecting ${backend.provider} failed`, error)
      }
    }
    this.detected = found
    return found
  }

  private ensureRegistered(): Promise<void> {
    this.registering ??= this.registerIfChanged().finally(() => { this.registering = undefined })
    return this.registering
  }

  private async registerIfChanged(): Promise<void> {
    if (this.stopped) return
    const backends = await this.detect()
    const workspaceIds = [...await this.options.workspaceIds()].sort()
    const signature = JSON.stringify({ backends, workspaceIds })
    if (signature === this.signature) return
    if (backends.length === 0 || workspaceIds.length === 0) {
      this.options.logger.debug('team-daemon: nothing to register (backends: %d, workspaces: %d)', backends.length, workspaceIds.length)
      if (this.runtimes.size > 0) {
        // Every backend or workspace went away: withdraw this machine's runtimes.
        await this.options.transport.request({ method: 'deregister', params: { machineId: this.options.machineId as never } })
      }
      this.runtimes = new Map()
      this.signature = signature
      return
    }
    const result = await this.options.transport.request({
      method: 'register',
      params: {
        machineId: this.options.machineId as never,
        machineLabel: this.options.machineLabel,
        daemonVersion: this.options.daemonVersion,
        backends: backends.map(backend => ({
          provider: backend.provider, cliVersion: backend.cliVersion, models: [...backend.models], profileName: null,
        })),
        workspaceIds: workspaceIds as WorkspaceId[],
        maxConcurrentRuns: this.options.maxConcurrentRuns,
      },
    }) as RegisterResult
    this.runtimes = new Map(result.runtimes.map(runtime => [runtime.id, runtime]))
    this.signature = signature
    this.options.transport.listen(this.options.machineId, (n) => { this.onNotification(n) })
    this.options.logger.info('team-daemon: registered %d runtime(s) for machine %s', result.runtimes.length, this.options.machineId)
    const leftovers = this.reclaim.splice(0)
    for (const runId of leftovers) {
      // The previous process died with this run in flight; the Host retries per policy.
      await this.report({
        method: 'run.failed',
        params: { runId, reason: 'runtime_recovery', message: 'the daemon restarted while the run was active', backendSessionRef: null },
      })
    }
    if (leftovers.length > 0) await this.writeState()
  }

  private async tick(): Promise<void> {
    if (this.stopped) return
    try {
      await this.ensureRegistered()
      if (this.runtimes.size === 0) return
      await this.options.transport.request({
        method: 'heartbeat',
        params: { machineId: this.options.machineId as never, activeRunIds: this.activeRunIds() },
      })
    } catch (error: unknown) {
      if (error instanceof DaemonWireError && error.code === 'not_found') {
        // The Host restarted or expired this machine: register again.
        this.signature = undefined
        await this.ensureRegistered().catch(registerError => this.warn('re-register failed', registerError))
      } else {
        this.warn('heartbeat failed', error)
        return
      }
    }
    this.claimSoon()
  }

  private onNotification(notification: DaemonNotification): void {
    switch (notification.method) {
      case 'runs.available':
        this.claimSoon()
        return
      case 'run.cancel': {
        const run = this.active.get(notification.params.runId)
        if (run === undefined) return
        run.hostCancelled = true
        run.controller.abort(new Error('cancelled by the team Host'))
        return
      }
      case 'run.steer': {
        const run = this.active.get(notification.params.runId)
        if (run?.backend?.steer === undefined) return
        void run.backend.steer(notification.params.runId, notification.params.text)
          .catch(error => this.warn(`steering run ${notification.params.runId} failed`, error))
      }
    }
  }

  /** Coalesce claim requests; one claim in flight at a time. */
  claimSoon(): void {
    if (this.stopped) return
    if (this.claiming !== undefined) {
      this.claimAgain = true
      return
    }
    this.claiming = this.claim().catch(error => this.warn('claim failed', error)).finally(() => {
      this.claiming = undefined
      if (this.claimAgain) {
        this.claimAgain = false
        this.claimSoon()
      }
    })
  }

  private async claim(): Promise<void> {
    const slots = this.options.maxConcurrentRuns - this.active.size
    if (slots <= 0 || this.runtimes.size === 0) return
    const result = await this.options.transport.request({
      method: 'claim',
      params: { runtimeIds: [...this.runtimes.keys()], slots },
    }) as ClaimResult
    for (const assignment of result.assignments) this.startRun(assignment)
    if (result.assignments.length > 0) await this.writeState()
  }

  private startRun(assignment: RunAssignment): void {
    const runId = assignment.run.id
    if (this.active.has(runId)) return
    const backend = this.options.backends().find(candidate => candidate.provider === assignment.agent.provider)
    const controller = new AbortController()
    const done = Promise.withResolvers<void>()
    const run: ActiveRun = { assignment, controller, backend, hostCancelled: false, done: done.promise }
    this.active.set(runId, run)
    void this.execute(run).catch(error => this.warn(`run ${runId} crashed`, error)).finally(() => {
      this.active.delete(runId)
      done.resolve()
      void this.writeState()
      this.claimSoon()
    })
  }

  private async execute(run: ActiveRun): Promise<void> {
    const { assignment, controller, backend } = run
    const runId = assignment.run.id
    let backendSessionRef: string | null = assignment.run.backendSessionRef
    if (backend === undefined) {
      await this.finish(run, {
        ok: false,
        reason: 'agent_error.runtime_missing_executable',
        message: `no ${assignment.agent.provider} backend is available on this machine`,
        backendSessionRef,
      })
      return
    }
    let lease
    try {
      lease = await this.options.workdirs.prepare(
        assignment,
        path => this.call({ method: 'run.waiting-directory', params: { runId, path } }),
        controller.signal,
      )
      const skillDirectory = backend.skillDirectory ?? DEFAULT_SKILL_DIRECTORIES[assignment.agent.provider]
      const { skipped } = await materializeSkills(lease.path, skillDirectory, assignment.skills)
      if (skipped.length > 0) {
        this.options.logger.warn('team-daemon: run %s kept existing skill directories: %s', runId, skipped.join(', '))
      }
    } catch (error: unknown) {
      await lease?.release()
      await this.finish(run, {
        ok: false,
        reason: controller.signal.aborted ? 'cancelled' : 'environment_prepare_failed',
        message: error instanceof Error ? error.message : String(error),
        backendSessionRef,
      })
      return
    }
    // Reporter calls are serialized so `started` precedes every event batch.
    let chain: Promise<void> = Promise.resolve()
    const serial = (operation: () => Promise<void>): Promise<void> => {
      const next = chain.then(operation)
      chain = next.catch(() => {})
      return next
    }
    const reporter: RunReporter = {
      started: info => serial(async () => {
        backendSessionRef = info.backendSessionRef
        await this.call({ method: 'run.started', params: { runId, workdir: info.workdir, backendSessionRef: info.backendSessionRef } })
      }),
      waitingDirectory: path => serial(() => this.call({ method: 'run.waiting-directory', params: { runId, path } })),
      events: events => serial(async () => {
        if (events.length === 0) return
        await this.call({ method: 'run.events', params: { runId, events: events.map(boundEvent) } })
      }),
    }
    let outcome: RunOutcome
    try {
      outcome = await backend.execute(assignment, reporter, controller.signal, { workdir: lease.path, env: runEnv(assignment) })
    } catch (error: unknown) {
      outcome = {
        ok: false,
        reason: controller.signal.aborted ? 'cancelled' : 'agent_error.unknown',
        message: error instanceof Error ? error.message : String(error),
        backendSessionRef,
      }
    } finally {
      await lease.release()
    }
    await chain
    await this.finish(run, outcome)
  }

  private async finish(run: ActiveRun, outcome: RunOutcome): Promise<void> {
    if (run.hostCancelled) return
    const runId = run.assignment.run.id
    if (outcome.ok) {
      await this.report({
        method: 'run.completed',
        params: { runId, resultSummary: outcome.resultSummary, usage: outcome.usage, backendSessionRef: outcome.backendSessionRef },
      })
      return
    }
    let reason: RunFailureReason = outcome.reason
    // A daemon shutdown aborts runs; the Host should retry them elsewhere.
    if (this.stopped && reason === 'cancelled') reason = 'runtime_offline'
    await this.report({ method: 'run.failed', params: { runId, reason, message: outcome.message, backendSessionRef: outcome.backendSessionRef } })
  }

  private async call(request: DaemonRequest): Promise<void> {
    await this.options.transport.request(request)
  }

  /** Terminal reports tolerate an already-terminal run (e.g. cancelled on the Host meanwhile). */
  private async report(request: DaemonRequest): Promise<void> {
    try {
      await this.options.transport.request(request)
    } catch (error: unknown) {
      this.warn(`reporting ${request.method} failed`, error)
    }
  }

  private async readState(): Promise<RunId[]> {
    try {
      const value = JSON.parse(await readFile(this.options.stateFile, 'utf8')) as { activeRunIds?: unknown }
      return Array.isArray(value.activeRunIds) ? value.activeRunIds.filter((id): id is RunId => typeof id === 'string') : []
    } catch {
      return []
    }
  }

  private async writeState(): Promise<void> {
    try {
      await mkdir(dirname(this.options.stateFile), { recursive: true })
      await writeFile(this.options.stateFile, JSON.stringify({ activeRunIds: this.activeRunIds() }))
    } catch (error: unknown) {
      this.warn('writing daemon state failed', error)
    }
  }

  private warn(message: string, error: unknown): void {
    this.options.logger.warn('team-daemon: %s: %s', message, error instanceof Error ? error.message : String(error))
  }
}

/** Apply the contract's per-event bounds before the frame leaves the machine. */
function boundEvent(event: RunEvent): RunEvent {
  if (event.type !== 'tool-result' || event.output.length <= MAX_TOOL_OUTPUT) return event
  const marker = '\n…[truncated]'
  return { ...event, output: event.output.slice(0, MAX_TOOL_OUTPUT - marker.length) + marker }
}
