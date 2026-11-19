/**
 * REAL Loader composition: cordis.yml boots the real webserver, the fake team
 * services, and the team-api plugin; the REST and SSE routes answer over a
 * real socket, and disposing the team-api fiber removes the route (HMR safety).
 */
/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call,
   typescript/no-unsafe-return, typescript/no-unsafe-argument -- JSON response bodies are asserted structurally. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { afterEach, describe, expect, it } from 'vitest'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import * as TeamApi from '../src/index.ts'
import * as Fakes from './fakes/plugin.ts'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('team-api real Loader composition', () => {
  it('serves health, authenticated REST, and SSE through ctx.webServer; disposal removes the route', { timeout: 60_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-team-api-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      '- id: webserver',
      "  name: '@deepseek-ai/dsh-host-webserver'",
      '  config: { host: 127.0.0.1, port: 0 }',
      '- id: team-fakes',
      '  name: team-fakes',
      '  config: { seed: true }',
      '- id: team-api',
      "  name: '@deepseek-ai/dsh-team-api'",
      '  config: { localOwner: true }',
      '',
    ].join('\n'))
    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-host-webserver', WebServer],
      ['team-fakes', Fakes],
      ['@deepseek-ai/dsh-team-api', TeamApi],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()
    expect([...context.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])

    const base = `http://127.0.0.1:${context.webServer.port}/api/team/v1`
    const health = await (await fetch(`${base}/health`)).json()
    expect(health).toMatchObject({ ok: true, contractsVersion: TEAM_CONTRACTS_VERSION, services: { teamBoard: true, teamRuns: true } })

    const workspaces = await (await fetch(`${base}/workspaces`)).json()
    expect(workspaces.items.map((w: { slug: string }) => w.slug)).toEqual(['demo'])
    const ws = workspaces.items[0].id

    const events = await fetch(`${base}/events?workspaceId=${ws}`)
    expect(events.headers.get('content-type')).toMatch(/^text\/event-stream/)
    const reader = events.body!.getReader()
    const agents = await (await fetch(`${base}/workspaces/${ws}/agents`)).json()
    const created = await fetch(`${base}/workspaces/${ws}/issues`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Ship it', assignee: { kind: 'agent', agentId: agents.items[0].id } }),
    })
    expect(created.status).toBe(201)
    let text = ''
    while (!text.includes('event: team/run-changed')) text += new TextDecoder().decode((await reader.read()).value)
    expect(text).toContain('event: team/issue-created')
    await reader.cancel()

    const entry = [...context.loader.entries()].find(e => e.options.name === '@deepseek-ai/dsh-team-api')!
    await entry.fiber!.dispose()
    expect((await fetch(`${base}/health`)).status).toBe(404)
  })
})
