/**
 * Execution backends for external agent CLIs: Claude Code and Codex through
 * the existing dsh subagent drivers, Gemini / Qwen / Kimi / OpenCode / any
 * ACP agent through the ACP driver, and stream-json adapters for Cursor
 * Agent, Copilot, and Grok. Failures are classified into `agent_error.*`.
 * @module @deepseek-ai/dsh-team-backend-cli
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-subprocess'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import type {} from '@deepseek-ai/dsh-team-daemon'
import { CLI_PROVIDERS, CliRunBackend, type CliProviderConfig } from './backends.ts'

export { CLI_PROVIDERS, CliRunBackend, renderPrompt } from './backends.ts'
export type { CliBackendOptions, CliProtocol, CliProviderConfig, CliProviderDefinition } from './backends.ts'
export { parseAcp, parseCodexAppServer, parseStreamJson, RunTranscript } from './protocol.ts'
export { lineSplitter, retargetArgv, StderrTail, tappedSpawn, type SpawnTap } from './spawn.ts'
export { runDriver, type DriverInvocation, type DriverResult } from './drivers.ts'

export const name = 'team-backend-cli'
export const inject = ['teamBackends', 'subprocess']

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

export interface Config {
  /** Per-provider overrides keyed by provider kind (`claude-code`, `codex`, `gemini`, `acp`, `cursor-agent`, ...). */
  providers?: Record<string, CliProviderConfig>
  /** Claude Code permission mode for unattended runs. */
  claudePermissionMode?: 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'dontAsk' | 'plan'
  /** Codex approval mode for unattended runs. */
  codexPermissionMode?: 'never' | 'approve-for-me' | 'dangerously-bypass-approvals-and-sandbox'
  /** How ACP permission prompts are answered. */
  acpPermission?: 'allow' | 'reject'
  /** Termination grace for CLI children. */
  disposeGraceMs?: number
  /** Event batch window before a flush to the Host. */
  flushIntervalMs?: number
}

const ProviderConfig: z<CliProviderConfig> = z.object({
  enabled: z.boolean().default(true),
  command: z.string(),
  args: z.array(z.string()),
  modelArgs: z.array(z.string()),
  versionArgs: z.array(z.string()),
  env: z.dict(z.string()).default({}),
})

export const Config: z<Config> = z.object({
  providers: z.dict(ProviderConfig).default({}),
  claudePermissionMode: z.union(['default', 'acceptEdits', 'auto', 'bypassPermissions', 'dontAsk', 'plan'] as const).default('bypassPermissions'),
  codexPermissionMode: z.union(['never', 'approve-for-me', 'dangerously-bypass-approvals-and-sandbox'] as const).default('approve-for-me'),
  acpPermission: z.union(['allow', 'reject'] as const).default('allow'),
  disposeGraceMs: z.natural().min(1).default(3000),
  flushIntervalMs: z.natural().default(200),
})

export function apply(ctx: Context, config: Config): void {
  const options = {
    claudePermissionMode: config.claudePermissionMode ?? 'bypassPermissions',
    codexPermissionMode: config.codexPermissionMode ?? 'approve-for-me',
    acpPermission: config.acpPermission ?? 'allow',
    disposeGraceMs: config.disposeGraceMs ?? 3000,
    flushIntervalMs: config.flushIntervalMs ?? 200,
  }
  for (const definition of CLI_PROVIDERS) {
    const provider = config.providers?.[definition.provider] ?? {}
    if (provider.enabled === false) continue
    if (definition.provider === 'acp' && provider.command === undefined) continue
    ctx.teamBackends.register(new CliRunBackend(ctx, definition, provider, options))
  }
}
