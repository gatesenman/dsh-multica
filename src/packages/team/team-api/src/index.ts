/**
 * REST + SSE surface of the team plane, mounted on `ctx.webServer` at
 * `/api/team/v1`. Every route calls the `ctx.team*` Service Definitions from
 * `@deepseek-ai/dsh-team-contracts`; services are resolved per request with
 * `ctx.get`, so a server missing a provider answers 503 on that provider's
 * routes while `/health` keeps reporting.
 * @module @deepseek-ai/dsh-team-api
 */
import type { Context } from '@deepseek-ai/cordis'

import type { IncomingHttpHeaders } from 'node:http'
import z from '@deepseek-ai/schemastery'
import { TEAM_API_ROUTES, TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { createTeamApiHandler } from './handler.ts'
import { TEAM_SERVICE_KEYS, type TeamServices } from './services.ts'
import { TEAM_EVENT_NAMES, TeamEventHub } from './sse.ts'

export { TEAM_ERROR_STATUS } from './errors.ts'
export { createTeamApiHandler, type TeamApiHandlerOptions } from './handler.ts'
export { TEAM_EVENT_NAMES, TeamEventHub, audienceOf, type TeamEventName } from './sse.ts'
export { TEAM_SERVICE_KEYS, type TeamServices, type AutopilotSchedulePreview } from './services.ts'
export { TEAM_ROUTES } from './routes.ts'

export const name = 'team-api'
export const inject = ['webServer']

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

export interface Config {
  /**
   * Treat credential-less loopback requests as the local owner
   * (`teamAuth.ensureLocalOwner()`): single-user desktop mode only.
   */
  localOwner: boolean
  /** Default JSON request body ceiling. */
  maxBodyBytes: number
  /** SSE keep-alive comment interval. */
  heartbeatMs: number
}

export const Config: z<Partial<Config>, Config> = z.object({
  localOwner: z.boolean().default(false),
  maxBodyBytes: z.natural().min(1024).default(1024 * 1024),
  heartbeatMs: z.natural().min(1000).default(25_000),
})

/** The one member of the Web `ctx.connection` the local-owner gate reads (structural; no client dependency). */
interface OperatorGate {
  readonly requestRejection?: (request: { readonly headers: IncomingHttpHeaders }) => 401 | 403 | undefined
}

/** Resolve every team service currently provided on the context. */
export function resolveTeamServices(ctx: Context): TeamServices {
  return Object.fromEntries(TEAM_SERVICE_KEYS.map(key => [key, ctx.get(key)]))
}

/** Mount the REST prefix route and the SSE fan-out. */
export function apply(ctx: Context, config: Config): void {
  const services = (): TeamServices => resolveTeamServices(ctx)
  const hub = new TeamEventHub(services, config.heartbeatMs)
  for (const event of TEAM_EVENT_NAMES) {
    ctx.on(event, (...args: unknown[]) => { hub.publish(event, args) })
  }
  ctx.effect(() => () => { hub.close() }, 'team-api: event streams')
  const handler = createTeamApiHandler({
    services,
    hub,
    maxBodyBytes: config.maxBodyBytes,
    localOwner: config.localOwner,
    operator: (req) => {
      // Present on Web profiles only. A request the Web Connection admits (its
      // Host/Origin policy plus the browser cookie) speaks for this process's operator.
      const connection = ctx.get('connection') as OperatorGate | undefined
      if (connection?.requestRejection === undefined) return false
      return connection.requestRejection({ headers: req.headers }) === undefined
    },
    onError: (error) => { ctx.logger.warn(error instanceof Error ? error : new Error(String(error))) },
  })
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: TEAM_API_ROUTES.rest, handler }), `team-api: ${TEAM_API_ROUTES.rest}`)
}
