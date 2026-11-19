/**
 * Run one task through an existing dsh subagent driver plugin
 * (`dsh-subagent-claude-code`, `dsh-subagent-codex`, `dsh-subagent-acp`)
 * inside an isolated scope: the driver registers into a private provider
 * table and spawns through this run's tapped `subprocess`, so per-run
 * environment and output observation never leak into the shared services.
 */
import type { Context, Plugin } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'

/** The structural slice of a subagent provider this backend calls. */
interface DriverProvider {
  readonly name: string
  start(request: unknown): Promise<{
    readonly result: Promise<{ readonly output: readonly { readonly type: string; readonly text?: string }[]; readonly stopReason: string }>
    dispose(): Promise<void>
  }>
}

/** Terminal facts of one driver run. */
export interface DriverResult {
  readonly output: string
  readonly stopReason: string
}

/** One driver plugin plus its per-run config. */
export interface DriverInvocation {
  readonly plugin: Plugin
  readonly config: Record<string, unknown>
  readonly providerName: string
}

/**
 * Mount `driver` privately, start one run, and settle it.
 * @param ctx - backend plugin context (parent of the private scope).
 * @param driver - driver plugin module and config.
 * @param run - absolute cwd, prompt text, cancellation, and the spawn this run uses.
 */
export async function runDriver(
  ctx: Context,
  driver: DriverInvocation,
  run: {
    readonly cwd: string
    readonly prompt: string
    readonly signal: AbortSignal
    readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  },
): Promise<DriverResult> {
  const providers = new Map<string, DriverProvider>()
  const scope = ctx.isolate('subagents').isolate('subprocess')
  const services = await scope.plugin({
    name: 'team-backend-cli:driver-services',
    apply(serviceCtx: Context) {
      serviceCtx.provide('subagents', {
        registerProvider(provider: DriverProvider) {
          providers.set(provider.name, provider)
          return () => { providers.delete(provider.name) }
        },
      })
      serviceCtx.provide('subprocess', { spawn: run.spawn })
    },
  })
  try {
    const fiber = await scope.plugin(driver.plugin, driver.config)
    try {
      const provider = providers.get(driver.providerName)
      if (provider === undefined) throw new Error(`driver did not register provider ${driver.providerName}`)
      const started = await provider.start({
        cwd: run.cwd,
        prompt: [{ type: 'text', text: run.prompt }],
        // Out-of-process drivers never read the parent Agent.
        parent: undefined,
        signal: run.signal,
      })
      try {
        const result = await started.result
        const output = result.output.map(block => block.type === 'text' ? block.text ?? '' : '').join('')
        return { output, stopReason: result.stopReason }
      } finally {
        await started.dispose()
      }
    } finally {
      await fiber.dispose()
    }
  } finally {
    await services.dispose()
  }
}
