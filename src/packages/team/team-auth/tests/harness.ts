import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageSqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import type { Principal, User } from '@deepseek-ai/dsh-team-contracts'
import * as TeamAuthPlugin from '../src/index.ts'
import type { TeamAuth, TeamWorkspaces, TeamAccess } from '../src/index.ts'

/**
 * Poll until a service is available (child fibers activate asynchronously).
 * @param read - Reader returning the service once present.
 * @returns the service.
 */
export async function waitFor<T>(read: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('timed out waiting for service')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

export interface IdentityHarness {
  ctx: Context
  dir: string
  auth: TeamAuth
  workspaces: TeamWorkspaces
  access: TeamAccess
  /** The team-auth plugin fiber (dispose it to simulate an HMR unload). */
  authFiber: { dispose(): unknown }
  user(email: string, name?: string): Promise<{ user: User; principal: Principal & { kind: 'user' } }>
  dispose(): Promise<void>
}

/**
 * Boot storage (sqlite) + team-auth on a fresh Context.
 * @param dir - Optional data directory to reuse (restart tests).
 * @param config - team-auth config.
 * @returns the harness.
 */
export async function bootIdentity(dir?: string, config: TeamAuthPlugin.Config = {}): Promise<IdentityHarness> {
  const root = dir ?? await mkdtemp(join(tmpdir(), 'dsh-team-auth-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageSqlite, { path: join(root, 'team.db'), journalMode: 'wal' })
  await ctx.plugin(StorageDomain, { backend: 'sqlite', routes: {} })
  const authFiber = ctx.plugin(TeamAuthPlugin, config)
  await authFiber
  const auth = await waitFor(() => ctx.get('teamAuth')) as TeamAuth
  const workspaces = await waitFor(() => ctx.get('teamWorkspaces')) as TeamWorkspaces
  const access = await waitFor(() => ctx.get('teamAccess')) as TeamAccess
  return {
    ctx, dir: root, auth, workspaces, access, authFiber,
    async user(email, name = email.split('@')[0]!) {
      const user = await auth.createUser({ email, displayName: name, password: 'correct horse battery' })
      return { user, principal: { kind: 'user', userId: user.id } }
    },
    async dispose() { await ctx.fiber.dispose() },
  }
}

/**
 * Remove a harness data directory.
 * @param dir - Directory to remove.
 */
export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}
