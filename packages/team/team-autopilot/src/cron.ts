/**
 * Cron next-run preview for autopilot schedules, built on the
 * `@deepseek-ai/dsh-schedule` cron engine (5-field cron + IANA zone, DST-aware).
 */
import {
  ScheduleId, ScheduleInputError, createCronScheduleRecord, parseCronInput, resolveCronOccurrence,
} from '@deepseek-ai/dsh-schedule'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'

/** Upper bound of preview entries per call. */
export const MAX_PREVIEW_RUNS = 50

const PREVIEW_ID = ScheduleId('autopilot-preview')

/**
 * Normalize a cron rule; malformed input throws `TeamError('invalid')`.
 * @returns canonical expression and canonical IANA zone.
 */
export function normalizeCron(cron: string, timeZone: string): { readonly expression: string; readonly timeZone: string } {
  try {
    return parseCronInput({ expression: cron, time_zone: timeZone })
  } catch (error: unknown) {
    if (error instanceof ScheduleInputError) throw new TeamError('invalid', error.message)
    throw error
  }
}

/**
 * First fire instant strictly after `from`, or `null` when none is representable.
 * @param from - epoch milliseconds.
 */
export function nextCronRun(cron: string, timeZone: string, from: number): string | null {
  return previewCronRuns(cron, timeZone, 1, from)[0] ?? null
}

/**
 * The next `count` fire instants (ISO UTC, ascending) strictly after `from`.
 * Wall-clock times a DST gap removes are skipped; a repeated hour fires once.
 */
export function previewCronRuns(cron: string, timeZone: string, count: number, from: number): string[] {
  const { expression, timeZone: zone } = normalizeCron(cron, timeZone)
  const wanted = Math.max(0, Math.min(MAX_PREVIEW_RUNS, Math.floor(count)))
  if (wanted === 0) return []
  let record
  try {
    record = createCronScheduleRecord(PREVIEW_ID, 'preview', { expression, time_zone: zone }, from, 'preview')
  } catch (error: unknown) {
    if (error instanceof ScheduleInputError) return []
    throw error
  }
  const out = [record.scheduledAt]
  let last = record.scheduledAt
  while (out.length < wanted) {
    const next = resolveCronOccurrence({ ...record, scheduledAt: last }, Date.parse(last)).nextScheduledAt
    if (next === undefined) break
    out.push(next)
    last = next
  }
  return out
}
