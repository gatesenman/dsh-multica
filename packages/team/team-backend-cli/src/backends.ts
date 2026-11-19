/** CLI backend implementations registered into `ctx.teamBackends`. */
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import * as subagentAcp from '@deepseek-ai/dsh-subagent-acp'
import * as subagentClaudeCode from '@deepseek-ai/dsh-subagent-claude-code'
import * as subagentCodex from '@deepseek-ai/dsh-subagent-codex'
import type { AgentDefinition, RunAssignment, RunFailureReason, RunId, RunOutcome, RunReporter } from '@deepseek-ai/dsh-team-contracts'
import {
  boundMessage, classifyAgentError, DEFAULT_SKILL_DIRECTORIES, detectCli, type DaemonRunBackend, type RunEnvironment,
} from '@deepseek-ai/dsh-team-daemon'
import { runDriver, type DriverInvocation } from './drivers.ts'
import { parseAcp, parseCodexAppServer, parseStreamJson, RunTranscript } from './protocol.ts'
import { StderrTail, tappedSpawn } from './spawn.ts'

type Provider = AgentDefinition['provider']

/** How a provider's CLI is driven. */
export type CliProtocol = 'claude-code' | 'codex' | 'acp' | 'stream-json'

/** Per-provider settings; every field has a built-in default except a generic `acp` command. */
export interface CliProviderConfig {
  /** Register this provider (default true). */
  enabled?: boolean
  /** Executable name or absolute path. */
  command?: string
  /** Protocol arguments; for `stream-json`, `{prompt}` and `{model}` placeholders are substituted. */
  args?: string[]
  /** Extra arguments appended when the agent names a model (`stream-json`; `{model}` substituted). */
  modelArgs?: string[]
  /** Arguments printing the CLI version during detection. */
  versionArgs?: string[]
  /** Extra child environment (API keys, config dirs) layered over the scrubbed parent environment. */
  env?: Record<string, string>
}

/** Built-in provider table. */
export interface CliProviderDefinition {
  readonly provider: Provider
  readonly protocol: CliProtocol
  readonly command: string
  readonly args: readonly string[]
  readonly modelArgs: readonly string[]
  readonly versionArgs: readonly string[]
}

export const CLI_PROVIDERS: readonly CliProviderDefinition[] = [
  { provider: 'claude-code', protocol: 'claude-code', command: 'claude', args: [], modelArgs: [], versionArgs: ['--version'] },
  { provider: 'codex', protocol: 'codex', command: 'codex', args: ['app-server'], modelArgs: [], versionArgs: ['--version'] },
  { provider: 'gemini', protocol: 'acp', command: 'gemini', args: ['--experimental-acp'], modelArgs: [], versionArgs: ['--version'] },
  { provider: 'qwen', protocol: 'acp', command: 'qwen', args: ['--experimental-acp'], modelArgs: [], versionArgs: ['--version'] },
  { provider: 'kimi', protocol: 'acp', command: 'kimi', args: ['--acp'], modelArgs: [], versionArgs: ['--version'] },
  { provider: 'opencode', protocol: 'acp', command: 'opencode', args: ['acp'], modelArgs: [], versionArgs: ['--version'] },
  { provider: 'acp', protocol: 'acp', command: '', args: [], modelArgs: [], versionArgs: ['--version'] },
  {
    provider: 'cursor-agent', protocol: 'stream-json', command: 'cursor-agent',
    args: ['--print', '--output-format', 'stream-json', '--force', '{prompt}'], modelArgs: ['--model', '{model}'], versionArgs: ['--version'],
  },
  {
    provider: 'copilot', protocol: 'stream-json', command: 'copilot',
    args: ['-p', '{prompt}', '--allow-all-tools', '--output-format', 'stream-json'], modelArgs: ['--model', '{model}'], versionArgs: ['--version'],
  },
  {
    provider: 'grok', protocol: 'stream-json', command: 'grok',
    args: ['-p', '{prompt}', '--output-format', 'stream-json'], modelArgs: ['--model', '{model}'], versionArgs: ['--version'],
  },
]

/** Shared knobs for every CLI backend. */
export interface CliBackendOptions {
  readonly claudePermissionMode: string
  readonly codexPermissionMode: string
  readonly acpPermission: 'allow' | 'reject'
  readonly disposeGraceMs: number
  readonly flushIntervalMs: number
  /** Observe every spawned child (tests). */
  readonly onSpawn?: ((handle: SubprocessHandle, spec: SubprocessSpawnSpec) => void) | undefined
}

