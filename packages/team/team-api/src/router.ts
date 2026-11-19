/** Minimal method + path-pattern router for the `/api/team/v1` subtree. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Principal, Workspace } from '@deepseek-ai/dsh-team-contracts'
import type { TeamServices } from './services.ts'

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

/** Per-request state handed to a route handler. */
export interface RouteContext {
  readonly req: IncomingMessage
  readonly res: ServerResponse
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
  readonly services: TeamServices
  /** Authenticated principal; routes declared `auth: false` receive `null`. */
  readonly principal: Principal
  /** The workspace named by `:ws`, after the existence and membership checks. */
  readonly workspace: Workspace
  /** Parse the JSON body (cached; capped by the configured byte limit). */
  body(): Promise<unknown>
}

/** A handler returns the JSON value to send with `status` (default 200), or `undefined` when it wrote the response itself. */
export type RouteResult = { readonly status?: number; readonly json: unknown } | undefined

export interface RouteDefinition {
  readonly method: HttpMethod
  /** Path below the API root, e.g. `/workspaces/:ws/issues/:issue`. */
  readonly path: string
  /** False only for health. */
  readonly auth?: boolean
  /** Body cap override for upload routes. */
  readonly maxBodyBytes?: number
  readonly handler: (ctx: RouteContext) => Promise<RouteResult> | RouteResult
}

export interface CompiledRoute extends RouteDefinition {
  readonly segments: readonly string[]
}

/** Compile route patterns once. */
export function compileRoutes(routes: readonly RouteDefinition[]): CompiledRoute[] {
  return routes.map(route => ({ ...route, segments: route.path.split('/').filter(Boolean) }))
}

/**
 * Match a path (relative to the API root) against the table.
 * @returns the route with its params, `'method'` when only the method differs, or undefined.
 */
export function matchRoute(
  routes: readonly CompiledRoute[], method: string, path: string,
): { route: CompiledRoute; params: Record<string, string> } | 'method' | undefined {
  const parts = path.split('/').filter(Boolean)
  let methodMismatch = false
  for (const route of routes) {
    if (route.segments.length !== parts.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < parts.length; i++) {
      const pattern = route.segments[i] ?? ''
      const part = parts[i] ?? ''
      if (pattern.startsWith(':')) {
        let decoded: string
        try {
          decoded = decodeURIComponent(part)
        } catch {
          ok = false
          break
        }
        params[pattern.slice(1)] = decoded
      } else if (pattern !== part) {
        ok = false
        break
      }
    }
    if (!ok) continue
    if (route.method !== method) {
      methodMismatch = true
      continue
    }
    return { route, params }
  }
  return methodMismatch ? 'method' : undefined
}
