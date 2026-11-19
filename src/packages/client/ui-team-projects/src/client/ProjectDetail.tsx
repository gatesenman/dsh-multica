/** One project: description, dates, resources, live progress, and the issues linked to it. */
import { useMemo, useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Project } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { issueKey, progressOf } from './format.ts'
import { message, type ProjectsProps } from './props.ts'
import css from './Projects.module.css'

export interface ProjectDetailProps extends Pick<ProjectsProps, 'useTeam' | 'client' | 't' | 'openIssue'> {
  readonly project: Project
  readonly onEdit: () => void
}

export function ProjectDetail({ useTeam, client, t, openIssue, project, onEdit }: ProjectDetailProps) {
  const issues = useTeam(s => s.issues)
  const workspaces = useTeam(s => s.workspaces)
  const workspaceId = useTeam(s => s.workspaceId)
  const runtimes = useTeam(s => s.runtimes)
  const [linkId, setLinkId] = useState('')
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const linked = useMemo(() => issues.filter(i => i.projectId === project.id).toSorted((a, b) => a.number - b.number), [issues, project.id])
  const unlinked = useMemo(() => issues.filter(i => i.projectId !== project.id), [issues, project.id])
  const progress = progressOf(linked)
  const countable = progress.total - progress.byCategory.closed
  const key = (issue: (typeof issues)[number]) => issueKey({ workspaces, workspaceId }, issue)
  const machine = (machineId: string) => runtimes.find(r => r.machineId === machineId)?.machineLabel ?? machineId
  const run = (promise: Promise<unknown>) => { promise.catch((err: unknown) => { setError(message(err)) }) }

  const create = (event: FormEvent) => {
    event.preventDefault()
    if (title.trim() === '') return
    run(client.createIssue({ title: title.trim(), projectId: project.id }).then(() => { setTitle('') }))
  }

  return (
    <section className={css.detail} aria-label={project.name}>
      <header className={css.row}>
        <h2>{project.name}</h2>
        <span className={css.badge}>{t(`status.${project.status}`)}</span>
        {project.priority === 'none' ? null : <span className={css.badge}>{t(`priority.${project.priority}`)}</span>}
        <span className={css.spacer} />
        <Button size="sm" onClick={onEdit}>{t('edit')}</Button>
      </header>
      {project.description === '' ? null : <p className={css.description}>{project.description}</p>}
      <p className={css.muted}>
        {t('dates', { start: project.startDate ?? t('date.none'), target: project.targetDate ?? t('date.none') })}
      </p>

      <section aria-label={t('progress')}>
        <h3>{t('progress')}</h3>
        <div className={css.progress} role="progressbar" aria-label={t('progress')} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={Math.round(progress.ratio * 100)}>
          <div className={css.progressFill} style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
        </div>
        <p className={css.muted} data-testid="progress-summary">
          {t('progress.summary', { done: progress.byCategory.done, countable, percent: Math.round(progress.ratio * 100) })}
        </p>
        <p className={css.muted}>
          {t('progress.breakdown', { unstarted: progress.byCategory.unstarted, started: progress.byCategory.started, closed: progress.byCategory.closed })}
        </p>
      </section>

      <section>
        <h3>{t('field.resources')}</h3>
        {project.resources.length === 0
          ? <p className={css.muted}>{t('resource.none')}</p>
          : (
            <ul className={css.plain}>
              {project.resources.map((r, i) => (
                <li key={i} data-testid="resource">
                  {r.kind === 'git'
                    ? <><span className={css.badge}>{t('resource.git')}</span> <code>{r.url}</code>{r.ref === undefined ? null : <span className={css.muted}> @ {r.ref}</span>}</>
                    : <><span className={css.badge}>{t('resource.dir')}</span> <code>{r.path}</code> <span className={css.muted}>{machine(r.machineId)}</span></>}
                </li>
              ))}
            </ul>
          )}
      </section>

      <section>
        <h3>{t('issues')}</h3>
        {linked.length === 0
          ? <p className={css.muted}>{t('issues.empty')}</p>
          : (
            <ul className={css.plain}>
              {linked.map(issue => (
                <li key={issue.id} className={css.issueRow} data-testid="project-issue" data-status={issue.status}>
                  <button type="button" className={css.link} aria-label={t('issues.open', { key: key(issue) })}
                    onClick={() => { openIssue(issue.id) }}>
                    {key(issue)}
                  </button>
                  <span>{issue.title}</span>
                  <span className={css.spacer} />
                  <span className={css.muted}>{t(`issueStatus.${issue.status}`)}</span>
                  <Button size="sm" onClick={() => { run(client.updateIssue(issue.id, { projectId: null })) }}>{t('issues.unlink')}</Button>
                </li>
              ))}
            </ul>
          )}
        <div className={css.row}>
          <select aria-label={t('issues.link')} value={linkId} onChange={(e) => { setLinkId(e.target.value) }}>
            <option value="">{t('issues.link')}</option>
            {unlinked.map(i => <option key={i.id} value={i.id}>{key(i)} {i.title}</option>)}
          </select>
          <Button size="sm" disabled={linkId === ''}
            onClick={() => { run(client.updateIssue(linkId, { projectId: project.id as never }).then(() => { setLinkId('') })) }}>
            {t('issues.linkAction')}
          </Button>
        </div>
        <form className={css.row} onSubmit={create}>
          <input aria-label={t('issues.new')} placeholder={t('issues.new')} value={title} onChange={(e) => { setTitle(e.target.value) }} />
          <Button type="submit" size="sm" disabled={title.trim() === ''}>{t('issues.create')}</Button>
        </form>
        {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      </section>
    </section>
  )
}