function fillPlaceholders(args: readonly string[], values: Readonly<Record<string, string>>): string[] {
  return args.map(arg => arg.replace(/\{(prompt|model)\}/g, (_, key: string) => values[key] ?? ''))
}

/** Join system context and the task: CLIs take one prompt. */
export function renderPrompt(assignment: RunAssignment): string {
  const parts = [assignment.prompt.system, assignment.agent.instructions, assignment.prompt.user]
  return parts.filter(part => part.trim() !== '').join('\n\n')
}

/** Environment for one run: provider config, credential refs resolved on this machine, then RUN_ENV. */
function childEnv(assignment: RunAssignment, provider: CliProviderConfig, environment: RunEnvironment): Record<string, string> {
  const credentials: Record<string, string> = {}
  for (const [name, ref] of Object.entries(assignment.agent.envCredentialRefs)) {
    const value = process.env[ref]
    if (value !== undefined) credentials[name] = value
  }
  return { ...provider.env, ...credentials, ...environment.env }
}

/** One external CLI exposed as a team execution backend. */
export class CliRunBackend implements DaemonRunBackend {
  readonly provider: Provider
  readonly skillDirectory: string
  private executable: string | undefined

  constructor(
    private readonly ctx: Context,
    private readonly definition: CliProviderDefinition,
    private readonly config: CliProviderConfig,
    private readonly options: CliBackendOptions,
  ) {
    this.provider = definition.provider
    this.skillDirectory = DEFAULT_SKILL_DIRECTORIES[definition.provider] ?? '.agents/skills'
  }

  private get command(): string {
    return this.config.command ?? this.definition.command
  }

  async detect(signal: AbortSignal): Promise<{ cliVersion: string | null; models: readonly string[] } | null> {
    if (this.command === '') return null
    const found = await detectCli(this.command, this.config.versionArgs ?? this.definition.versionArgs, signal)
    this.executable = found?.path
    return found === null ? null : { cliVersion: found.version, models: [] }
  }

  async execute(assignment: RunAssignment, reporter: RunReporter, signal: AbortSignal, environment?: RunEnvironment): Promise<RunOutcome> {
    if (environment === undefined) {
      return { ok: false, reason: 'environment_prepare_failed', message: `${this.provider} needs a prepared workdir`, backendSessionRef: null }
    }
    if (this.executable === undefined && this.command !== '') {
      await this.detect(signal).catch(() => null)
    }
    if (this.executable === undefined) {
      return {
        ok: false, reason: 'agent_error.runtime_missing_executable', backendSessionRef: null,
        message: `${this.command || this.provider} was not found on this runtime's PATH`,
      }
    }
    const transcript = new RunTranscript()
    const stderr = new StderrTail()
    await reporter.started({ workdir: environment.workdir, backendSessionRef: null })
    let delivering: Promise<void> = Promise.resolve()
    const flush = (): Promise<void> => {
      const batch = transcript.drain()
      if (batch.length === 0) return delivering
      delivering = delivering.then(() => reporter.events(batch)).catch((error: unknown) => {
        this.ctx.logger.warn('team-backend-cli: event delivery failed: %s', error instanceof Error ? error.message : String(error))
      })
      return delivering
    }
    const timer = setInterval(() => { void flush() }, this.options.flushIntervalMs)
    let processFacts: { stopReason: string; output: string; spawnError?: Error } | undefined
    try {
      processFacts = await this.run(assignment, environment, transcript, stderr, signal)
    } catch (error: unknown) {
      processFacts = { stopReason: 'error', output: '', spawnError: error instanceof Error ? error : new Error(String(error)) }
    } finally {
      clearInterval(timer)
      await flush()
    }
    return this.outcome(processFacts, transcript, stderr, signal)
  }

