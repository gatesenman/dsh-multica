import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageSqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as TeamAuthPlugin from '@deepseek-ai/dsh-team-auth'
import type { TeamAuth, TeamWorkspaces } from '@deepseek-ai/dsh-team-auth'
import type { Principal, User, Workspace, WorkspaceRole } from '@deepseek-ai/dsh-team-contracts'
import TeamBoard from '../src/index.ts'

export async function waitFor<T>(read: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('timed out waiting for service')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

export interface Member { user: User; principal: Principal & { kind: 'user' } }

export interface BoardHarness {
  ctx: Context
  dir: string
  auth: TeamAuth
  workspaces: TeamWorkspaces
  board: TeamBoard
  boardFiber: { dispose(): unknown }
  user(email: string): Promise<Member>
  workspace(owner: Member, slug: string, prefix: string, members?: [Member, Exclude<WorkspaceRole, 'owner'>][]): Promise<Workspace>
  dispose(): Promise<void>
}

/**
 * Boot storage (sqlite file) + real team-auth + team-board.
 * @param dir - Data directory to reuse across restarts.
 * @returns the harness.
 */
export async function bootBoard(dir?: string): Promise<BoardHarness> {
  const root = dir ?? await mkdtemp(join(tmpdir(), 'dsh-team-board-'))
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageSqlite, { path: join(root, 'team.db'), journalMode: 'wal' })
  await ctx.plugin(StorageDomain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(TeamAuthPlugin, {})
  const auth = await waitFor(() => ctx.get('teamAuth')) as TeamAuth
  const workspaces = await waitFor(() => ctx.get('teamWorkspaces')) as TeamWorkspaces
  const boardFiber = ctx.plugin(TeamBoard)
  await boardFiber
  const board = await waitFor(() => ctx.get('teamBoard')) as TeamBoard
  const h: BoardHarness = {
    ctx, dir: root, auth, workspaces, board, boardFiber,
    async user(email) {
      const user = auth.findUserByEmail(email) ?? await auth.createUser({ email, displayName: email.split('@')[0]! })
      return { user, principal: { kind: 'user', userId: user.id } }
    },
    async workspace(owner, slug, prefix, members = []) {
      const ws = await workspaces.create(owner.principal, { slug, name: slug, issuePrefix: prefix })
      for (const [member, role] of members) {
        const { invitationId } = await workspaces.invite(owner.principal, ws.id, member.user.email, role)
        await workspaces.acceptInvitation(member.principal, invitationId)
      }
      return ws
    },
    async dispose() { await ctx.fiber.dispose() },
  }
  return h
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}
