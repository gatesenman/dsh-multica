#!/usr/bin/env node
/**
 * Test driver: `dsh --profile team` with the embedded daemon runs one queued
 * `dsh`-provider run. The team services owned by other workstreams are
 * in-memory fakes provided before the tree mounts; everything WS-C owns
 * (runtime registry, embedded daemon, dsh backend) is the shipped composition.
 * Prints one `WSC_E2E_RESULT <json>` line with the final run and its events.
 */
import type { Context } from '@deepseek-ai/cordis'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import type { AgentId } from '@deepseek-ai/dsh-team-contracts'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'
import {
  agent, FakeAgents, FakeAuth, FakeDispatcher, FakeRunQueue, waitFor, WORKSPACE,
} from '../../../team-runtime/tests/fakes.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('team e2e driver requires a config path')

const agents = new FakeAgents()
agents.agents.set('a1', agent('a1', 'dsh', { model: 'deepseek-official/deepseek-flash' }))
const dispatch = new FakeDispatcher(agents)
dispatch.prompts.set('a1', 'Reply with the completion marker.')
let runs: FakeRunQueue | undefined

const ctx = await bootProductionProfile({
  binName: 'wsc-team-e2e',
  profile: 'team',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
  async prepare(host) {
    await host.plugin({
      name: 'wsc-e2e-fake-team-services',
      apply(fakeCtx: Context) {
        runs = new FakeRunQueue(fakeCtx, agents)
        fakeCtx.provide('teamRuns', runs)
        fakeCtx.provide('teamDispatch', dispatch)
        fakeCtx.provide('teamAuth', new FakeAuth())
        fakeCtx.provide('teamAgents', agents)
        // Launcher facts: no Web flags, and a nonzero app exit request becomes the exit code.
        fakeCtx.provide('cmdlineArgs', { get: () => [] })
        fakeCtx.provide('appExit', (code: number) => { if (code !== 0) process.exitCode = code })
      },
    })
  },
})
try {
  const queue = await waitFor(() => runs)
  await waitFor(() => ctx.teamRuntimes.list(WORKSPACE)
    .some(runtime => runtime.provider === 'dsh' && runtime.availability === 'online'), 60_000)
  const run = await queue.enqueue({ agentId: 'a1' as AgentId })
  const finished = await waitFor(() => {
    const current = queue.get(run.id)
    return current !== undefined && ['completed', 'failed', 'cancelled'].includes(current.status) ? current : undefined
  }, 90_000)
  process.stdout.write(`WSC_E2E_RESULT ${JSON.stringify({ run: finished, events: queue.events(run.id) })}\n`)
} finally {
  await ctx.fiber.dispose()
}
