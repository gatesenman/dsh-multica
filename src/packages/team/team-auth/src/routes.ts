/**
 * Auth HTTP routes under `/api/team/auth` on `ctx.webServer`. Errors use the
 * team API shape `{ error: { code, message } }`. The browser session travels
 * only in an HTTP-only, SameSite=Lax cookie (`Secure` over HTTPS).
 *
 * | Method + path                  | Effect |
 * |--------------------------------|--------|
 * | POST /login                    | password login → session cookie |
 * | POST /logout                   | revoke the cookie session |
 * | POST /magic-link               | log a one-time login link (always 202) |
 * | GET/POST /magic-link/consume   | exchange the link token → session cookie |
 * | GET /me                        | current principal and user |
 * | GET/POST /tokens, DELETE /tokens/:id | personal access tokens |
 * | POST /daemon-tokens            | daemon registration token |
 * | POST /local-owner              | loopback-only single-user bootstrap session |
 * @module @deepseek-ai/dsh-team-auth/src/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { TEAM_API_ROUTES, TeamError, type Principal } from '@deepseek-ai/dsh-team-contracts'
import { readCookie, TEAM_SESSION_COOKIE, type TeamAuth } from './auth.ts'
import type { IssuedSession } from './types.ts'

/** Request body cap for auth routes. */
export const AUTH_BODY_LIMIT_BYTES = 64 * 1024

const STATUS: Readonly<Record<TeamError['code'], number>> = {
  not_found: 404, forbidden: 403, unauthenticated: 401, conflict: 409, invalid: 400, unavailable: 503, rate_limited: 429,
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  const text = body === undefined ? '' : JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    ...headers,
  })
  res.end(text)
}

function sendError(res: ServerResponse, error: unknown): void {
  if (error instanceof TeamError) {
    send(res, STATUS[error.code], { error: { code: error.code, message: error.message } })
    return
  }
  send(res, 500, { error: { code: 'internal', message: 'internal error' } })
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Buffer
    size += buffer.length
    if (size > AUTH_BODY_LIMIT_BYTES) throw new TeamError('invalid', 'request body too large')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new TeamError('invalid', 'request body is not JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new TeamError('invalid', 'request body must be an object')
  return parsed as Record<string, unknown>
}

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string' || value.length === 0) throw new TeamError('invalid', `'${key}' is required`)
  return value
}

function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? ''
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.')
}

/**
 * Mount the auth routes. Injects `teamAuth` and `webServer`; the route is
 * removed when this fiber disposes.
 * @param ctx - Plugin context.
 * @param auth - The auth service implementation (for extension operations).
 * @param options - Route behavior switches.
 */
export function mountAuthRoutes(ctx: Context, auth: TeamAuth, options: { readonly allowLocalOwner: boolean }): void {
  const prefix = TEAM_API_ROUTES.auth
  const secure = (): boolean => ctx.webServer.protocol === 'https:'

  const sessionCookie = (session: IssuedSession): string => [
    `${TEAM_SESSION_COOKIE}=${encodeURIComponent(session.token)}`,
    'Path=/api/team', 'HttpOnly', 'SameSite=Lax', `Expires=${new Date(session.expiresAt).toUTCString()}`,
    ...secure() ? ['Secure'] : [],
  ].join('; ')
  const clearCookie = (): string => `${TEAM_SESSION_COOKIE}=; Path=/api/team; HttpOnly; SameSite=Lax; Max-Age=0${secure() ? '; Secure' : ''}`

  const requireUser = async (req: IncomingMessage): Promise<Principal & { kind: 'user' }> => {
    const principal = await auth.authenticate(req.headers)
    if (!principal) throw new TeamError('unauthenticated', 'sign in required')
    if (principal.kind !== 'user') throw new TeamError('forbidden', 'a user session or personal token is required')
    return principal
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.slice(prefix.length) || '/'
    const method = req.method ?? 'GET'
    const route = `${method} ${path}`

    if (route === 'POST /login') {
      const body = await readJson(req)
      const session = await auth.loginWithPassword(stringField(body, 'email'), stringField(body, 'password'))
      send(res, 200, { user: session.user }, { 'set-cookie': sessionCookie(session) })
      return
    }
    if (route === 'POST /logout') {
      const token = readCookie(req.headers.cookie, TEAM_SESSION_COOKIE)
      if (token !== undefined) await auth.logout(token)
      send(res, 200, { ok: true }, { 'set-cookie': clearCookie() })
      return
    }
    if (route === 'POST /magic-link') {
      const body = await readJson(req)
      await auth.requestMagicLink(stringField(body, 'email'))
      // Always 202: the response never reveals whether the account exists.
      send(res, 202, { ok: true })
      return
    }
    if (path === '/magic-link/consume' && (method === 'GET' || method === 'POST')) {
      const token = method === 'GET' ? url.searchParams.get('token') ?? '' : stringField(await readJson(req), 'token')
      const session = await auth.consumeMagicLink(token)
      send(res, 200, { user: session.user }, { 'set-cookie': sessionCookie(session) })
      return
    }
    if (route === 'POST /local-owner') {
      if (!options.allowLocalOwner || !isLoopback(req)) throw new TeamError('forbidden', 'local owner bootstrap is disabled')
      const owner = await auth.ensureLocalOwner()
      const session = await auth.issueSession(owner)
      send(res, 200, { user: owner }, { 'set-cookie': sessionCookie(session) })
      return
    }
    if (route === 'GET /me') {
      const principal = await auth.authenticate(req.headers)
      if (!principal) throw new TeamError('unauthenticated', 'sign in required')
      const user = principal.kind === 'agent-run' ? null : auth.getUser(principal.userId) ?? null
      send(res, 200, { principal, user })
      return
    }
    if (route === 'GET /tokens') {
      const principal = await requireUser(req)
      send(res, 200, { items: auth.listApiTokens(principal.userId) })
      return
    }
    if (route === 'POST /tokens') {
      const principal = await requireUser(req)
      const body = await readJson(req)
      send(res, 201, await auth.issueApiToken(principal.userId, stringField(body, 'label')))
      return
    }
    if (method === 'DELETE' && path.startsWith('/tokens/')) {
      const principal = await requireUser(req)
      await auth.revokeApiToken(principal.userId, decodeURIComponent(path.slice('/tokens/'.length)))
      send(res, 200, { ok: true })
      return
    }
    if (route === 'POST /daemon-tokens') {
      const principal = await requireUser(req)
      const body = await readJson(req)
      send(res, 201, await auth.issueDaemonToken(principal.userId, stringField(body, 'machineLabel')))
      return
    }
    throw new TeamError('not_found', `no auth route ${route}`)
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: prefix,
    handler: async (req, res) => {
      try {
        await handle(req, res)
      } catch (error) {
        if (!(error instanceof TeamError)) ctx.logger.warn(error)
        if (!res.headersSent) sendError(res, error)
        else res.destroy()
      }
    },
  }), 'teamAuth.routes')
}
