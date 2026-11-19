import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { agent, mountHost, waitFor, WORKSPACE, type Host } from '../../team-runtime/tests/fakes.ts'
import TeamDaemonService from '../src/index.ts'
import { ScriptedBackend } from './helpers.ts'

const hosts: Host[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose()))
})

describe('TeamDaemonService (ctx.teamBackends)', () => {
  it('embedded mode closes the loop in one process and deregisters on disposal', async () => {
    const host = await mountHost()
    hosts.push(host)
    host.agents.agents.set('a1', agent('a1'))
    const root = mkdtempSync(join(tmpdir(), 'wsc-embedded-'))
    const fiber = await host.ctx.plugin(TeamDaemonService, {
      mode: 'embedded', stateDir: join(root, 'state'), workspacesRoot: join(root, 'work'), workspaceIds: [WORKSPACE], heartbeatIntervalMs: 50,
    })
    const registry = await waitFor(() => host.ctx.get('teamBackends') as TeamDaemonService | undefined)
    const backend = new ScriptedBackend('dsh', 'embedded')
    let backendFiber: { dispose(): Promise<unknown> } | undefined
    backendFiber = await host.ctx.plugin({
      name: 'scripted-backend',
      inject: ['teamBackends'],
      apply(ctx: Context) { ctx.teamBackends.register(backend) },
    })
    expect(registry.get('dsh')).toBe(backend)
    expect(() => registry.register(new ScriptedBackend('dsh'))).toThrow(/already registered/)
    await waitFor(() => host.registry.list(WORKSPACE).some(runtime => runtime.availability === 'online'))
    const run = await host.runs.enqueue({ agentId: 'a1' as never })
    await waitFor(() => host.runs.get(run.id)?.status === 'completed')
    expect(backend.executed[0]?.environment?.workdir).toBe(join(root, 'work', WORKSPACE, run.id))

    // Unloading the backend withdraws its runtime (HMR-safe registration).
    await backendFiber.dispose()
    backendFiber = undefined
    expect(registry.list()).toEqual([])
    await waitFor(() => host.registry.list(WORKSPACE).every(runtime => runtime.availability === 'offline'))

    // Unloading the daemon stops its loop.
    await fiber.dispose()
    expect(host.ctx.get('teamBackends')).toBeUndefined()
  })
})
