/**
 * REAL Loader composition: boots storage + storage-sqlite + storage-domain,
 * a fixture row providing fake WS-A/WS-C services, and the rows of
 * `team-app/patches/ws-b.patch.yml`, then drives assign → run → write-back,
 * restarts on the same sqlite file, and checks the durable state.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include, { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as yaml from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import * as StorageModule from '@deepseek-ai/dsh-storage'
import * as StorageDomainModule from '@deepseek-ai/dsh-storage-domain'
import * as StorageSqliteModule from '@deepseek-ai/dsh-storage-sqlite'
import type { RuntimeId } from '@deepseek-ai/dsh-team-contracts'
import * as TeamAgentsModule from '@deepseek-ai/dsh-team-agents'
import * as TeamRunsModule from '@deepseek-ai/dsh-team-runs'
import * as TeamDispatchModule from '../src/index.ts'
import { agentInput, asUser, OWNER, provideFakes, waitFor, WS } from './fakes.ts'
import type { Fakes } from './fakes.ts'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

const patchPath = fileURLToPath(new URL('../../../bundle/team-app/patches/ws-b.patch.yml', import.meta.url))

async function wsbRows(): Promise<Record<string, unknown>[]> {
  const parsed = yaml.load(await readFile(patchPath, 'utf8'), { schema: entryListSchema }) as { insert?: Record<string, unknown>[] }[]
  return parsed.flatMap(patch => patch.insert ?? [])
}

async function boot(dir: string): Promise<{ ctx: Context; fakes: Fakes }> {
  const configPath = join(dir, 'cordis.yml')
  const rows = [
    { id: 'storage', name: '@deepseek-ai/dsh-storage' },
    { id: 'storage-sqlite', name: '@deepseek-ai/dsh-storage-sqlite', config: { path: join(dir, 'team.sqlite') } },
    { id: 'storage-domain', name: '@deepseek-ai/dsh-storage-domain', config: { backend: 'sqlite' } },
    { id: 'fixture-team-fakes', name: 'fixture-team-fakes' },
    ...(await wsbRows()),
  ]
  await writeFile(configPath, yaml.dump(rows))
  let fakes: Fakes | undefined
  const fixture = {
    name: 'fixture-team-fakes',
    apply(ctx: Context) {
      fakes = provideFakes(ctx)
      fakes.runtimes.add('rt-1')
    },
  }
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(dir).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-storage', StorageModule],
    ['@deepseek-ai/dsh-storage-sqlite', StorageSqliteModule],
    ['@deepseek-ai/dsh-storage-domain', StorageDomainModule],
    ['fixture-team-fakes', fixture],
    ['@deepseek-ai/dsh-team-agents', TeamAgentsModule],
    ['@deepseek-ai/dsh-team-runs', TeamRunsModule],
    ['@deepseek-ai/dsh-team-dispatch', TeamDispatchModule],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  for (const key of ['teamAgents', 'teamRuns', 'teamDispatch', 'teamChat'] as const) await waitFor(() => ctx.get(key))
  return { ctx, fakes: fakes! }
}

describe('real Loader composition (ws-b rows over sqlite, fake board/auth)', () => {
  it('mounts the ws-b rows, runs assign → claim → write-back, and persists across restart', { timeout: 60_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-team-wsb-'))
    expect((await wsbRows()).map(row => row['id'])).toEqual(['team-agents', 'team-runs', 'team-dispatch'])

    let { ctx, fakes } = await boot(root)
    context = ctx
    const agent = await ctx.teamAgents.createAgent(asUser(OWNER), WS, agentInput('Builder'))
    const issue = await fakes.board.createIssue(asUser(OWNER), WS, { title: 'Ship it', status: 'todo', assignee: { kind: 'agent', agentId: agent.id } })
    const queued = await waitFor(() => ctx.teamRuns.list({ workspaceId: WS, active: true }).items[0])
    expect(queued).toMatchObject({ agentId: agent.id, trigger: { kind: 'assignment', issueId: issue.id }, status: 'queued' })
    expect(fakes.runtimes.notifications.map(n => n.notification.method)).toContain('runs.available')

    const [claimed] = await ctx.teamRuns.claim(['rt-1' as RuntimeId], 1)
    const assignment = await ctx.teamDispatch.buildAssignment(claimed!, fakes.runtimes.get('rt-1' as RuntimeId)!)
    expect(assignment.prompt.user).toContain('## Issue DSH-1: Ship it')
    await ctx.teamRuns.markRunning(claimed!.id, { workdir: '/w', backendSessionRef: 'sess-1' })
    await ctx.teamRuns.complete(claimed!.id, { resultSummary: 'Shipped.', usage: null, backendSessionRef: null })
    await waitFor(() => fakes.board.comments.find(c => c.body === 'Shipped.'))
    await waitFor(() => (fakes.board.getIssue(issue.id)!.status === 'in_review' ? true : undefined))

    const chat = await ctx.teamChat.create(asUser(OWNER), WS, agent.id)
    await ctx.teamChat.send(asUser(OWNER), chat.id, 'hello there')

    await ctx.fiber.dispose()
    context = undefined
    ;({ ctx, fakes } = await boot(root))
    context = ctx
    expect(ctx.teamAgents.getAgent(agent.id)?.name).toBe('Builder')
    expect(ctx.teamRuns.get(claimed!.id)).toMatchObject({ status: 'completed', resultSummary: 'Shipped.', backendSessionRef: 'sess-1' })
    expect(ctx.teamChat.messages(chat.id).map(m => m.text)).toEqual(['hello there'])
    expect(ctx.teamRuns.list({ workspaceId: WS, chatSessionId: chat.id }).items).toHaveLength(1)
    // The write-back ledger survived: re-delivering the finished run does not comment twice.
    await ctx.teamDispatch.writeBack(ctx.teamRuns.get(claimed!.id)!)
    expect(fakes.board.comments).toEqual([])
  })

  it('removes ctx.teamDispatch / ctx.teamChat and their listeners when the dispatch row is disposed (HMR safety)', { timeout: 60_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-team-wsb-'))
    const { ctx, fakes } = await boot(root)
    context = ctx
    const entry = [...ctx.loader.entries()].find(e => e.options.id === 'team-dispatch')!
    await entry.fiber!.dispose()
    expect(ctx.get('teamDispatch')).toBeUndefined()
    expect(ctx.get('teamChat')).toBeUndefined()
    const agent = await ctx.teamAgents.createAgent(asUser(OWNER), WS, agentInput('Quiet'))
    await fakes.board.createIssue(asUser(OWNER), WS, { title: 'x', status: 'todo', assignee: { kind: 'agent', agentId: agent.id } })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(ctx.teamRuns.list({ workspaceId: WS }).items).toEqual([])
  })
})
