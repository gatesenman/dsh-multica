/**
 * `dsh` execution backend: runs a claimed team run as an ordinary dsh Agent
 * Session (the same create → configure → prompt path the webhook plugin uses),
 * streams its Session events back as `RunEvent`s, and supports live steering.
 * @module @deepseek-ai/dsh-team-backend-dsh
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-workspace'
import {
  RUN_ENV, TEAM_CONTRACTS_VERSION, type RunAssignment, type RunEvent, type RunId,
  type RunOutcome, type RunReporter,
} from '@deepseek-ai/dsh-team-contracts'
import { boundMessage, classifyAgentError, type DaemonRunBackend, type RunEnvironment } from '@deepseek-ai/dsh-team-daemon'
import { assistantText, toRunEvents, UsageAccumulator } from './events.ts'

export { assistantText, toRunEvents, UsageAccumulator, TOOL_OUTPUT_LIMIT, type SessionEventLike } from './events.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Prompt or steering text delivered by a team run. */
    'team-run': {
      readonly kind: 'team-run'
      readonly runId: string
      readonly form: 'notice'
      readonly summary: string
    }
  }
}

export const name = 'team-backend-dsh'
export const inject = ['teamBackends', 'agents', 'agentDefaultModel']

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

export interface Config {
  /** Permission preset applied to every run session. */
  permissionPreset?: string
  /** Approval policy; runs are unattended, so `never` is the default. */
  approvalPolicy?: 'ask' | 'never'
  /** Agent preset used when the team agent does not name one. */
  agentPreset?: string
  /** Event batch window before a flush to the Host. */
  flushIntervalMs?: number
}

export const Config: z<Config> = z.object({
  permissionPreset: z.string().default('workspace-write'),
  approvalPolicy: z.union(['ask', 'never'] as const).default('never'),
  agentPreset: z.string(),
  flushIntervalMs: z.natural().default(200),
})

const ENV_KEYS = Object.values(RUN_ENV)

/** Mutable state of one executing run. */
interface ActiveRun {
  readonly agent: Agent
  readonly env: Readonly<Record<string, string>>
}

function splitModel(model: string | null | undefined): { provider: string; model: string } | undefined {
  if (model === null || model === undefined) return undefined
  const slash = model.indexOf('/')
  if (slash <= 0 || slash === model.length - 1) return undefined
  return { provider: model.slice(0, slash), model: model.slice(slash + 1) }
}

function teamSource(runId: string, text: string): { kind: 'team-run'; runId: string; form: 'notice'; summary: string } {
  const line = text.split('\n', 1)[0] ?? ''
  return { kind: 'team-run', runId, form: 'notice', summary: line.length > 119 ? `${line.slice(0, 118)}…` : line || 'team run' }
}

/** The `dsh` provider registered into `ctx.teamBackends`. */
export class DshRunBackend implements DaemonRunBackend {
  readonly provider = 'dsh' as const
  readonly skillDirectory = '.dsh/skills'
  private readonly active = new Map<RunId, ActiveRun>()
  private readonly bySession = new Map<string, ActiveRun>()

  constructor(private readonly ctx: Context, private readonly config: Required<Omit<Config, 'agentPreset'>> & Pick<Config, 'agentPreset'>) {
    const shellEnv = ctx.get('shellEnv')
    if (shellEnv !== undefined) {
      // RUN_ENV reaches model shell commands of the run's session only.
      shellEnv.register({
        name: 'team-run',
        variables: Object.fromEntries(ENV_KEYS.map(key => [key, { description: `Team run fact ${key}.` }])),
        resolve: (execution) => {
          const id = execution.agent?.session.header.id
          return id === undefined ? {} : { ...this.bySession.get(id)?.env }
        },
      })
    }
  }

  async detect(): Promise<{ cliVersion: string | null; models: readonly string[] } | null> {
    const selection = this.ctx.agentDefaultModel.currentSelection()
    return { cliVersion: null, models: [`${selection.provider}/${selection.model}`] }
  }

