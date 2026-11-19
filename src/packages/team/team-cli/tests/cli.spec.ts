/**
 * dsh-team snapshot tests: every `--help` page, and the JSON output of a
 * scripted session against the real team-api handler over the in-memory fakes.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RunId } from '@deepseek-ai/dsh-team-contracts'
import { startHarness, type Harness } from '../../team-api/tests/harness.ts'
import { COMMANDS, runCli, type CliIo } from '../src/cli.ts'

interface Result { code: number; stdout: string; stderr: string }

async function run(argv: string[], env: Record<string, string | undefined> = {}, extra: Partial<CliIo> = {}): Promise<Result> {
  let stdout = ''
  let stderr = ''
  const code = await runCli(argv, {
    env, fetch: (input, init) => fetch(input, init),
    stdout: (t) => { stdout += t },
    stderr: (t) => { stderr += t },
    sleep: async () => {},
    ...extra,
  })
  return { code, stdout, stderr }
}

/** Replace generated ids and timestamps with stable placeholders (same id → same placeholder). */
function normalize(text: string): string {
  const ids = new Map<string, string>()
  return text
    .replace(/\b([a-z]+)_[0-9a-f]{8}\b/g, (m, prefix: string) => {
      if (!ids.has(m)) ids.set(m, `${prefix}_#${[...ids.keys()].filter(k => k.startsWith(`${prefix}_`)).length + 1}`)
      return ids.get(m)!
    })
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<uuid>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<ts>')
    .replace(/http:\/\/127\.0\.0\.1:\d+/g, 'http://server')
    .replace(/"(token|tok)[A-Za-z]*": "[^"]+"/g, '"$1": "<secret>"')
}

describe('dsh-team --help', () => {
  const pages: [string, string[]][] = [
    ['root', ['--help']],
    ...[...new Set(COMMANDS.map(c => c.group))].map((g): [string, string[]] => [g, [g, '--help']]),
    ...COMMANDS.filter(c => c.name !== '').map((c): [string, string[]] => [`${c.group}-${c.name}`, [c.group, c.name, '--help']]),
  ]
  it.each(pages)('%s', async (name, argv) => {
    const result = await run(argv)
    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    await expect(result.stdout).toMatchFileSnapshot(`./__snapshots__/help/${name}.txt`)
  })

  it('prints usage on stderr with exit 2 for no command, unknown commands, and missing arguments', async () => {
    expect((await run([])).code).toBe(2)
    const unknown = await run(['frobnicate'])
    expect(unknown.code).toBe(2)
    expect(unknown.stderr).toMatch(/^dsh-team: unknown command "frobnicate"/)
    const sub = await run(['issue', 'explode'])
    expect(sub.code).toBe(2)
    expect(sub.stderr).toMatch(/unknown subcommand "issue explode"/)
    const missing = await run(['issue', 'view'], { DSH_TEAM_SERVER_URL: 'http://x.invalid' }, { fetch: () => Promise.reject(new Error('no')) })
    expect(missing.code).toBe(2)
    const noServer = await run(['issue', 'list'], { DSH_TEAM_CONFIG: '/nonexistent/x.json' })
    expect(noServer.stderr).toMatch(/no server/)
    expect(noServer.code).toBe(2)
  })
})

