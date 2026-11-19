/**
 * REAL Loader composition: the shipped base bundle's storage rows plus the
 * shipped ws-a patch layer (sqlite backend, storage-domain routes, team-auth,
 * team-board), applied through the include patch engine exactly as a profile
 * composes layers, plus a webserver row. Creates a workspace and an issue
 * (one over HTTP auth), restarts the tree, and reads the data back.
 *
 * Only the base rows the team plane needs are kept (the rest of base would
 * start LLM providers, sandboxes, and session stores unrelated to WS-A).
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as yaml from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include, { entryListSchema, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageSqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as WebServer from '@deepseek-ai/dsh-host-webserver'
import * as TeamAuthPlugin from '@deepseek-ai/dsh-team-auth'
import type { TeamAuth, TeamWorkspaces } from '@deepseek-ai/dsh-team-auth'
import * as TeamBoardModule from '../src/index.ts'
import type { TeamBoard } from '../src/index.ts'
import { waitFor } from './harness.ts'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const BASE_ROWS_KEPT = new Set(['storage', 'storage-json', 'storage-domain'])

function readPatches(path: string): PatchOptions[] {
  const parsed = yaml.load(readFileSync(join(repo, path), 'utf8'), { schema: entryListSchema })
  if (!Array.isArray(parsed)) throw new TypeError(`${path} must be a patch list`)
  return parsed as PatchOptions[]
}

/** base (kept rows only) → ws-a layer, in profile order. */
function profilePatches(): PatchOptions[] {
  const base = readPatches('packages/bundle/base/cordis.patch.yml').map(patch => (
    patch.insert ? { ...patch, insert: patch.insert.filter(row => BASE_ROWS_KEPT.has(String(row.id))) } : patch
  ))
  return [...base, ...readPatches('packages/bundle/team-app/patches/ws-a.patch.yml')]
}

const modules = new Map<string, unknown>([
  ['@deepseek-ai/dsh-storage', Storage],
  ['@deepseek-ai/dsh-storage-json', StorageJson],
  ['@deepseek-ai/dsh-storage-sqlite', StorageSqlite],
  ['@deepseek-ai/dsh-storage-domain', StorageDomain],
  ['@deepseek-ai/dsh-host-webserver', WebServer],
  ['@deepseek-ai/dsh-team-auth', TeamAuthPlugin],
  ['@deepseek-ai/dsh-team-board', TeamBoardModule],
])

interface Booted {
  ctx: Context
  auth: TeamAuth
  workspaces: TeamWorkspaces
  board: TeamBoard
  baseUrl: string
}

async function boot(home: string): Promise<Booted> {
  const configPath = join(home, 'cordis.yml')
  // The profile root: only the webserver row the web-app bundle would supply.
  await writeFile(configPath, [
    '- id: webserver',
    "  name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    '    host: 127.0.0.1',
    '    port: 0',
    '',
  ].join('\n'))
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(home).href + '/'
  ctx.provide('dshHomePath', (...segments: string[]) => join(home, ...segments))
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href, patches: profilePatches() } })
  await ctx.loader.await()
  const auth = await waitFor(() => ctx.get('teamAuth')) as TeamAuth
  const workspaces = await waitFor(() => ctx.get('teamWorkspaces')) as TeamWorkspaces
  const board = await waitFor(() => ctx.get('teamBoard')) as TeamBoard
  await waitFor(() => ctx.get('teamAccess'))
  const port = await waitFor(() => ctx.get('webServer')?.port || undefined)
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled).map(entry => entry.id)).toEqual([])
  return { ctx, auth, workspaces, board, baseUrl: `http://127.0.0.1:${port}` }
}

let home: string | undefined
let running: Context | undefined

afterEach(async () => {
  await running?.fiber.dispose()
  running = undefined
  if (home !== undefined) await rm(home, { recursive: true, force: true })
  home = undefined
})

describe('team plane (ws-a) real Loader composition', () => {
  it('boots base + ws-a over sqlite, serves auth, and persists a workspace and issue across restart', { timeout: 60_000 }, async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-team-compose-'))
    let booted = await boot(home)
    running = booted.ctx

    // Single-user bootstrap over HTTP (loopback) yields an HTTP-only session cookie.
    const bootstrap = await fetch(`${booted.baseUrl}/api/team/auth/local-owner`, { method: 'POST' })
    expect(bootstrap.status).toBe(200)
    const cookie = bootstrap.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(/^dsh_team_session=dshs_[^;]+; Path=\/api\/team; HttpOnly; SameSite=Lax/)
    const me = await fetch(`${booted.baseUrl}/api/team/auth/me`, { headers: { cookie: cookie.split(';')[0]! } })
    const meBody = await me.json() as { principal: { kind: string; userId: string } }
    expect(meBody.principal.kind).toBe('user')
    const unauthenticated = await fetch(`${booted.baseUrl}/api/team/auth/me`)
    expect(unauthenticated.status).toBe(401)
    expect(await unauthenticated.json()).toEqual({ error: { code: 'unauthenticated', message: 'sign in required' } })

    // A PAT minted over HTTP drives the services as that user.
    const patResponse = await fetch(`${booted.baseUrl}/api/team/auth/tokens`, {
      method: 'POST', headers: { cookie: cookie.split(';')[0]!, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'ci' }),
    })
    expect(patResponse.status).toBe(201)
    const { token } = await patResponse.json() as { token: string }
    const principal = await booted.auth.authenticate({ authorization: `Bearer ${token}` })
    expect(principal).toEqual({ kind: 'user', userId: meBody.principal.userId })

    const ws = await booted.workspaces.create(principal!, { slug: 'acme', name: 'Acme', issuePrefix: 'ACME' })
    const issue = await booted.board.createIssue(principal!, ws.id, { title: 'Persist me', status: 'todo', priority: 'high' })
    await booted.board.addComment(principal!, issue.id, { body: 'first comment' })
    expect(issue.number).toBe(1)

    // The team domains live in the sqlite database the ws-a layer configured.
    expect(existsSync(join(home, 'team', 'team.db'))).toBe(true)

    await booted.ctx.fiber.dispose()
    running = undefined
    booted = await boot(home)
    running = booted.ctx

    expect(booted.workspaces.getBySlug('acme')?.id).toBe(ws.id)
    expect(booted.workspaces.roleOf(ws.id, meBody.principal.userId as never)).toBe('owner')
    expect(booted.board.getIssueByKey(ws.id, 'ACME-1')).toMatchObject({ id: issue.id, title: 'Persist me', status: 'todo', priority: 'high' })
    expect(booted.board.listComments(issue.id).map(comment => comment.body)).toEqual(['first comment'])
    expect(await booted.auth.authenticate({ authorization: `Bearer ${token}` })).toEqual(principal)
    const next = await booted.board.createIssue(principal!, ws.id, { title: 'Second' })
    expect(next.number).toBe(2)
  })
})
