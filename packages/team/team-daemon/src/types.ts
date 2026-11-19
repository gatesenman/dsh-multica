/** Daemon-side execution types (the run environment now lives in the contracts, v2). */
import type { AgentProviderKind, TeamRunBackend } from '@deepseek-ai/dsh-team-contracts'

export type { RunEnvironment } from '@deepseek-ai/dsh-team-contracts'

/**
 * @deprecated The daemon-prepared environment and `skillDirectory` are part of `TeamRunBackend`
 * (contracts v2); kept as an alias for existing imports.
 */
export type DaemonRunBackend = TeamRunBackend

/** Backend detection result as advertised at registration. */
export interface DetectedBackend {
  readonly provider: AgentProviderKind
  readonly cliVersion: string | null
  readonly models: readonly string[]
}
