/** Scenario helpers over {@link bootTeam}. */
import { expect } from 'vitest'
import type { Run, RunId, RuntimeId } from '@deepseek-ai/dsh-team-contracts'
import type { bootTeam } from './fakes.ts'

export type Team = Awaited<ReturnType<typeof bootTeam>>
export const RT = 'rt-1' as RuntimeId

/** Let every event-driven dispatch settle. */
export async function settle(t: Team): Promise<void> {
  await t.dispatch!.idle()
}

/** Active runs in the workspace, oldest first. */
export function active(t: Team): Run[] {
  return [...t.runs.list({ workspaceId: 'ws-1' as never, active: true }).items].reverse()
}

/** Claim exactly the given run on RT and mark it running. */
export async function start(t: Team, runId: RunId): Promise<Run> {
  const claimed = await t.runs.claim([RT], 50)
  expect(claimed.map(r => r.id)).toContain(runId)
  const run = await t.runs.markRunning(runId, { workdir: `/work/${runId}`, backendSessionRef: `sess-${runId}` })
  await settle(t)
  return run
}

/** Complete a running run with a summary and let write-back settle. */
export async function finish(t: Team, runId: RunId, resultSummary: string): Promise<Run> {
  const run = await t.runs.complete(runId, { resultSummary, usage: null, backendSessionRef: null })
  await settle(t)
  return run
}
