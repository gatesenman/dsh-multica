/**
 * Runtime-registry types. `attachDaemon` (the transport-neutral push channel)
 * is part of `TeamRuntimeRegistry` in `@deepseek-ai/dsh-team-contracts` (v2);
 * these names are kept as aliases for existing imports.
 */
import type { TeamRuntimeRegistry } from '@deepseek-ai/dsh-team-contracts'

export type { DaemonPrincipal, DaemonSink } from '@deepseek-ai/dsh-team-contracts'

/** @deprecated `attachDaemon` is part of `TeamRuntimeRegistry` (contracts v2). */
export type TeamRuntimeGateway = TeamRuntimeRegistry
