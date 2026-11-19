/**
 * Cordis Context augmentation for every team-plane service key (centralized to avoid cross-workstream edits).
 *
 * The named `Context` import below is load-bearing: it is referenced by the exported `TeamContext` alias, so
 * declaration emit keeps `import type { Context } from '@deepseek-ai/cordis'` in `lib/types/context.d.ts`.
 * That pulls cordis' own declarations into a consumer's program before this augmentation, so `Context` (which
 * cordis re-exports through `export *`) is augmented in place instead of being shadowed by a fresh interface.
 * Consumers therefore need no `import type {} from '@deepseek-ai/cordis'` ordering workaround.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {
  TeamAccessPolicy, TeamAgentDirectory, TeamAuthService, TeamAutopilotService, TeamBackendRegistry, TeamBoardService,
  TeamChannelService, TeamChatService, TeamDispatcher, TeamRunQueue, TeamRuntimeRegistry, TeamVcsService, TeamWorkspaceService,
} from './services.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    teamAuth: TeamAuthService
    teamWorkspaces: TeamWorkspaceService
    teamAccess: TeamAccessPolicy
    teamBoard: TeamBoardService
    teamAgents: TeamAgentDirectory
    teamRuns: TeamRunQueue
    teamDispatch: TeamDispatcher
    teamChat: TeamChatService
    teamRuntimes: TeamRuntimeRegistry
    teamBackends: TeamBackendRegistry
    teamAutopilots: TeamAutopilotService
    teamVcs: TeamVcsService
    teamChannels: TeamChannelService
  }
}

/** The Host Cordis `Context` with every team-plane service key attached (keeps the cordis import in emitted `.d.ts`). */
export type TeamContext = Context
