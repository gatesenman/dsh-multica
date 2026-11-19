/**
 * REAL composition: Loader + storage-json + storage-domain + WebServer +
 * team-vcs + all three provider plugins over fake board/workspace services.
 * The Git host is a local fake HTTP server; nothing leaves the machine.
 */
import { createHmac } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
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
import * as TeamVcs from '@deepseek-ai/dsh-team-vcs'
import * as Gitea from '@deepseek-ai/dsh-team-vcs-gitea'
import * as GitLab from '@deepseek-ai/dsh-team-vcs-gitlab'
import { afterEach, describe, expect, it } from 'vitest'
import { ADMIN, Fakes, WS, issue, user } from '../../team-vcs/tests/harness.ts'
import { fixture } from '../../team-vcs/tests/provider-fixtures.ts'
import * as GitHub from '../src/index.ts'

let root: string | undefined
let context: Context | undefined
let host: Server | undefined
afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (host !== undefined) await new Promise(resolve => host!.close(resolve))
  host = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Fake GitHub REST host: /user and the PR + CI endpoints of acme/widgets#42. */
async function fakeGitHub(): Promise<string> {
  host = createServer((req, res) => {
    const routes: Record<string, unknown> = {
      '/user': { login: 'octo-dev' },
      '/repos/acme/widgets/pulls/42': { number: 42, html_url: 'https://github.com/acme/widgets/pull/42', state: 'open', mergeable_state: 'clean', head: { sha: 'abc' } },
      '/repos/acme/widgets/commits/abc/check-runs': { check_runs: [{ status: 'completed', conclusion: 'success' }] },
      '/repos/acme/widgets/commits/abc/status': { state: 'pending', statuses: [] },
    }
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const ok = req.headers.authorization === 'Bearer ghp_loader' && path in routes
    res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(ok ? routes[path] : { message: 'Not Found' }))
  })
  await new Promise<void>(resolve => host!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${String((host.address() as AddressInfo).port)}`
}

async function bootLoader(dir: string, fakes: Fakes) {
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
    '- id: team-vcs',
    "  name: '@deepseek-ai/dsh-team-vcs'",
    '- id: team-vcs-github',
    "  name: '@deepseek-ai/dsh-team-vcs-github'",
    '- id: team-vcs-gitlab',
    "  name: '@deepseek-ai/dsh-team-vcs-gitlab'",
    '- id: team-vcs-gitea',
    "  name: '@deepseek-ai/dsh-team-vcs-gitea'",
    '',
  ].join('\n'))
  const ctx = new Context()
  const modules = new Map<string, unknown>([
    ['fixture-team-services', { name: 'fixture-team-services', apply: (c: Context) => { fakes.install(c, { webServer: false }) } }],
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJson],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain],
    ['@deepseek-ai/dsh-host-webserver', WebServer],
    ['@deepseek-ai/dsh-team-vcs', TeamVcs],
    ['@deepseek-ai/dsh-team-vcs-github', GitHub],
    ['@deepseek-ai/dsh-team-vcs-gitlab', GitLab],
    ['@deepseek-ai/dsh-team-vcs-gitea', Gitea],
  ])
  ctx.baseUrl = pathToFileURL(dir).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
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
  return ctx
}

function post(url: string, body: Uint8Array, headers: Record<string, string>) {
  return fetch(url, { method: 'POST', headers, body: new Uint8Array(body) as Uint8Array<ArrayBuffer> })
}

describe('team-vcs + providers real Loader composition', () => {
  it('connects, verifies signed webhooks, links, moves merged issues, unmounts providers, persists', { timeout: 60_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-team-vcs-loader-'))
    const apiBase = await fakeGitHub()
    const fakes = new Fakes()
    for (const n of [7, 8, 9]) fakes.issues.set(`issue-${String(n)}` as never, issue(n))
    const ctx = await bootLoader(root, fakes)
    context = ctx
    const vcs = ctx.teamVcs as unknown as TeamVcs.TeamVcsServiceImpl
    expect(vcs.providerKinds()).toEqual(['forgejo', 'gitea', 'github', 'gitlab'])

    const { connection, webhookUrl, webhookSecret } = await vcs.connect(user(ADMIN), WS, { provider: 'github', baseUrl: apiBase, token: 'ghp_loader' })
    await expect(vcs.connect(user(ADMIN), WS, { provider: 'github', baseUrl: apiBase, token: 'wrong' })).rejects.toMatchObject({ code: 'invalid' })
    expect(webhookUrl).toBe(`http://127.0.0.1:${String(ctx.webServer.port)}/api/team/hooks/vcs/${connection.id}`)

    const sign = (name: string) => {
      const { body, headers } = fixture(join(import.meta.dirname, 'fixtures'), name)
      return { body, headers: { ...headers, 'x-hub-signature-256': `sha256=${createHmac('sha256', webhookSecret).update(body).digest('hex')}` } }
    }
    const opened = sign('pull_request.opened')
    const forged = await post(webhookUrl, opened.body, { ...opened.headers, 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` })
    expect(forged.status).toBe(401)
    const accepted = await post(webhookUrl, opened.body, opened.headers)
    expect(accepted.status).toBe(200)
    const { pullRequestId } = await accepted.json() as { pullRequestId: string }
    await vcs.whenIdle()
    // Branch/title DSH-7 and closing keyword DSH-8 link; the bare mention DSH-9 does not.
    expect(vcs.getPullRequest(pullRequestId as never)).toMatchObject({ linkedIssueIds: ['issue-7', 'issue-8'], ci: 'success', mergeable: 'clean' })

    const merged = sign('pull_request.closed-merged')
    expect((await post(webhookUrl, merged.body, merged.headers)).status).toBe(200)
    expect(fakes.updates.map(u => [u.issueId, u.patch.status])).toEqual([['issue-7', 'done'], ['issue-8', 'done']])

    // HMR-style disposal of one provider plugin removes its registration.
    const entry = [...ctx.loader.entries()].find(e => e.options.id === 'team-vcs-github')!
    await entry.update({ disabled: true })
    expect(vcs.providerKinds()).toEqual(['forgejo', 'gitea', 'gitlab'])
    expect((await post(webhookUrl, opened.body, opened.headers)).status).toBe(503)
    await entry.update({ disabled: null })
    await ctx.loader.await()
    expect(vcs.providerKinds()).toContain('github')
    // Disposing the service removes the route.
    const service = [...ctx.loader.entries()].find(e => e.options.id === 'team-vcs')!
    await service.update({ disabled: true })
    expect((await post(webhookUrl, opened.body, opened.headers)).status).not.toBe(200)
    await service.update({ disabled: null })
    await ctx.loader.await()

    await ctx.fiber.dispose()
    context = undefined
    const restarted = await bootLoader(root, fakes)
    context = restarted
    const again = restarted.teamVcs as unknown as TeamVcs.TeamVcsServiceImpl
    expect(again.connections(WS).map(c => c.id)).toEqual([connection.id])
    expect(again.pullRequestsForIssue('issue-7' as never)).toMatchObject([{ state: 'merged', number: 42 }])
  })
})
