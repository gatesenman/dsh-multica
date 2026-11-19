/** The team-plane services the REST surface reads, resolved per request so late or missing providers degrade to 503. */
import type {
  AgentId, AutopilotId, Principal, TeamAccessPolicy, TeamAgentDirectory, TeamAuthService, TeamAutopilotService, TeamBoardService,
  TeamChannelService, TeamChatService, TeamDispatcher, TeamRunQueue, TeamRuntimeRegistry, TeamVcsService, TeamWorkspaceService,
  UserId, WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { ApiError } from './errors.ts'

/** Every ctx key the API consumes. Each one is optional: an absent provider answers 503 `unavailable` on its routes. */
export interface TeamServices {
  readonly teamAuth?: TeamAuthService | undefined
  readonly teamWorkspaces?: TeamWorkspaceService | undefined
  readonly teamAccess?: TeamAccessPolicy | undefined
  readonly teamBoard?: TeamBoardService | undefined
  readonly teamAgents?: TeamAgentDirectory | undefined
  readonly teamRuns?: TeamRunQueue | undefined
  readonly teamDispatch?: TeamDispatcher | undefined
  readonly teamChat?: TeamChatService | undefined
  readonly teamRuntimes?: TeamRuntimeRegistry | undefined
  readonly teamAutopilots?: TeamAutopilotService | undefined
  readonly teamVcs?: TeamVcsService | undefined
  readonly teamChannels?: TeamChannelService | undefined
}

/** The ctx keys of {@link TeamServices}, in display order. */
export const TEAM_SERVICE_KEYS = [
  'teamAuth', 'teamWorkspaces', 'teamAccess', 'teamBoard', 'teamAgents', 'teamRuns', 'teamDispatch', 'teamChat',
  'teamRuntimes', 'teamAutopilots', 'teamVcs', 'teamChannels',
] as const satisfies readonly (keyof TeamServices)[]

/** @deprecated `previewSchedule` is part of `TeamAutopilotService` (contracts v2). */
export type AutopilotSchedulePreview = Pick<TeamAutopilotService, 'previewSchedule'>

/**
 * Return a required service or throw 503.
 * @param services - the resolved service table.
 * @param key - ctx key.
 */
export function need<K extends keyof TeamServices>(services: TeamServices, key: K): NonNullable<TeamServices[K]> {
  const service = services[key]
  if (service === undefined) throw new ApiError('unavailable', `${key} is not available on this server`)
  return service
}

/** The user behind a principal; agent-run principals act as their agent and have none. */
export function userIdOf(principal: Principal): UserId | undefined {
  return principal.kind === 'agent-run' ? undefined : principal.userId
}

/**
 * Whether a principal belongs to a workspace: members (and their daemons) by
 * membership; an agent-run token only inside the workspace it was minted for.
 */
export function isMember(services: TeamServices, principal: Principal, workspaceId: WorkspaceId): boolean {
  if (principal.kind === 'agent-run') return principal.workspaceId === workspaceId
  return services.teamWorkspaces?.roleOf(workspaceId, principal.userId) !== undefined
}

/** Narrow helper for ids arriving as strings on the wire. */
export const asId = {
  workspace: (value: string) => value as WorkspaceId,
  agent: (value: string) => value as AgentId,
  autopilot: (value: string) => value as AutopilotId,
}
