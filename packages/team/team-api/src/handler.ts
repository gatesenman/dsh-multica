/** The request handler mounted at `/api/team/v1`: CSRF guard → auth → workspace membership → route → error mapping. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { TEAM_API_ROUTES, type Principal, type Workspace, type WorkspaceId } from '@deepseek-ai/dsh-team-contracts'
import { ApiError, TEAM_ERROR_STATUS, teamErrorCode } from './errors.ts'
import { header, isLoopbackPeer, readJsonBody, sendJson } from './http.ts'
import { compileRoutes, matchRoute, type RouteContext } from './router.ts'
import { TEAM_ROUTES } from './routes.ts'
import { isMember, need, type TeamServices } from './services.ts'
import type { TeamEventHub } from './sse.ts'

export interface TeamApiHandlerOptions {
  /** Resolve the current services (per request). */
  readonly services: () => TeamServices
  readonly hub: TeamEventHub
  /** Default JSON body ceiling in bytes. */
  readonly maxBodyBytes: number
  /**
   * Single-user mode: a credential-less request from a loopback peer acts as
   * `teamAuth.ensureLocalOwner()`. Never enable on a network-reachable server.
   */
  readonly localOwner: boolean
  /**
   * Local-owner mode only: whether a request is authenticated as this dsh
   * process's operator by another surface (the Web Connection's browser
   * cookie). Such requests also act as the local owner.
   */
  readonly operator?: (req: IncomingMessage) => boolean
  /** Log unexpected handler failures. */
  readonly onError?: (error: unknown) => void
}

const ROOT = TEAM_API_ROUTES.rest
const EVENTS_PATH = TEAM_API_ROUTES.events.slice(ROOT.length)
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

function hasCredentials(req: IncomingMessage): boolean {
  return header(req, 'authorization') !== undefined || header(req, 'cookie') !== undefined
}

/** Reject cross-site browser writes: a present `Origin` must name the request's own host. */
function checkOrigin(req: IncomingMessage): void {
  if (!MUTATING.has(req.method ?? '')) return
  const origin = header(req, 'origin')
  if (origin === undefined) return
  let host: string
  try {
    host = new URL(origin).host
  } catch {
    throw new ApiError('forbidden', 'malformed Origin')
  }
  if (host !== header(req, 'host')) throw new ApiError('forbidden', 'cross-origin request rejected')
}

async function authenticate(req: IncomingMessage, services: TeamServices, options: TeamApiHandlerOptions): Promise<Principal> {
  const auth = need(services, 'teamAuth')
  const principal = await auth.authenticate(req.headers)
  if (principal !== null) return principal
  const anonymousLoopback = !hasCredentials(req) && isLoopbackPeer(req)
  const operator = header(req, 'authorization') === undefined && options.operator?.(req) === true
  if (options.localOwner && (anonymousLoopback || operator)) {
    const owner = await auth.ensureLocalOwner()
    return { kind: 'user', userId: owner.id }
  }
  throw new ApiError('unauthenticated', 'authentication required')
}

function workspaceFor(services: TeamServices, principal: Principal, id: string): Workspace {
  const workspace = need(services, 'teamWorkspaces').get(id as WorkspaceId)
  if (workspace === undefined) throw new ApiError('not_found', 'workspace not found')
  if (!isMember(services, principal, workspace.id)) throw new ApiError('forbidden', 'not a member of this workspace')
  return workspace
}

/**
 * Build the `/api/team/v1` prefix handler.
 * @param options - service resolver, SSE hub, limits, and local-owner policy.
 */
export function createTeamApiHandler(options: TeamApiHandlerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const routes = compileRoutes(TEAM_ROUTES)
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://team.invalid')
    const path = url.pathname.slice(ROOT.length) || '/'
    const method = req.method ?? 'GET'
    const services = options.services()
    try {
      if (path === EVENTS_PATH) {
        if (method !== 'GET') throw new ApiError('invalid', 'method not allowed')
        const principal = await authenticate(req, services, options)
        const filter = url.searchParams.get('workspaceId') ?? undefined
        if (filter !== undefined) workspaceFor(services, principal, filter)
        options.hub.attach(res, principal, filter as WorkspaceId | undefined)
        return
      }
      const match = matchRoute(routes, method, path)
      if (match === undefined) throw new ApiError('not_found', `no route for ${method} ${url.pathname}`)
      if (match === 'method') {
        sendJson(res, 405, { error: { code: 'invalid', message: 'method not allowed' } })
        return
      }
      const { route, params } = match
      checkOrigin(req)
      const principal = route.auth === false ? null : await authenticate(req, services, options)
      const workspace = params['ws'] === undefined || principal === null ? null : workspaceFor(services, principal, params['ws'])
      let body: Promise<unknown> | undefined
      const ctx = {
        req, res, url, params, services,
        principal: principal as Principal,
        workspace: workspace as Workspace,
        body: () => (body ??= readJsonBody(req, route.maxBodyBytes ?? options.maxBodyBytes)),
      } satisfies RouteContext
      const result = await route.handler(ctx)
      if (result !== undefined) sendJson(res, result.status ?? 200, result.json)
    } catch (error) {
      const code = teamErrorCode(error)
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (code === undefined) {
        options.onError?.(error)
        sendJson(res, 500, { error: { code: 'internal', message: 'internal error' } })
        return
      }
      const status = TEAM_ERROR_STATUS[code]
      if (status === 401) res.setHeader('www-authenticate', 'Bearer realm="dsh-team"')
      sendJson(res, status, { error: { code, message: (error as Error).message } })
    }
  }
}
