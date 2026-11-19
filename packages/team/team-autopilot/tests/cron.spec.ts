import { describe, expect, it } from 'vitest'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'
import { nextCronRun, normalizeCron, previewCronRuns } from '../src/cron.ts'

const at = (iso: string) => Date.parse(iso)

describe('cron next-run preview across DST (America/New_York)', () => {
  it('keeps 09:00 local across the spring-forward change (UTC offset moves -5 → -4)', () => {
    expect(previewCronRuns('0 9 * * *', 'America/New_York', 4, at('2026-03-06T00:00:00Z'))).toEqual([
      '2026-03-06T14:00:00.000Z', '2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-09T13:00:00.000Z',
    ])
  })

  it('skips a wall-clock time the spring-forward gap removes', () => {
    // 2026-03-08 jumps 02:00 → 03:00 EDT; 02:30 does not exist that day.
    expect(previewCronRuns('30 2 * * *', 'America/New_York', 3, at('2026-03-07T00:00:00Z'))).toEqual([
      '2026-03-07T07:30:00.000Z', '2026-03-09T06:30:00.000Z', '2026-03-10T06:30:00.000Z',
    ])
  })

  it('fires a repeated fall-back hour once, at its first (EDT) occurrence', () => {
    // 2026-11-01 repeats 01:00-01:59: 01:30 EDT = 05:30Z and 01:30 EST = 06:30Z; only the first fires.
    expect(previewCronRuns('30 1 * * *', 'America/New_York', 3, at('2026-10-31T00:00:00Z'))).toEqual([
      '2026-10-31T05:30:00.000Z', '2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z',
    ])
  })

  it('resolves the next run strictly after the reference instant', () => {
    expect(nextCronRun('0 9 * * *', 'America/New_York', at('2026-11-01T14:00:00Z'))).toBe('2026-11-02T14:00:00.000Z')
    expect(nextCronRun('0 9 * * *', 'America/New_York', at('2026-11-01T13:59:59Z'))).toBe('2026-11-01T14:00:00.000Z')
  })
})

describe('cron next-run preview in Asia/Shanghai (no DST)', () => {
  it('stays at a fixed UTC+8 offset while New York changes offset', () => {
    expect(previewCronRuns('0 9 * * *', 'Asia/Shanghai', 3, at('2026-03-07T12:00:00Z'))).toEqual([
      '2026-03-08T01:00:00.000Z', '2026-03-09T01:00:00.000Z', '2026-03-10T01:00:00.000Z',
    ])
    expect(previewCronRuns('0 9 * * *', 'Asia/Shanghai', 2, at('2026-10-31T12:00:00Z'))).toEqual([
      '2026-11-01T01:00:00.000Z', '2026-11-02T01:00:00.000Z',
    ])
  })

  it('maps local weekdays and month starts that fall on the previous UTC day', () => {
    // Monday 07:00 CST is Sunday 23:00Z; the 1st 00:00 CST is the previous day 16:00Z.
    expect(previewCronRuns('0 7 * * 1', 'Asia/Shanghai', 2, at('2026-10-10T00:00:00Z'))).toEqual([
      '2026-10-11T23:00:00.000Z', '2026-10-18T23:00:00.000Z',
    ])
    expect(previewCronRuns('0 0 1 * *', 'Asia/Shanghai', 2, at('2026-10-10T00:00:00Z'))).toEqual([
      '2026-10-31T16:00:00.000Z', '2026-11-30T16:00:00.000Z',
    ])
  })
})

describe('cron validation', () => {
  it('rejects malformed rules and unknown zones as TeamError invalid', () => {
    expect(() => normalizeCron('every day', 'UTC')).toThrow(TeamError)
    expect(() => normalizeCron('0 9 * * *', 'Mars/Olympus')).toThrow(TeamError)
    expect(normalizeCron('0 9 * * *', 'Asia/Shanghai')).toEqual({ expression: '0 9 * * *', timeZone: 'Asia/Shanghai' })
  })

  it('bounds the preview length', () => {
    expect(previewCronRuns('* * * * *', 'UTC', 0, 0)).toEqual([])
    expect(previewCronRuns('* * * * *', 'UTC', 500, at('2026-01-01T00:00:00Z'))).toHaveLength(50)
  })
})
