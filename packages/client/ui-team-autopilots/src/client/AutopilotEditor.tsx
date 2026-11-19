/**
 * Create or edit an autopilot: name, runbook, agent-or-squad assignee, project,
 * mode, and its triggers — cron schedules in an IANA zone with a server-computed
 * next-run preview, and webhooks with event filters.
 */
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Autopilot, AutopilotTriggerDraft } from '@deepseek-ai/dsh-client-ui-team-client/client'
import {
  assigneeFromKey, assigneeKey, CRON_PRESETS, cronLooksValid, filtersFromText, filtersToText, formatInstant, localZone, timeZones,
} from './format.ts'
import { message, type AutopilotsProps, type T } from './props.ts'
import css from './Autopilots.module.css'

export interface AutopilotEditorProps extends Pick<AutopilotsProps, 'useTeam' | 'client' | 't'> {
  /** null creates a new autopilot. */
  readonly autopilot: Autopilot | null
  /** Called after a save (with the new clear webhook tokens on create) or on cancel (`null` autopilot when nothing was saved). */
  readonly onDone: (autopilot: Autopilot | null, webhookTokens?: Readonly<Record<string, string>>) => void
}

type Row =
  | { readonly key: number; readonly id?: string; readonly kind: 'schedule'; readonly cron: string; readonly timeZone: string; readonly enabled: boolean }
  | { readonly key: number; readonly id?: string; readonly kind: 'webhook'; readonly filters: string; readonly enabled: boolean }

let rowKey = 0

function rowsOf(autopilot: Autopilot | null): Row[] {
  return (autopilot?.triggers ?? []).map((trigger): Row => (trigger.kind === 'schedule'
    ? { key: ++rowKey, id: trigger.id, kind: 'schedule', cron: trigger.cron, timeZone: trigger.timeZone, enabled: trigger.enabled }
    : { key: ++rowKey, id: trigger.id, kind: 'webhook', filters: filtersToText(trigger.filters), enabled: trigger.enabled }))
}