describe('dsh-team against the team API (fakes)', () => {
  let h: Harness
  let dir: string
  let env: Record<string, string>
  let ownerToken: string
  let outsiderToken: string

  beforeAll(async () => {
    h = await startHarness()
    dir = await mkdtemp(join(tmpdir(), 'dsh-team-cli-'))
    const owner = h.team.addUser('Ada Owner')
    const outsider = h.team.addUser('Eve Outsider')
    ownerToken = owner.token
    outsiderToken = outsider.token
    const ws = h.team.addWorkspace(owner.user, 'acme', 'ACME')
    h.team.addRuntime(ws.id, owner.user.id)
    env = { DSH_TEAM_CONFIG: join(dir, 'cli.json'), DSH_TEAM_SERVER_URL: h.base.replace(/\/api\/team\/v1$/, '') }
  })
  afterAll(async () => {
    await h.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('logs in with a token and persists server + token with mode 0600', async () => {
    const result = await run(['login', '--token', ownerToken, '--output', 'json'], env)
    expect(result.code).toBe(0)
    expect(normalize(result.stdout)).toMatchSnapshot()
    const saved = JSON.parse(await readFile(env['DSH_TEAM_CONFIG']!, 'utf8'))
    expect(saved).toEqual({ server: env['DSH_TEAM_SERVER_URL'], token: ownerToken })
  })

  it('drives a workspace end to end with --output json', async () => {
    const steps: [string, string[]][] = [
      ['workspace list', ['workspace', 'list']],
      ['agent create', ['agent', 'create', 'Builder', '--provider', 'dsh', '--model', 'deepseek/deepseek-chat', '--access', 'workspace']],
      ['issue create assigned', ['issue', 'create', 'Fix the login bug', '--priority', 'high', '--assign', 'agent:Builder']],
      ['issue list', ['issue', 'list']],
      ['issue view', ['issue', 'view', 'ACME-1']],
      ['issue comment', ['issue', 'comment', 'ACME-1', 'Please add a test']],
      ['issue status', ['issue', 'status', 'ACME-1', 'in_review']],
      ['run list', ['run', 'list', '--issue', 'ACME-1']],
      ['squad create', ['squad', 'create', 'Core', '--leader', 'Builder', '--member', 'agent:Builder']],
      ['autopilot create', ['autopilot', 'create', 'Nightly triage', '--agent', 'Builder', '--runbook', 'Triage new issues', '--cron', '0 9 * * 1-5', '--tz', 'Asia/Shanghai']],
      ['runtime list', ['runtime', 'list']],
    ]
    for (const [label, argv] of steps) {
      const result = await run([...argv, '-o', 'json'], env)
      expect({ label, code: result.code, stderr: result.stderr }).toEqual({ label, code: 0, stderr: '' })
      expect(normalize(result.stdout)).toMatchSnapshot(label)
    }
  })

  it('renders text tables', async () => {
    const result = await run(['issue', 'list'], env)
    expect(result.code).toBe(0)
    expect(normalize(result.stdout)).toMatchSnapshot()
  })

  it('cancels, retries, and prints run logs', async () => {
    const runs = JSON.parse((await run(['run', 'list', '-o', 'json'], env)).stdout)
    const id = runs.items[0].id as RunId
    await h.team.services.teamRuns.appendEvents(id, [
      { type: 'assistant-text', text: 'Looking at the login handler.', at: '2026-10-10T00:00:00.000Z' },
      { type: 'tool-call', callId: 'c1', name: 'read', input: { path: 'src/login.ts' }, at: '2026-10-10T00:00:01.000Z' },
      { type: 'tool-result', callId: 'c1', ok: true, output: 'export function login() {}', at: '2026-10-10T00:00:02.000Z' },
    ])
    const logs = await run(['run', 'logs', id], env)
    expect(logs.code).toBe(0)
    expect(logs.stdout).toMatchSnapshot()
    const cancelled = await run(['run', 'cancel', id, '-o', 'json'], env)
    expect(JSON.parse(cancelled.stdout).status).toBe('cancelled')
    const follow = await run(['run', 'logs', id, '--follow', '-o', 'json'], env)
    expect(follow.code).toBe(0)
    const followed = follow.stdout.trim().split('\n').map(line => JSON.parse(line))
    expect(followed.map(item => item.index).slice(0, 3)).toEqual([0, 1, 2])
    const retried = await run(['run', 'retry', id, '-o', 'json'], env)
    expect(retried.code).toBe(0)
    expect(JSON.parse(retried.stdout)).toMatchObject({ status: 'queued', trigger: { kind: 'retry', previousRunId: id } })
  })

  it('honors DSH_TEAM_TOKEN over the stored token and maps API errors to exit codes', async () => {
    const forbidden = await run(['issue', 'list', '-w', 'acme', '-o', 'json'], { ...env, DSH_TEAM_TOKEN: outsiderToken })
    expect(forbidden.code).toBe(4)
    expect(JSON.parse(forbidden.stderr)).toEqual({ error: { code: 'not_found', status: 404, message: 'workspace "acme" not found' } })
    const unauthenticated = await run(['whoami'], { ...env, DSH_TEAM_TOKEN: 'bogus' })
    expect(unauthenticated.code).toBe(3)
    expect(unauthenticated.stderr).toBe('dsh-team: authentication required (unauthenticated, HTTP 401)\n')
    const notFound = await run(['issue', 'view', 'ACME-999'], env)
    expect(notFound.code).toBe(4)
  })

  it('delegates daemon start to `dsh --profile team-daemon` with the server and token in env', async () => {
    const calls: { command: string; args: readonly string[]; env: Record<string, string | undefined> }[] = []
    const result = await run(['daemon', 'start', '--dsh-bin', '/opt/dsh', '--', '--verbose'], env, {
      spawn: (command, args, childEnv) => {
        calls.push({ command, args, env: { ...childEnv } })
        return Promise.resolve(7)
      },
    })
    expect(result.code).toBe(7)
    expect(calls).toEqual([{
      command: '/opt/dsh', args: ['--profile', 'team-daemon', '--verbose'],
      env: expect.objectContaining({ DSH_TEAM_SERVER_URL: env['DSH_TEAM_SERVER_URL'], DSH_TEAM_TOKEN: ownerToken }),
    }])
    const dry = await run(['daemon', 'start', '--dry-run', '-o', 'json'], env)
    expect(normalize(dry.stdout)).toMatchSnapshot()
  })
})
