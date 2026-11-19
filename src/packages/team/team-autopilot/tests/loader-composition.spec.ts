/** REAL composition: Loader + storage-json + storage-domain + WebServer + team-autopilot over fake team services. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { afterEach, describe, expect, it } from 'vitest'
import * as Autopilot from '../src/index.ts'
import { Fakes, OWNER, WS, autopilotInput, user, webhookTrigger } from './harness.ts'

let root: string | undefined
let context: Context | undefined
afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function bootLoader(dir: string) {
  const configPath = join(dir, 'cordis.yml')
  await writeFile(configPath, [
    '- name: fixture-team-services',
    "- name: '@deepseek-ai/dsh-storage'",
    "- name: '@deepseek-ai/dsh-storage-json'",
    '  config:',
    `    root: '${join(dir, 'storages')}'`,
    "- name: '@deepseek-ai/dsh-storage-domain'",
    '  config:',
    '    backend: json',
    "- name: '@deepseek-ai/dsh-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    '- id: team-autopilot',
    "  name: '@deepseek-ai/dsh-team-autopilot'",
    '  config:',
    '    scheduler: false',
    '',
  ].join('\n'))
  const ctx = new Context()
  let fakes: Fakes | undefined
  const fixture = {
    name: 'fixture-team-services',
    apply(c: Context) {
      fakes = new Fakes(c)
      fakes.install({ webServer: false })
    },
  }
  ctx.baseUrl = pathToFileURL(dir).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['fixture-team-services', fixture],
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJson],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain],
    ['@deepseek-ai/dsh-host-webserver', WebServer],
    ['@deepseek-ai/dsh-team-autopilot', Autopilot],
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
  return { ctx, fakes: fakes! }
}

function post(ctx: Context, token: string, body: string, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${String(ctx.webServer.port)}/api/team/hooks/autopilot/${token}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
  })
}

describe('team-autopilot real Loader composition', () => {
  it('serves the webhook route, dedups, unmounts cleanly, and persists across restart', { timeout: 60_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-team-autopilot-loader-'))
    const first = await bootLoader(root)
    context = first.ctx
    const service = first.ctx.teamAutopilots as unknown as Autopilot.TeamAutopilotServiceImpl
    const { autopilot, webhookTokens } = await service.create(user(OWNER), WS, autopilotInput({ triggers: [webhookTrigger('hook')] }))
    const token = webhookTokens['hook']!

    const accepted = await post(first.ctx, token, '{"action":"opened"}', { 'idempotency-key': 'once' })
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toMatchObject({ status: 'accepted', action: 'opened' })
    const duplicate = await post(first.ctx, token, '{"action":"opened"}', { 'idempotency-key': 'once' })
    expect(await duplicate.json()).toMatchObject({ status: 'duplicate' })
    expect(first.fakes.createIssueCalls).toHaveLength(1)
    expect((await post(first.ctx, 'wrong-token', '{}')).status).toBe(404)
    expect((await post(first.ctx, token, `"${'x'.repeat(256 * 1024)}"`)).status).toBe(413)
    const get = await fetch(`http://127.0.0.1:${String(first.ctx.webServer.port)}/api/team/hooks/autopilot/${token}`)
    expect(get.status).toBe(405)

    // HMR-style disposal: disabling the entry removes the service and its route.
    const entry = [...first.ctx.loader.entries()].find(e => e.options.id === 'team-autopilot')!
    await entry.update({ disabled: true })
    expect(first.ctx.get('teamAutopilots')).toBeUndefined()
    expect((await post(first.ctx, token, '{}')).status).not.toBe(200)
    await entry.update({ disabled: null })
    await first.ctx.loader.await()
    expect((await post(first.ctx, token, '{}')).status).toBe(200)

    await first.ctx.fiber.dispose()
    context = undefined

    // Restart over the same storage root: autopilot, hashed token, and deliveries persist.
    const second = await bootLoader(root)
    context = second.ctx
    const restarted = second.ctx.teamAutopilots as unknown as Autopilot.TeamAutopilotServiceImpl
    expect(restarted.get(autopilot.id)?.name).toBe('Nightly triage')
    expect(restarted.deliveries(autopilot.id).map(d => d.response)).toEqual(['accepted', 'duplicate', 'accepted'])
    expect(await (await post(second.ctx, token, '{}', { 'idempotency-key': 'once' })).json()).toMatchObject({ status: 'duplicate' })
  })
})