  async steer(runId: RunId, text: string): Promise<boolean> {
    const run = this.active.get(runId)
    if (run === undefined) return false
    run.agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: teamSource(runId, text) }))
    return true
  }

  async execute(assignment: RunAssignment, reporter: RunReporter, signal: AbortSignal, environment?: RunEnvironment): Promise<RunOutcome> {
    const runId = assignment.run.id
    if (environment === undefined) {
      return { ok: false, reason: 'environment_prepare_failed', message: 'the dsh backend needs a prepared workdir', backendSessionRef: null }
    }
    let handle: AgentHandle
    try {
      handle = await this.openAgent(assignment, environment, signal)
    } catch (error: unknown) {
      if (signal.aborted) return { ok: false, reason: 'cancelled', message: 'cancelled before the session started', backendSessionRef: null }
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, reason: classifyAgentError(message, 'agent_error.missing_config'), message: boundMessage(message), backendSessionRef: null }
    }
    const agent = handle.agent
    const session: Session = agent.session
    const sessionId = session.header.id
    const run: ActiveRun = { agent, env: environment.env }
    this.active.set(runId, run)
    this.bySession.set(sessionId, run)

    const usage = new UsageAccumulator()
    let lastText: string | undefined
    let turnEnd: { kind?: string; error?: { message?: string; code?: string } } | undefined
    let pending: RunEvent[] = []
    let flushing: Promise<void> = Promise.resolve()
    const flush = (): Promise<void> => {
      if (pending.length === 0) return flushing
      const batch = pending
      pending = []
      flushing = flushing.then(() => reporter.events(batch)).catch((error: unknown) => {
        this.ctx.logger.warn('team-backend-dsh: event delivery failed: %s', error instanceof Error ? error.message : String(error))
      })
      return flushing
    }
    const timer = setInterval(() => { void flush() }, this.config.flushIntervalMs)
    const stopListening = this.ctx.on('session/event', (eventSession: Session, event: SessionEvent) => {
      if (eventSession !== session) return
      const like = event as { type: string; data?: unknown }
      if (like.type === 'assistant/message') {
        usage.add((like.data as { usage?: unknown } | undefined)?.usage)
        lastText = assistantText(like) ?? lastText
      }
      if (like.type === 'turn/end') turnEnd = (like.data as { reason?: typeof turnEnd } | undefined)?.reason
      pending.push(...toRunEvents(like))
    })
    const onAbort = (): void => { agent.cancel({ kind: 'hook', reason: 'team run cancelled' }) }
    try {
      await reporter.started({ workdir: environment.workdir, backendSessionRef: sessionId })
      signal.addEventListener('abort', onAbort, { once: true })
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: assignment.prompt.user }],
        source: teamSource(runId, assignment.prompt.user),
      }))
      if (signal.aborted) onAbort()
      await agent.whenIdle()
    } finally {
      signal.removeEventListener('abort', onAbort)
      stopListening()
      clearInterval(timer)
      await flush()
      this.active.delete(runId)
      this.bySession.delete(sessionId)
      try {
        await this.ctx.get('sessions')?.flush?.(session)
      } catch {
        // persistence diagnostics belong to the persistence plugin
      }
      await handle.dispose().catch(() => {})
    }

    if (signal.aborted || turnEnd?.kind === 'aborted') {
      return { ok: false, reason: 'cancelled', message: 'the run was cancelled', backendSessionRef: sessionId }
    }
    if (turnEnd?.kind === 'error') {
      const detail = `${turnEnd.error?.code ?? 'UNKNOWN'}: ${turnEnd.error?.message ?? 'turn failed'}`
      return { ok: false, reason: classifyAgentError(detail), message: boundMessage(detail), backendSessionRef: sessionId }
    }
    if (turnEnd?.kind === 'blocked') {
      return { ok: false, reason: 'agent_blocked', message: 'the agent turn was blocked', backendSessionRef: sessionId }
    }
    if (turnEnd === undefined) {
      return { ok: false, reason: 'agent_error.empty_or_unparseable_output', message: 'the session went idle without finishing a turn', backendSessionRef: sessionId }
    }
    return {
      ok: true,
      resultSummary: lastText === undefined ? null : lastText.slice(0, 16000),
      usage: usage.value,
      backendSessionRef: sessionId,
    }
  }

  /** Resume the run's prior session when the assignment carries one, else create a fresh session. */
  private async openAgent(assignment: RunAssignment, environment: RunEnvironment, signal: AbortSignal): Promise<AgentHandle> {
    const ctx = this.ctx
    const selected = splitModel(assignment.agent.model) ?? ctx.agentDefaultModel.currentSelection()
    const agentOptions = { provider: selected.provider, model: selected.model }
    const presets = ctx.get('agentPresets')
    const presetId = this.config.agentPreset
    const system = [assignment.prompt.system, assignment.agent.instructions].filter(s => typeof s === 'string' && s.trim() !== '').join('\n\n')
    const setup = async (agentCtx: Context): Promise<void> => {
      if (presets !== undefined && presetId !== undefined) await presets.mount(agentCtx, presetId)
      if (system !== '') {
        agentCtx.systemPrompt.section({ name: 'team:run', order: 950, text: system, interpolate: false })
      }
    }
    const resumeRef = assignment.run.backendSessionRef
    let handle: AgentHandle | undefined
    if (resumeRef !== null && resumeRef !== undefined && ctx.agents.get(brandString<SessionId>(resumeRef)) === undefined) {
      try {
        handle = await ctx.agents.resume({ resumeSessionId: brandString<SessionId>(resumeRef), agentOptions, signal, setup })
      } catch (error: unknown) {
        ctx.logger.info('team-backend-dsh: cannot resume %s, starting fresh: %s', resumeRef, error instanceof Error ? error.message : String(error))
      }
    }
    if (handle === undefined) {
      const workspaceRegistry = ctx.get('workspaceRegistry')
      const workspace = workspaceRegistry === undefined ? undefined : await workspaceRegistry.create(environment.workdir)
      const sessionId = brandString<SessionId>(`team-${assignment.run.id}-${randomUUID().slice(0, 8)}`)
      handle = await ctx.agents.create({
        sessionId,
        signal,
        meta: { cwd: workspace?.path ?? environment.workdir, ...presetId === undefined ? {} : { agentPreset: presetId } },
        agentOptions,
        setup,
      })
      try {
        await workspace?.attachSession(sessionId)
      } catch (error: unknown) {
        await handle.dispose().catch(() => {})
        throw error
      }
    }
    try {
      const session = handle.agent.session
      ctx.get('permissionPresets')?.set(session, this.config.permissionPreset)
      setApprovalPolicy(session, this.config.approvalPolicy)
      ctx.get('sessionTitle')?.rename(session, `${assignment.agent.name}: ${teamSource(assignment.run.id, assignment.prompt.user).summary}`)
    } catch (error: unknown) {
      await handle.dispose().catch(() => {})
      throw error
    }
    return handle
  }
}

export function apply(ctx: Context, config: Config): void {
  const backend = new DshRunBackend(ctx, config as Required<Omit<Config, 'agentPreset'>> & Pick<Config, 'agentPreset'>)
  ctx.teamBackends.register(backend)
}
