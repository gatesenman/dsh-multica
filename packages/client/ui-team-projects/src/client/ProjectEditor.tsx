/** Create or edit a project: fields, dates, and the execution resources (Git repos, local directories) it binds. */
import { useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Project, ProjectResource } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { PRIORITIES, PROJECT_STATUSES } from './format.ts'
import { message, type ProjectsProps } from './props.ts'
import css from './Projects.module.css'

export interface ProjectEditorProps extends Pick<ProjectsProps, 'useTeam' | 'client' | 't'> {
  /** null creates a new project. */
  readonly project: Project | null
  readonly onDone: (project: Project | null) => void
}

type ResourceRow = ProjectResource & { readonly key: number }

let rowKey = 0
const withKey = (resource: ProjectResource): ResourceRow => ({ ...resource, key: ++rowKey })

export function ProjectEditor({ useTeam, client, t, project, onDone }: ProjectEditorProps) {
  const runtimes = useTeam(s => s.runtimes)
  const [name, setName] = useState(project?.name ?? '')
  const [description, setDescription] = useState(project?.description ?? '')
  const [status, setStatus] = useState<Project['status']>(project?.status ?? 'planned')
  const [priority, setPriority] = useState<Project['priority']>(project?.priority ?? 'none')
  const [startDate, setStartDate] = useState(project?.startDate ?? '')
  const [targetDate, setTargetDate] = useState(project?.targetDate ?? '')
  const [resources, setResources] = useState<readonly ResourceRow[]>(() => (project?.resources ?? []).map(withKey))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const machines = [...new Map(runtimes.map(r => [r.machineId, r.machineLabel])).entries()]

  const patchRow = (key: number, patch: Partial<Record<'url' | 'ref' | 'machineId' | 'path', string>>) => {
    setResources(rows => rows.map(r => (r.key === key ? { ...r, ...patch } as ResourceRow : r)))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (name.trim() === '' || busy) return
    setBusy(true)
    setError(null)
    const cleaned: ProjectResource[] = resources.map(({ key: _key, ...r }) => {
      if (r.kind === 'git') return r.ref === undefined || r.ref.trim() === '' ? { kind: 'git', url: r.url.trim() } : { kind: 'git', url: r.url.trim(), ref: r.ref.trim() }
      return { kind: 'local-directory', machineId: r.machineId, path: r.path.trim() }
    })
    const draft = {
      name: name.trim(), description, status, priority, resources: cleaned,
      startDate: startDate === '' ? null : startDate, targetDate: targetDate === '' ? null : targetDate,
    }
    const save = project === null ? client.createProject(draft) : client.updateProject(project.id, draft)
    save.then(onDone).catch((err: unknown) => { setError(message(err)) }).finally(() => { setBusy(false) })
  }

  return (
    <form className={css.editor} onSubmit={submit} aria-label={project === null ? t('new') : t('edit')}>
      <label>{t('field.name')}<input value={name} required onChange={(e) => { setName(e.target.value) }} /></label>
      <label>{t('field.description')}
        <textarea rows={3} value={description} onChange={(e) => { setDescription(e.target.value) }} />
      </label>
      <div className={css.grid}>
        <label>{t('field.status')}
          <select value={status} onChange={(e) => { setStatus(e.target.value as Project['status']) }}>
            {PROJECT_STATUSES.map(s => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
          </select>
        </label>
        <label>{t('field.priority')}
          <select value={priority} onChange={(e) => { setPriority(e.target.value as Project['priority']) }}>
            {PRIORITIES.map(p => <option key={p} value={p}>{t(`priority.${p}`)}</option>)}
          </select>
        </label>
        <label>{t('field.startDate')}<input type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value) }} /></label>
        <label>{t('field.targetDate')}<input type="date" value={targetDate} onChange={(e) => { setTargetDate(e.target.value) }} /></label>
      </div>
      <fieldset>
        <legend>{t('field.resources')}</legend>
        <ul className={css.plain}>
          {resources.map(row => (
            <li key={row.key} className={css.resource} data-testid="resource-row">
              {row.kind === 'git'
                ? (
                  <>
                    <label>{t('resource.url')}
                      <input value={row.url} required placeholder="https://github.com/org/repo.git"
                        onChange={(e) => { patchRow(row.key, { url: e.target.value }) }} />
                    </label>
                    <label>{t('resource.ref')}
                      <input value={row.ref ?? ''} onChange={(e) => { patchRow(row.key, { ref: e.target.value }) }} />
                    </label>
                  </>
                )
                : (
                  <>
                    <label>{t('resource.machine')}
                      <select value={row.machineId} required onChange={(e) => { patchRow(row.key, { machineId: e.target.value }) }}>
                        <option value="" disabled>—</option>
                        {machines.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                        {row.machineId !== '' && !machines.some(([id]) => id === row.machineId)
                          ? <option value={row.machineId}>{row.machineId}</option>
                          : null}
                      </select>
                    </label>
                    <label>{t('resource.path')}
                      <input value={row.path} required placeholder="/home/me/src/app" onChange={(e) => { patchRow(row.key, { path: e.target.value }) }} />
                    </label>
                  </>
                )}
              <Button size="sm" aria-label={t('resource.remove')} onClick={() => { setResources(rows => rows.filter(r => r.key !== row.key)) }}>×</Button>
            </li>
          ))}
        </ul>
        <div className={css.row}>
          <Button size="sm" onClick={() => { setResources(rows => [...rows, withKey({ kind: 'git', url: '' })]) }}>{t('resource.add.git')}</Button>
          <Button size="sm" onClick={() => { setResources(rows => [...rows, withKey({ kind: 'local-directory', machineId: machines[0]?.[0] ?? '', path: '' })]) }}>
            {t('resource.add.dir')}
          </Button>
        </div>
      </fieldset>
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      <div className={css.row}>
        <Button type="submit" variant="primary" size="sm" disabled={busy || name.trim() === ''}>{project === null ? t('create') : t('save')}</Button>
        <Button size="sm" onClick={() => { onDone(project) }}>{t('cancel')}</Button>
      </div>
    </form>
  )
}
