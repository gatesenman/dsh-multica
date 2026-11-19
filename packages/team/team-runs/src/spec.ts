/**
 * The `team_runs` storage domain: run records plus each run's execution log.
 * @module @deepseek-ai/dsh-team-runs/src/spec
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { Run, RunEvent } from '@deepseek-ai/dsh-team-contracts'
import type { RunId } from '@deepseek-ai/dsh-team-contracts'
import { z } from 'zod'

/** One run's execution log, stored as one record keyed by run id. */
export const RunLogRecord = z.object({
  runId: z.string().min(1),
  events: z.array(RunEvent),
  /** Events dropped from the head after the per-run cap was reached. */
  dropped: z.number().int().nonnegative().default(0),
})
export type RunLogRecord = z.infer<typeof RunLogRecord>

export const teamRunsDomain = defineDomain({
  name: 'team_runs',
  version: 1,
  tables: {
    runs: domainTable<RunId, Run>(Run),
    logs: domainTable<RunId, RunLogRecord>(RunLogRecord),
  },
})
