import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { RunAssignment, RunEvent, RunReporter } from '@deepseek-ai/dsh-team-contracts'
import { agent } from '../../team-runtime/tests/fakes.ts'
import { CLI_PROVIDERS, CliRunBackend, type CliProviderConfig } from '../src/index.ts'
import { installFakeClis } from './fake-clis.ts'

const originalPath = process.env['PATH']
let binDir = ''
const contexts: Context[] = []

beforeAll(() => {
  binDir = installFakeClis()
  process.env['PATH'] = `${binDir}${delimiter}${originalPath ?? ''}`
})
afterAll(() => {
  process.env['PATH'] = originalPath
})
afterEach(async () => {
  delete process.env['FAKE_MODE']
  delete process.env['FAKE_PID_FILE']
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function backendFor(provider: string, config: CliProviderConfig = {}): Promise<CliRunBackend> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LocalSubprocessRuntime)
  const definition = CLI_PROVIDERS.find(d => d.provider === provider)
  if (definition === undefined) throw new Error(provider)
  return new CliRunBackend(ctx, definition, config, {
    claudePermissionMode: 'bypassPermissions', codexPermissionMode: 'approve-for-me', acpPermission: 'allow', disposeGraceMs: 500, flushIntervalMs: 20,
  })
}

function assignment(provider: string): RunAssignment {
  return {
    run: { id: 'run_cli_1', workspaceId: 'ws_1', agentId: 'a1' },
    agent: agent('a1', provider as never, { instructions: 'Be brief.' }),
    skills: [],
    prompt: { system: 'Team context.', user: 'TASK: say done' },
    runToken: 'run-token-0123456789',
    serverUrl: 'http://127.0.0.1:9',
    workdir: { kind: 'fresh' },
  } as unknown as RunAssignment
}

function recorder(): RunReporter & { log: RunEvent[]; starts: unknown[] } {
  const log: RunEvent[] = []
  const starts: unknown[] = []
  return {
    log,
    starts,
    async waitingDirectory() {},
    async events(batch: readonly RunEvent[]) { log.push(...batch) },
    async started(info: { workdir: string; backendSessionRef: string | null }) { starts.push(info) },
  }
}

function environment(): { workdir: string; env: Record<string, string> } {
  return { workdir: mkdtempSync(join(tmpdir(), 'wsc-cli-run-')), env: { DSH_TEAM_RUN_ID: 'run_cli_1', DSH_TEAM_TOKEN: 'run-token-0123456789' } }
}

describe.each([
  ['claude-code', 'FAKE_CLAUDE_DONE', ['tool-call', 'tool-result', 'assistant-text']],
  ['codex', 'FAKE_CODEX_DONE', ['tool-call', 'tool-result', 'assistant-text']],
  ['gemini', 'FAKE_ACP_DONE', ['tool-call', 'tool-result', 'assistant-text']],
  ['opencode', 'FAKE_ACP_DONE', ['tool-call', 'tool-result', 'assistant-text']],
  ['cursor-agent', 'FAKE_CURSOR_AGENT_DONE saw-task', ['tool-call', 'tool-result', 'assistant-text']],
  ['copilot', 'FAKE_COPILOT_DONE saw-task', ['tool-call', 'tool-result', 'assistant-text']],
] as const)('%s backend with a fake executable on PATH', { timeout: 60_000 }, (provider, summary, eventTypes) => {
  it('detects the CLI and runs to completion with streamed events', async () => {
    const backend = await backendFor(provider)
    const detected = await backend.detect(new AbortController().signal)
    expect(detected?.cliVersion).toMatch(/\d+\.\d+/)
    const reporter = recorder()
    const outcome = await backend.execute(assignment(provider), reporter, new AbortController().signal, environment())
    expect(outcome).toMatchObject({ ok: true, resultSummary: summary })
    const types = reporter.log.map(event => event.type)
    for (const type of eventTypes) expect(types).toContain(type)
    expect(reporter.starts).toHaveLength(1)
  })

  it('cancel kills the CLI process', async () => {
    const backend = await backendFor(provider)
    const pidFile = join(mkdtempSync(join(tmpdir(), 'wsc-pid-')), 'pid')
    process.env['FAKE_MODE'] = 'hang'
    process.env['FAKE_PID_FILE'] = pidFile
    const controller = new AbortController()
    const running = backend.execute(assignment(provider), recorder(), controller.signal, environment())
    const deadline = Date.now() + 30_000
    while (!existsSync(pidFile) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(isAlive(pid)).toBe(true)
    controller.abort()
    const outcome = await running
    expect(outcome).toMatchObject({ ok: false, reason: 'cancelled' })
    const exitDeadline = Date.now() + 10_000
    while (isAlive(pid) && Date.now() < exitDeadline) await new Promise(resolve => setTimeout(resolve, 20))
    expect(isAlive(pid)).toBe(false)
  })

  it('classifies a logged-out CLI as provider_auth_or_access', async () => {
    const backend = await backendFor(provider)
    process.env['FAKE_MODE'] = 'auth'
    const outcome = await backend.execute(assignment(provider), recorder(), new AbortController().signal, environment())
    expect(outcome).toMatchObject({ ok: false, reason: 'agent_error.provider_auth_or_access' })
  })
})

describe('missing executables', () => {
  it('reports runtime_missing_executable and detects nothing', async () => {
    const backend = await backendFor('kimi', { command: 'definitely-not-installed-cli' })
    expect(await backend.detect(new AbortController().signal)).toBeNull()
    const outcome = await backend.execute(assignment('kimi'), recorder(), new AbortController().signal, environment())
    expect(outcome).toMatchObject({ ok: false, reason: 'agent_error.runtime_missing_executable' })
  })
})

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