export function AutopilotEditor({ useTeam, client, t, autopilot, onDone }: AutopilotEditorProps) {
  const agents = useTeam(s => s.agents)
  const squads = useTeam(s => s.squads)
  const projects = useTeam(s => s.projects)
  const [name, setName] = useState(autopilot?.name ?? '')
  const [runbook, setRunbook] = useState(autopilot?.runbook ?? '')
  const [assignee, setAssignee] = useState(autopilot === null ? '' : assigneeKey(autopilot.assignee))
  const [projectId, setProjectId] = useState(autopilot?.projectId ?? '')
  const [mode, setMode] = useState<Autopilot['mode']>(autopilot?.mode ?? 'create_issue')
  const [rows, setRows] = useState<readonly Row[]>(() => rowsOf(autopilot))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const zones = useMemo(() => timeZones(), [])
  const activeAgents = agents.filter(a => !a.archived || assignee === `agent:${a.id}`)
  const activeSquads = squads.filter(s => !s.archived || assignee === `squad:${s.id}`)
  const valid = name.trim() !== '' && assigneeFromKey(assignee) !== null && rows.every(r => r.kind !== 'schedule' || cronLooksValid(r.cron))

  const patchRow = (key: number, patch: Partial<Record<'cron' | 'timeZone' | 'filters', string> & { enabled: boolean }>) => {
    setRows(list => list.map(r => (r.key === key ? { ...r, ...patch } as Row : r)))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const target = assigneeFromKey(assignee)
    if (!valid || busy || target === null) return
    setBusy(true)
    setError(null)
    const triggers = rows.map((row): AutopilotTriggerDraft => {
      const id = row.id === undefined ? {} : { id: row.id }
      return row.kind === 'schedule'
        ? { ...id, kind: 'schedule', cron: row.cron.trim(), timeZone: row.timeZone, enabled: row.enabled } as AutopilotTriggerDraft
        : { ...id, kind: 'webhook', filters: filtersFromText(row.filters), enabled: row.enabled } as AutopilotTriggerDraft
    })
    const draft = { name: name.trim(), runbook, assignee: target, projectId: projectId === '' ? null : projectId, mode, triggers }
    const save = autopilot === null
      ? client.createAutopilot(draft).then((r) => { onDone(r.autopilot, r.webhookTokens) })
      : client.updateAutopilot(autopilot.id, draft).then((a) => { onDone(a) })
    save.catch((err: unknown) => { setError(message(err)) }).finally(() => { setBusy(false) })
  }

  return (
    <form className={css.editor} onSubmit={submit} aria-label={autopilot === null ? t('new') : t('edit')}>
      <label>{t('field.name')}<input value={name} required onChange={(e) => { setName(e.target.value) }} /></label>
      <label>{t('field.runbook')}
        <textarea rows={5} value={runbook} placeholder={t('field.runbook.hint')} onChange={(e) => { setRunbook(e.target.value) }} />
      </label>
      <div className={css.grid}>
        <label>{t('field.assignee')}
          <select value={assignee} required onChange={(e) => { setAssignee(e.target.value) }}>
            <option value="" disabled>—</option>
            <optgroup label={t('field.assignee.agents')}>
              {activeAgents.map(a => <option key={a.id} value={`agent:${a.id}`}>{a.name}</option>)}
            </optgroup>
            {activeSquads.length === 0
              ? null
              : (
                <optgroup label={t('field.assignee.squads')}>
                  {activeSquads.map(s => <option key={s.id} value={`squad:${s.id}`}>{s.name}</option>)}
                </optgroup>
              )}
          </select>
        </label>
        <label>{t('field.project')}
          <select value={projectId} onChange={(e) => { setProjectId(e.target.value) }}>
            <option value="">{t('field.project.none')}</option>
            {projects.filter(p => p.status !== 'cancelled' || p.id === projectId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      <fieldset>
        <legend>{t('field.mode')}</legend>
        {(['create_issue', 'run_only'] as const).map(m => (
          <label key={m} className={css.row}>
            <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => { setMode(m) }} />
            {t(`mode.${m}`)}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>{t('triggers')}</legend>
        {rows.length === 0 ? <p className={css.muted}>{t('triggers.none')}</p> : null}
        <ul className={css.plain}>
          {rows.map(row => (
            <li key={row.key} className={css.trigger} data-testid="trigger-row" aria-label={t(`trigger.${row.kind}`)}>
              <div className={css.row}>
                <strong>{t(`trigger.${row.kind}`)}</strong>
                <label className={css.row}>
                  <input type="checkbox" checked={row.enabled} onChange={(e) => { patchRow(row.key, { enabled: e.target.checked }) }} />
                  {t('trigger.enabled')}
                </label>
                <span className={css.spacer} />
                <Button size="sm" aria-label={t('trigger.remove')} onClick={() => { setRows(list => list.filter(r => r.key !== row.key)) }}>×</Button>
              </div>
              {row.kind === 'schedule'
                ? <ScheduleFields client={client} t={t} row={row} zones={zones} onPatch={(patch) => { patchRow(row.key, patch) }} />
                : (
                  <label>{t('webhook.filters')}
                    <textarea rows={2} className={css.mono} value={row.filters} placeholder="pull_request: opened, reopened"
                      onChange={(e) => { patchRow(row.key, { filters: e.target.value }) }} />
                  </label>
                )}
            </li>
          ))}
        </ul>
        <div className={css.row}>
          <Button size="sm" onClick={() => {
            setRows(list => [...list, { key: ++rowKey, kind: 'schedule', cron: CRON_PRESETS[1].cron, timeZone: localZone(), enabled: true }])
          }}>
            {t('trigger.add.schedule')}
          </Button>
          <Button size="sm" onClick={() => { setRows(list => [...list, { key: ++rowKey, kind: 'webhook', filters: '', enabled: true }]) }}>
            {t('trigger.add.webhook')}
          </Button>
        </div>
      </fieldset>
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      <div className={css.row}>
        <Button type="submit" variant="primary" size="sm" disabled={busy || !valid}>{autopilot === null ? t('create') : t('save')}</Button>
        <Button size="sm" onClick={() => { onDone(autopilot) }}>{t('cancel')}</Button>
      </div>
    </form>
  )
}

interface ScheduleFieldsProps {
  readonly client: AutopilotsProps['client']
  readonly t: T
  readonly row: Extract<Row, { kind: 'schedule' }>
  readonly zones: readonly string[]
  readonly onPatch: (patch: { cron?: string; timeZone?: string }) => void
}

/** Cron + zone inputs with a debounced next-run preview evaluated by the server's scheduler. */
function ScheduleFields({ client, t, row, zones, onPatch }: ScheduleFieldsProps) {
  type Preview = { readonly runs: readonly string[] | null; readonly error: string | null }
  const [preview, setPreview] = useState<Preview>({ runs: null, error: null })
  const preset = CRON_PRESETS.find(p => p.cron === row.cron.trim())?.key ?? 'custom'
  const valid = cronLooksValid(row.cron)

  useEffect(() => {
    if (!valid) return undefined
    let cancelled = false
    const timer = setTimeout(() => {
      client.previewSchedule(row.cron.trim(), row.timeZone, 5)
        .then((runs) => { if (!cancelled) setPreview({ runs, error: null }) })
        .catch((err: unknown) => { if (!cancelled) setPreview({ runs: null, error: message(err) }) })
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [client, row.cron, row.timeZone, valid])

  return (
    <>
      <div className={css.grid}>
        <label>{t('cron.preset')}
          <select value={preset} onChange={(e) => {
            const next = CRON_PRESETS.find(p => p.key === e.target.value)
            if (next !== undefined) onPatch({ cron: next.cron })
          }}>
            {CRON_PRESETS.map(p => <option key={p.key} value={p.key}>{t(`cron.preset.${p.key}`)}</option>)}
            <option value="custom" disabled={preset !== 'custom'}>{t('cron.preset.custom')}</option>
          </select>
        </label>
        <label>{t('timezone')}
          <select value={row.timeZone} onChange={(e) => { onPatch({ timeZone: e.target.value }) }}>
            {zones.includes(row.timeZone) ? null : <option value={row.timeZone}>{row.timeZone}</option>}
            {zones.map(z => <option key={z} value={z}>{z}</option>)}
          </select>
        </label>
      </div>
      <label>{t('cron.label')}
        <input className={css.mono} value={row.cron} aria-invalid={!valid} onChange={(e) => { onPatch({ cron: e.target.value }) }} />
      </label>
      {valid ? null : <p role="alert" className={css.error}>{t('cron.invalid')}</p>}
      {valid && preview.error !== null ? <p role="alert" className={css.error}>{preview.error}</p> : null}
      {valid && preview.error === null
        ? (
          <div aria-live="polite">
            <span className={css.muted}>{t('preview')}</span>
            {preview.runs === null
              ? <p className={css.muted}>{t('preview.loading')}</p>
              : (
                <ol className={css.mono} aria-label={t('preview')}>
                  {preview.runs.map(at => <li key={at}>{formatInstant(at, row.timeZone)}</li>)}
                </ol>
              )}
          </div>
        )
        : null}
    </>
  )
}
