/** Inline issue creation; assigning an agent here queues its first run. */
import { useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Assignee, Issue } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { AssigneeSelect } from './AssigneeSelect.tsx'
import type { BoardProps } from './props.ts'
import css from './Board.module.css'

export interface NewIssueFormProps extends Pick<BoardProps, 'useTeam' | 'client' | 't'> {
  readonly status: Issue['status']
  readonly onDone: (issue: Issue | null) => void
}

export function NewIssueForm({ useTeam, client, t, status, onDone }: NewIssueFormProps) {
  const agents = useTeam(s => s.agents)
  const squads = useTeam(s => s.squads)
  const members = useTeam(s => s.members)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [assignee, setAssignee] = useState<Assignee | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (title.trim() === '' || busy) return
    setBusy(true)
    client.createIssue({ title: title.trim(), description, status, assignee })
      .then((issue) => { onDone(issue) })
      .catch((err: unknown) => { setError(err instanceof Error ? err.message : String(err)) })
      .finally(() => { setBusy(false) })
  }

  return (
    <form className={css.newIssue} onSubmit={submit}>
      <input autoFocus aria-label={t('new.title')} placeholder={t('new.title')} value={title} onChange={(e) => { setTitle(e.target.value) }} />
      <textarea aria-label={t('new.description')} placeholder={t('new.description')} value={description} rows={3}
        onChange={(e) => { setDescription(e.target.value) }} />
      <AssigneeSelect dir={{ agents, squads, members }} value={assignee} onChange={setAssignee} label={t('new.assignee')} t={t} />
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      <div className={css.row}>
        <Button type="submit" variant="primary" size="sm" disabled={busy || title.trim() === ''}>{t('new.create')}</Button>
        <Button size="sm" onClick={() => { onDone(null) }}>{t('new.cancel')}</Button>
      </div>
    </form>
  )
}
