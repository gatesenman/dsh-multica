/**
 * HMR safety: disposing the team-auth fiber removes all three services and the
 * /api/team/auth route, closes its domains, and a re-mount sees the same data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import * as TeamAuthPlugin from '../src/index.ts'
import type { TeamAuth } from '../src/index.ts'
import { bootIdentity, removeDir, waitFor, type IdentityHarness } from './harness.ts'

let h: IdentityHarness | undefined
afterEach(async () => {
  await h?.dispose()
  if (h) await removeDir(h.dir)
  h = undefined
})

describe('team-auth HMR disposal', () => {
  it('removes services and routes on dispose and re-mounts cleanly', async () => {
    h = await bootIdentity()
    const routes = new Map<string, WebRoute>()
    h.ctx.provide('webServer', {
      protocol: 'http:',
      register(route: WebRoute) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    } as never)
    await waitFor(() => routes.get('/api/team/auth'))
    const owner = await h.auth.ensureLocalOwner()

    await h.authFiber.dispose()
    expect(h.ctx.get('teamAuth')).toBeUndefined()
    expect(h.ctx.get('teamWorkspaces')).toBeUndefined()
    expect(h.ctx.get('teamAccess')).toBeUndefined()
    expect(routes.has('/api/team/auth')).toBe(false)

    // Domains were closed (re-open succeeds) and the data is intact.
    await h.ctx.plugin(TeamAuthPlugin, {})
    const auth = await waitFor(() => h!.ctx.get('teamAuth')) as TeamAuth
    expect(auth.getUser(owner.id)).toEqual(owner)
    await waitFor(() => routes.get('/api/team/auth'))
  })
})
