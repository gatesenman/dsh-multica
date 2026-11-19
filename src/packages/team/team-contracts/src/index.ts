/**
 * Shared contracts of the dsh team plane (Multica-aligned capabilities):
 * branded ids, zod entity schemas, the host⇄daemon protocol, Cordis event and
 * Context declarations, and the Service Definitions each workstream implements.
 * This package has no plugin `apply`; it is types + validators + pure helpers.
 */
import './context.ts'
export type { TeamContext } from './context.ts'
export * from './ids.ts'
export * from './workspace.ts'
export * from './board.ts'
export * from './mention.ts'
export * from './agents.ts'
export * from './runs.ts'
export * from './runtime.ts'
export * from './automation.ts'
export * from './vcs.ts'
export * from './channels.ts'
export * from './services.ts'
export * from './api.ts'
export type * from './events.ts'

/** Contract version; bump on any breaking change and note it in docs/multica-alignment/CONTRACTS-CHANGELOG.md. */
export const TEAM_CONTRACTS_VERSION = 3
