/**
 * The `dsh-team` command line over the team plane's REST surface
 * (`/api/team/v1`): login, workspaces, issues, agents, squads, skills,
 * runtimes, runs, autopilots, and `daemon start` (delegating to
 * `dsh --profile team-daemon`). Reads `DSH_TEAM_SERVER_URL` and
 * `DSH_TEAM_TOKEN` so agents inside runs can drive the platform.
 * @module @deepseek-ai/dsh-team-cli
 */
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'

export { runCli, rootHelp, commandHelp, EXIT, VERSION, type CliIo } from './cli.ts'
export { TeamClient, TeamApiError, type FetchLike } from './client.ts'

export const name = 'team-cli'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION
