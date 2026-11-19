import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Principal, WorkspaceId } from '@deepseek-ai/dsh-team-contracts'
import { agent, mountHost, OWNER, waitFor, WORKSPACE, type Host } from '../../team-runtime/tests/fakes.ts'
import { DaemonClient, InProcessTransport, WorkdirManager } from '../src/index.ts'
import { quietLogger, ScriptedBackend } from './helpers.ts'

const hosts: Host[] = []
const clients: DaemonClient[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.stop()))
  await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose()))
})

async function host(): Promise<Host> {
  const mounted = await mountHost()
  hosts.push(mounted)
  mounted.agents.agents.set('a1', agent('a1'))
  return mounted
}

function client(
  host: Host, machineId: string, backend: ScriptedBackend, options: { stateFile?: string; slots?: number } = {},
): DaemonClient {
  const root = mkdtempSync(join(tmpdir(), `wsc-daemon-${machineId}-`))
  const principal = { kind: 'daemon', userId: OWNER, machineId } as Extract<Principal, { kind: 'daemon' }>
  const daemon = new DaemonClient({
    transport: new InProcessTransport(host.registry, principal),
    backends: () => [backend],
    workspaceIds: () => [WORKSPACE as WorkspaceId],
    machineId,
    machineLabel: machineId,
    daemonVersion: 'test',
    maxConcurrentRuns: options.slots ?? 3,
    heartbeatIntervalMs: 50,
    workdirs: new WorkdirManager({ root: join(root, 'work'), lockDir: join(root, 'locks') }),
    stateFile: options.stateFile ?? join(root, 'state.json'),
    logger: quietLogger,
  })
  clients.push(daemon)
  return daemon
}

describe('DaemonClient against the in-process registry', () => {
  it('registers, claims a pushed run, streams events, and completes it with RUN_ENV injected', async () => {
    const h = await host()
    const backend = new ScriptedBackend('dsh', 'm1')
    await client(h, 'm1', backend).start()
    const run = await h.runs.enqueue({ agentId: 'a1' as never })
    await waitFor(() => h.runs.get(run.id)?.status === 'completed')
    expect(h.runs.events(run.id).map(event => event.type)).toEqual(['assistant-text'])
    expect(h.runs.get(run.id)?.resultSummary).toBe(`done ${run.id}`)
    const env = backend.executed[0]?.environment?.env ?? {}
    expect(env['DSH_TEAM_RUN_ID']).toBe(run.id)
    expect(env['DSH_TEAM_TOKEN']).toBe('run-token-0123456789')
    expect(env['DSH_TEAM_WORKSPACE_ID']).toBe(WORKSPACE)
    expect(h.dispatch.writtenBack.map(r => r.status)).toEqual(['completed'])
  })

  it('two daemons never double-claim a run', async () => {
    const h = await host()
    const first = new ScriptedBackend('dsh', 'm1')
    const second = new ScriptedBackend('dsh', 'm2')
    await client(h, 'm1', first).start()
    await client(h, 'm2', second).start()
    const runs = await Promise.all(Array.from({ length: 20 }, () => h.runs.enqueue({ agentId: 'a1' as never })))
    await waitFor(() => runs.every(run => h.runs.get(run.id)?.status === 'completed'))
    const executed = [...first.executed, ...second.executed].map(e => e.runId)
    expect(executed).toHaveLength(20)
    expect(new Set(executed).size).toBe(20)
    expect(first.executed.length).toBeGreaterThan(0)
    expect(second.executed.length).toBeGreaterThan(0)
    for (const runtimeIds of h.runs.claimedBy.values()) expect(runtimeIds).toHaveLength(1)
  })

  it('aborts the backend on host cancel without reporting a terminal state, and forwards steer', async () => {
    const h = await host()
    const backend = new ScriptedBackend('dsh', 'm1')
    backend.hang = true
    await client(h, 'm1', backend).start()
    const run = await h.runs.enqueue({ agentId: 'a1' as never })
    await waitFor(() => h.runs.get(run.id)?.status === 'running')
    await h.runs.steer({ kind: 'user', userId: OWNER } as Principal, run.id, 'please hurry')
    await waitFor(() => backend.steered.length === 1)
    await h.runs.cancel({ kind: 'user', userId: OWNER } as Principal, run.id)
    await waitFor(() => backend.aborted.includes(run.id))
    expect(h.runs.get(run.id)?.status).toBe('cancelled')
    expect(backend.steered).toEqual(['please hurry'])
  })

  it('reclaims runs left in flight by a crashed daemon as runtime_recovery', async () => {
    const h = await host()
    const backend = new ScriptedBackend('dsh', 'm1')
    backend.hang = true
    const stateFile = join(mkdtempSync(join(tmpdir(), 'wsc-state-')), 'state.json')
    const crashed = client(h, 'm1', backend, { stateFile })
    await crashed.start()
    const run = await h.runs.enqueue({ agentId: 'a1' as never })
    await waitFor(() => h.runs.get(run.id)?.status === 'running')
    // Simulate a crash: the state file still lists the run; a new process starts.
    writeFileSync(stateFile, JSON.stringify({ activeRunIds: [run.id] }))
    const restarted = client(h, 'm1', new ScriptedBackend('dsh', 'm1'), { stateFile })
    await restarted.start()
    await waitFor(() => h.runs.get(run.id)?.failureReason === 'runtime_recovery')
    expect(h.runs.get(run.id)?.attempt).toBe(2)
  })

})
