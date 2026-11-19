/** Autopilots main panel: the autopilot list with status, and the selected autopilot's detail or editor. */
import { useMemo, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { AutopilotDetail } from './AutopilotDetail.tsx'
import { AutopilotEditor } from './AutopilotEditor.tsx'
import type { AutopilotsProps } from './props.ts'
import css from './Autopilots.module.css'

export type AutopilotsPageProps = PropsRuntime<'main'> & AutopilotsProps

type Mode = 'view' | 'edit' | 'new'

export function AutopilotsPage(props: AutopilotsPageProps) {
  const { useTeam, client, t, openIssue } = props
  const status = useTeam(s => s.status)
  const error = useTeam(s => s.error)
  const live = useTeam(s => s.live)
  const autopilots = useTeam(s => s.autopilots)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('view')
  const [showAll, setShowAll] = useState(false)
  // Clear webhook URL tokens are returned once (create / rotate) and only live in this page session.
  const [tokens, setTokens] = useState<Readonly<Record<string, string>>>({})
  const shared = { useTeam, client, t }

  const visible = useMemo(() => autopilots.filter(a => showAll || a.status !== 'archived').toSorted((a, b) => a.name.localeCompare(b.name)),
    [autopilots, showAll])
  const selected = autopilots.find(a => a.id === selectedId)

  if (status === 'error') {
    return (
      <div className={css.page}>
        <p role="alert" className={css.error}>{t('error')} {error}</p>
        <Button onClick={() => { void client.start() }}>{t('retry')}</Button>
      </div>
    )
  }

  return (
    <div className={css.page}>
      <header className={css.toolbar}>
        <h1 className={css.title}>{t('panel')}</h1>
        <label className={css.row}>{t('filter.label')}
          <select value={showAll ? 'all' : 'current'} onChange={(e) => { setShowAll(e.target.value === 'all') }}>
            <option value="current">{t('filter.current')}</option>
            <option value="all">{t('filter.all')}</option>
          </select>
        </label>
        <span className={css.spacer} />
        <span className={css.muted} aria-live="polite">{live ? t('live') : t('offline')}</span>
        <Button variant="primary" size="sm" onClick={() => { setMode('new') }}>{t('new')}</Button>
      </header>
      {status === 'loading' || status === 'idle' ? <p className={css.muted}>{t('loading')}</p> : null}
      <div className={css.body}>
        <nav className={css.list} aria-label={t('panel')}>
          {visible.length === 0 ? <p className={css.muted}>{t('empty')}</p> : null}
          <ul className={css.plain}>
            {visible.map(autopilot => (
              <li key={autopilot.id} className={css.item} data-testid="autopilot-row">
                <button type="button" className={css.itemButton} aria-current={autopilot.id === selectedId}
                  onClick={() => {
                    setSelectedId(autopilot.id)
                    setMode('view')
                  }}>
                  <span className={css.row}>
                    <strong>{autopilot.name}</strong>
                    <span className={css.badge}>{t(`status.${autopilot.status}`)}</span>
                  </span>
                  <span className={css.muted}>
                    {autopilot.triggers.map(tr => (tr.kind === 'schedule' ? tr.cron : t('trigger.webhook'))).join(' · ') || t('triggers.none')}
                  </span>
                  {autopilot.status === 'paused' && autopilot.pausedReason !== null
                    ? <span className={css.error}>{t('paused.auto', { reason: autopilot.pausedReason })}</span>
                    : null}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        {mode === 'new'
          ? (
            <AutopilotEditor key="new" {...shared} autopilot={null} onDone={(saved, minted) => {
              if (minted !== undefined) setTokens(map => ({ ...map, ...minted }))
              if (saved !== null) setSelectedId(saved.id)
              setMode('view')
            }} />
          )
          : null}
        {mode === 'edit' && selected !== undefined
          ? <AutopilotEditor key={selected.id} {...shared} autopilot={selected} onDone={() => { setMode('view') }} />
          : null}
        {mode === 'view' && selected !== undefined
          ? (
            <AutopilotDetail key={selected.id} {...shared} openIssue={openIssue} autopilot={selected} tokens={tokens}
              onToken={(triggerId, token) => { setTokens(map => ({ ...map, [triggerId]: token })) }}
              onEdit={() => { setMode('edit') }} />
          )
          : null}
        {mode === 'view' && selected === undefined ? <p className={css.muted}>{t('select')}</p> : null}
      </div>
    </div>
  )
}
