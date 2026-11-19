/** Pure helpers of the autopilots page: cron presets, time zones, instants, assignee keys. */
import type { Assignee } from '@deepseek-ai/dsh-client-ui-team-client/client'

/** Common schedules offered next to the free-form cron field. */
export const CRON_PRESETS = [
  { key: 'hourly', cron: '0 * * * *' },
  { key: 'daily', cron: '0 9 * * *' },
  { key: 'weekdays', cron: '0 9 * * 1-5' },
  { key: 'weekly', cron: '0 9 * * 1' },
  { key: 'monthly', cron: '0 9 1 * *' },
] as const
export type CronPresetKey = (typeof CRON_PRESETS)[number]['key']

const FALLBACK_ZONES = ['UTC', 'Asia/Shanghai', 'Asia/Tokyo', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles']

/** IANA zones the runtime knows, with UTC first; a fixed short list where `Intl.supportedValuesOf` is missing. */
export function timeZones(): readonly string[] {
  const supported = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : FALLBACK_ZONES
  return ['UTC', ...supported.filter(z => z !== 'UTC')]
}

/** The viewer's zone, or UTC. */
export function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/** Cheap shape check before asking the server: five whitespace-separated fields. */
export function cronLooksValid(cron: string): boolean {
  return cron.trim().split(/\s+/).length === 5
}

/** Render an ISO instant in a zone as `YYYY-MM-DD HH:mm (zone)`; falls back to the raw string. */
export function formatInstant(iso: string, timeZone: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date)
    const part = (type: string) => parts.find(p => p.type === type)?.value ?? ''
    return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')} (${timeZone})`
  } catch {
    return iso
  }
}

/** `agent:<id>` / `squad:<id>` option key of an autopilot assignee. */
export function assigneeKey(assignee: Assignee): string {
  if (assignee.kind === 'agent') return `agent:${assignee.agentId}`
  if (assignee.kind === 'squad') return `squad:${assignee.squadId}`
  return `member:${assignee.userId}`
}

export function assigneeFromKey(key: string): Assignee | null {
  const [kind, id] = key.split(':', 2)
  if (id === undefined || id === '') return null
  if (kind === 'agent') return { kind: 'agent', agentId: id } as Assignee
  if (kind === 'squad') return { kind: 'squad', squadId: id } as Assignee
  return null
}

/** Webhook filter rows ⇄ textarea lines `event` or `event: action, action`. */
export function filtersToText(filters: readonly { event: string; actions: readonly string[] }[]): string {
  return filters.map(f => (f.actions.length === 0 ? f.event : `${f.event}: ${f.actions.join(', ')}`)).join('\n')
}

export function filtersFromText(text: string): { event: string; actions: string[] }[] {
  return text.split('\n').map(l => l.trim()).filter(l => l !== '').map((line) => {
    const [event = '', actions = ''] = line.split(':', 2)
    return { event: event.trim(), actions: actions.split(',').map(a => a.trim()).filter(a => a !== '') }
  }).filter(f => f.event !== '')
}