  private outcome(
    facts: { stopReason: string; output: string; spawnError?: Error },
    transcript: RunTranscript,
    stderr: StderrTail,
    signal: AbortSignal,
  ): RunOutcome {
    const backendSessionRef = transcript.sessionId ?? null
    if (signal.aborted || facts.stopReason === 'aborted') {
      return { ok: false, reason: 'cancelled', message: 'the run was cancelled', backendSessionRef }
    }
    const failed = facts.stopReason !== 'completed' || transcript.resultIsError
    if (failed) {
      const detail = [transcript.errorText, facts.spawnError?.message, stderr.value].filter(Boolean).join('\n')
      let reason: RunFailureReason = classifyAgentError(detail, 'agent_error.process_failure')
      if (facts.spawnError !== undefined && /ENOENT|not found/i.test(facts.spawnError.message)) reason = 'agent_error.runtime_missing_executable'
      if (facts.stopReason === 'max-tokens') reason = 'agent_error.context_overflow'
      if (facts.stopReason === 'refusal') reason = 'agent_blocked'
      return { ok: false, reason, message: boundMessage(detail || `${this.provider} stopped with ${facts.stopReason}`), backendSessionRef }
    }
    const summary = transcript.finalText ?? (facts.output === '' ? undefined : facts.output)
    if (summary === undefined) {
      return {
        ok: false, reason: 'agent_error.empty_or_unparseable_output', backendSessionRef,
        message: boundMessage(stderr.value || `${this.provider} produced no parseable output`),
      }
    }
    return { ok: true, resultSummary: summary.slice(0, 16000), usage: transcript.usage, backendSessionRef }
  }

  private async run(
    assignment: RunAssignment,
    environment: RunEnvironment,
    transcript: RunTranscript,
    stderr: StderrTail,
    signal: AbortSignal,
  ): Promise<{ stopReason: string; output: string }> {
    const env = childEnv(assignment, this.config, environment)
    const prompt = renderPrompt(assignment)
    const model = assignment.agent.model ?? undefined
    const realSpawn = (spec: SubprocessSpawnSpec): SubprocessHandle => this.ctx.subprocess.spawn(spec)
    const parser = this.definition.protocol === 'codex' ? parseCodexAppServer
      : this.definition.protocol === 'acp' ? parseAcp : parseStreamJson
    const spawn = tappedSpawn(realSpawn, {
      executable: this.definition.protocol === 'acp' ? undefined : this.executable,
      env,
      onStdoutLine: (line) => { parser(line, transcript) },
      onSpawn: this.options.onSpawn,
    }, stderr)
    if (this.definition.protocol === 'stream-json') return this.runStreamJson(spawn, environment.workdir, prompt, model, signal)
    const driver = this.driverFor(env, model)
    return runDriver(this.ctx, driver, { cwd: environment.workdir, prompt, signal, spawn })
  }

  private driverFor(env: Record<string, string>, model: string | undefined): DriverInvocation {
    const providerName = `team-${this.provider}`
    const grace = this.options.disposeGraceMs
    switch (this.definition.protocol) {
      case 'claude-code':
        return {
          plugin: subagentClaudeCode,
          providerName,
          config: {
            providerName, env, permissionMode: this.options.claudePermissionMode, disposeGraceMs: grace,
            ...model === undefined ? {} : { model },
          },
        }
      case 'codex':
        return {
          plugin: subagentCodex,
          providerName,
          config: {
            providerName, env, permissionMode: this.options.codexPermissionMode, disposeGraceMs: grace,
            ...model === undefined ? {} : { model },
          },
        }
      default:
        return {
          plugin: subagentAcp,
          providerName,
          config: {
            providerName, env, command: this.executable, args: this.config.args ?? [...this.definition.args],
            permission: this.options.acpPermission, disposeGraceMs: grace,
          },
        }
    }
  }

  /** Headless one-shot CLIs printing stream-json lines on stdout. */
  private async runStreamJson(
    spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle,
    cwd: string,
    prompt: string,
    model: string | undefined,
    signal: AbortSignal,
  ): Promise<{ stopReason: string; output: string }> {
    const values = { prompt, model: model ?? '' }
    const args = [
      ...fillPlaceholders(this.config.args ?? this.definition.args, values),
      ...model === undefined ? [] : fillPlaceholders(this.config.modelArgs ?? this.definition.modelArgs, values),
    ]
    const handle = spawn({
      argv: [this.executable ?? this.command, ...args],
      cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: this.options.disposeGraceMs,
      signal,
      env: {},
    })
    handle.stdin?.end()
    // Drain the tapped views so the child never blocks on a full pipe.
    handle.stdout?.resume()
    handle.stderr?.resume()
    const outcome = await handle.done
    await handle.waitForExit().catch(() => true)
    if (signal.aborted) return { stopReason: 'aborted', output: '' }
    return { stopReason: outcome.exitCode === 0 ? 'completed' : 'error', output: '' }
  }

  async steer(_runId: RunId, _text: string): Promise<boolean> {
    // One-shot CLI runs take no mid-run input.
    return false
  }
}
