/**
 * Team-plane identity: users, sessions, personal/daemon/run tokens
 * (`ctx.teamAuth`), workspaces with memberships and invitations
 * (`ctx.teamWorkspaces`), the Access policy (`ctx.teamAccess`), and the auth
 * HTTP routes under `/api/team/auth` (mounted once `ctx.webServer` exists).
 *
 * The package entry is a function plugin that mounts the three Services as
 * child fibers sharing one Config, so a profile mounts identity with one row.
 * @module @deepseek-ai/dsh-team-auth
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import { DEFAULT_AUTH_OPTIONS, MAX_RUN_TOKEN_TTL_MS, TeamAuth } from './auth.ts'
import { TeamWorkspaces } from './workspaces.ts'
import { TeamAccess } from './access.ts'
import { mountAuthRoutes } from './routes.ts'

export { TeamAuth, TEAM_SESSION_COOKIE, MAX_RUN_TOKEN_TTL_MS, readCookie, type TeamAuthOptions } from './auth.ts'
export { TeamWorkspaces, isManagerRole, roleChangeDenial, INVITATION_TTL_MS } from './workspaces.ts'
export { TeamAccess, userMayRun } from './access.ts'
export { mountAuthRoutes, AUTH_BODY_LIMIT_BYTES } from './routes.ts'
export { identityDomainSpec, workspaceDomainSpec } from './spec.ts'
export type { Invitation, IssuedSession, TeamAuthExtension, TeamTokenKind, TeamWorkspaceExtension } from './types.ts'

/** Cordis plugin name. */
export const name = 'team-auth'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** Plugin configuration. */
export interface Config {
  /** Browser session lifetime in milliseconds. */
  sessionTtlMs?: number
  /** Run-token lifetime in milliseconds; clamped to 24 h. */
  runTokenTtlMs?: number
  /** One-time login link lifetime in milliseconds. */
  magicLinkTtlMs?: number
  /** Email of the single local owner created by `ensureLocalOwner`. */
  localOwnerEmail?: string
  /** Display name of the local owner. */
  localOwnerName?: string
  /** Public base URL printed in logged login links. */
  publicUrl?: string
  /** Serve `POST /api/team/auth/local-owner` to loopback clients (desktop / single-user mode). */
  allowLocalOwner?: boolean
}

export const Config: z<Config> = z.object({
  sessionTtlMs: z.natural().min(60_000).default(DEFAULT_AUTH_OPTIONS.sessionTtlMs),
  runTokenTtlMs: z.natural().min(1_000).max(MAX_RUN_TOKEN_TTL_MS).default(DEFAULT_AUTH_OPTIONS.runTokenTtlMs),
  magicLinkTtlMs: z.natural().min(60_000).default(DEFAULT_AUTH_OPTIONS.magicLinkTtlMs),
  localOwnerEmail: z.string().default(DEFAULT_AUTH_OPTIONS.localOwnerEmail),
  localOwnerName: z.string().default(DEFAULT_AUTH_OPTIONS.localOwnerName),
  publicUrl: z.string().default(DEFAULT_AUTH_OPTIONS.publicUrl),
  allowLocalOwner: z.boolean().default(true),
})

/**
 * Mount the identity services and, when a web server is composed, the auth routes.
 * @param ctx - Plugin context.
 * @param config - Validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const options = Object.fromEntries(Object.entries({
    sessionTtlMs: config.sessionTtlMs,
    runTokenTtlMs: config.runTokenTtlMs,
    magicLinkTtlMs: config.magicLinkTtlMs,
    localOwnerEmail: config.localOwnerEmail,
    localOwnerName: config.localOwnerName,
    publicUrl: config.publicUrl,
  }).filter(([, value]) => value !== undefined))
  ctx.plugin(TeamAuth, options)
  ctx.plugin(TeamWorkspaces)
  ctx.plugin(TeamAccess)
  ctx.plugin({
    name: 'team-auth-routes',
    inject: ['teamAuth', 'webServer'],
    apply: (routeCtx: Context) => mountAuthRoutes(routeCtx, routeCtx.teamAuth as TeamAuth, {
      allowLocalOwner: config.allowLocalOwner !== false,
    }),
  })
}
