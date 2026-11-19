/**
 * Git host integrations for the dsh team plane (`ctx.teamVcs`): connections
 * with credential-stored tokens and webhook secrets, the signed webhook
 * ingress, PR auto-linking by issue key, CI/mergeability mirroring, and
 * all-merged → issue status automation. Providers live in
 * `@deepseek-ai/dsh-team-vcs-{github,gitlab,gitea}` and register through
 * `ctx.teamVcs.registerProvider`.
 * @module @deepseek-ai/dsh-team-vcs
 */
// storage.ts first: registers the team_vcs domain before the service module loads.
import './storage.ts'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import { TeamVcsServiceImpl } from './service.ts'

export type * from './types.ts'
export { vcsDomain } from './storage.ts'
export * from './provider-kit.ts'
export { TeamVcsServiceImpl, VCS_ACTIVITY, VCS_REQUEST_TIMEOUT_MS, VCS_WEBHOOK_MAX_BYTES, pullRequestId } from './service.ts'
export type { Config } from './service.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

export default TeamVcsServiceImpl
