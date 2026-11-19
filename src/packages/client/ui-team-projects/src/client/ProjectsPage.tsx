/** Projects main panel: the project list with progress, and the selected project's detail or editor. */
import { useMemo, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { progressOf } from './format.ts'
import { ProjectDetail } from './ProjectDetail.tsx'
import { ProjectEditor } from './ProjectEditor.tsx'
import type { ProjectsProps } from './props.ts'
import css from './Projects.module.css'

export type ProjectsPageProps = PropsRuntime<'main'> & ProjectsProps

type Mode = { readonly kind: 'view' } | { readonly kind: 'edit' } | { readonly kind: 'new' }
const INACTIVE = new Set(['completed', 'cancelled'])

export function ProjectsPage(props: ProjectsPageProps) {
  const { useTeam, client, t, openIssue } = props
  const status = useTeam(s => s.status)
  const error = useTeam(s => s.error)
  const live = useTeam(s => s.live)
  const projects = useTeam(s => s.projects)
  const issues = useTeam(s => s.issues)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>({ kind: 'view' })
  const [showAll, setShowAll] = useState(false)
  const shared = { useTeam, client, t }

  const visible = useMemo(() => projects.filter(p => showAll || !INACTIVE.has(p.status)).toSorted((a, b) => a.name.localeCompare(b.name)),
    [projects, showAll])
  const selected = projects.find(p => p.id === selectedId)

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
          <select value={showAll ? 'all' : 'active'} onChange={(e) => { setShowAll(e.target.value === 'all') }}>
            <option value="active">{t('filter.active')}</option>
            <option value="all">{t('filter.all')}</option>
          </select>
        </label>
        <span className={css.spacer} />
        <span className={css.muted} aria-live="polite">{live ? t('live') : t('offline')}</span>
        <Button variant="primary" size="sm" onClick={() => { setMode({ kind: 'new' }) }}>{t('new')}</Button>
      </header>
      {status === 'loading' || status === 'idle' ? <p className={css.muted}>{t('loading')}</p> : null}
      <div className={css.body}>
        <nav className={css.list} aria-label={t('panel')}>
          {visible.length === 0 ? <p className={css.muted}>{t('empty')}</p> : null}
          <ul className={css.plain}>
            {visible.map((project) => {
              const progress = progressOf(issues.filter(i => i.projectId === project.id))
              return (
                <li key={project.id} className={css.item} data-testid="project-row">
                  <button type="button" className={css.itemButton} aria-current={project.id === selectedId}
                    onClick={() => {
                      setSelectedId(project.id)
                      setMode({ kind: 'view' })
                    }}>
                    <span className={css.row}>
                      <strong>{project.name}</strong>
                      <span className={css.badge}>{t(`status.${project.status}`)}</span>
                    </span>
                    <span className={css.progress}>
                      <span className={css.progressFill} style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
                    </span>
                    <span className={css.muted}>
                      {t('progress.summary', {
                        done: progress.byCategory.done,
                        countable: progress.total - progress.byCategory.closed,
                        percent: Math.round(progress.ratio * 100),
                      })}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>
        {mode.kind === 'new'
          ? <ProjectEditor key="new" {...shared} project={null} onDone={(saved) => {
            setMode({ kind: 'view' })
            if (saved !== null) setSelectedId(saved.id)
          }} />
          : null}
        {mode.kind === 'edit' && selected !== undefined
          ? <ProjectEditor key={selected.id} {...shared} project={selected} onDone={() => { setMode({ kind: 'view' }) }} />
          : null}
        {mode.kind === 'view' && selected !== undefined
          ? <ProjectDetail key={selected.id} {...shared} openIssue={openIssue} project={selected} onEdit={() => { setMode({ kind: 'edit' }) }} />
          : null}
        {mode.kind === 'view' && selected === undefined ? <p className={css.muted}>{t('select')}</p> : null}
      </div>
    </div>
  )
}
