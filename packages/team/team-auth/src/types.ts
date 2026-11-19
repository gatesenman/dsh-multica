/**
 * Local types of the team-auth package. The login, magic-link, and invitation
 * operations it offered beyond the Phase 1 contract are now part of
 * `TeamAuthService` / `TeamWorkspaceService` in `@deepseek-ai/dsh-team-contracts` (v2).
 * @module @deepseek-ai/dsh-team-auth/src/types
 */

import type { TeamAuthService, TeamWorkspaceService } from '@deepseek-ai/dsh-team-contracts'

export type { Invitation, IssuedSession } from '@deepseek-ai/dsh-team-contracts'

/** Token families; the stored record decides the principal, never the prefix. */
export type TeamTokenKind = 'session' | 'pat' | 'daemon' | 'run'

/**
 * @deprecated Merged into `TeamAuthService` (contracts v2); kept as an alias for existing imports.
 */
export type TeamAuthExtension = Pick<TeamAuthService,
  'createUser' | 'findUserByEmail' | 'setPassword' | 'loginWithPassword' | 'requestMagicLink' | 'consumeMagicLink' | 'logout'>

/**
 * @deprecated Merged into `TeamWorkspaceService` (contracts v2); kept as an alias for existing imports.
 */
export type TeamWorkspaceExtension = Pick<TeamWorkspaceService, 'invitations' | 'acceptInvitation' | 'revokeInvitation'>
