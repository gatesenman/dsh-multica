/** The team board main panel: workspace switcher, kanban or list view, inbox, and the selected issue's detail. */
import { useMemo, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { Issue } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { assigneeLabel, issueKey, relativeTime, STATUSES } from './format.ts'
import { IssueDetail } from './IssueDetail.tsx'
import { NewIssueForm } from './NewIssueForm.tsx'
import type { BoardProps } from './props.ts'
import { WorkspaceSwitcher } from './WorkspaceSwitcher.tsx'
import css from './Board.module.css'

export type BoardPageProps = PropsRuntime<'main'> & BoardProps

type View = 'board' | 'list'

export function BoardPage(props: BoardPageProps) {
  const { useTeam, client, t } = props
  const snapshot = useTeam(s => s)
  const [view, setView] = useState<View>('board')
  const [filter, setFilter] = useState('')
  const [mine, setMine] = useState(false)
  // The selection lives in the team client so other team pages (inbox, projects) can open an issue here.
  const selectedId = snapshot.focusedIssueId
  const setSelectedId = (issueId: string | null) => { client.focusIssue(issueId) }
  const [creating, setCreating] = useState<Issue['status'] | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const dir = { agents: snapshot.agents, squads: snapshot.squads, members: snapshot.members }

  const issues = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const me = snapshot.me?.userId ?? null
    return snapshot.issues
      .filter(i => q === '' || i.title.toLowerCase().includes(q) || issueKey(snapshot, i).toLowerCase().includes(q))
      .filter(i => !mine || (i.assignee?.kind === 'member' && i.assignee.userId === me))
      .toSorted((a, b) => a.position.localeCompare(b.position) || a.number - b.number)
  }, [snapshot, filter, mine])

  const selected = snapshot.issues.find(i => i.id === selectedId)
  const unread = snapshot.inbox.filter(i => !i.read)

  if (snapshot.status === 'error') {
    return (
      <div className={css.page}>
        <p role="alert" className={css.error}>{t('error')} {snapshot.error}</p>
        <Button onClick={() => { void client.start() }}>{t('retry')}</Button>
      </div>
    )
  }
  if (snapshot.status !== 'ready' && snapshot.workspaces.length === 0) return <div className={css.page}><p>{t('loading')}</p></div>
  if (snapshot.workspaces.length === 0) return <div className={css.page}><p>{t('workspace.none')}</p></div>

  const card = (issue: Issue) => (
    <li
      key={issue.id}
      className={css.card}
      draggable
      data-testid="issue-card"
      onDragStart={() => { setDragId(issue.id) }}
      onDragEnd={() => { setDragId(null) }}
    >
      <button type="button" className={css.cardButton} onClick={() => { setSelectedId(issue.id) }} aria-current={selectedId === issue.id}>
        <span className={css.muted}>{issueKey(snapshot, issue)}</span>
        <span className={css.cardTitle}>{issue.title}</span>
        <span className={css.row}>
          {issue.priority === 'none' ? null : <span className={css.badge}>{t(`priority.${issue.priority}`)}</span>}
          <span className={css.muted}>{assigneeLabel(dir, issue.assignee, t)}</span>
          {snapshot.runs.some(r => 'issueId' in r.trigger && r.trigger.issueId === issue.id && (r.status === 'running' || r.status === 'queued'))
            ? <span className={css.wake}>●</span>
            : null}
        </span>
      </button>
    </li>
  )

  return (
    <div className={css.page}>
      <header className={css.toolbar}>
        <WorkspaceSwitcher useTeam={useTeam} client={client} t={t} />
        <h1 className={css.title}>{t('title')}</h1>
        <div role="group" aria-label={t('view.label')} className={css.toggle}>
          {(['board', 'list'] as const).map(v => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => { setView(v) }}>{t(`view.${v}`)}</button>
          ))}
        </div>
        <input className={css.filter} aria-label={t('filter.placeholder')} placeholder={t('filter.placeholder')} value={filter}
          onChange={(e) => { setFilter(e.target.value) }} />
        <label className={css.row}>
          <input type="checkbox" checked={mine} onChange={(e) => { setMine(e.target.checked) }} /> {t('filter.mine')}
        </label>
        <span className={css.spacer} />
        <span className={css.muted} aria-live="polite">{snapshot.live ? t('live') : t('offline')}</span>
        <Button variant="primary" size="sm" onClick={() => { setCreating('todo') }}>{t('new.action')}</Button>
      </header>

      {unread.length === 0
        ? null
        : (
          <section className={css.inbox} aria-label={t('inbox.title')}>
            <strong>{t('inbox.title')}</strong>
            <ul className={css.plain}>
              {unread.slice(0, 5).map(item => (
                <li key={item.id}>
                  <button type="button" className={css.link} onClick={() => { if (item.issueId !== null) setSelectedId(item.issueId) }}>
                    {item.summary}
                  </button>{' '}
                  <span className={css.muted}>{relativeTime(item.at)}</span>
                </li>
              ))}
            </ul>
            <Button size="sm" onClick={() => { void client.markInbox(unread.map(i => i.id), { read: true }) }}>{t('inbox.markRead')}</Button>
          </section>
        )}

      {creating === null
        ? null
        : <NewIssueForm useTeam={useTeam} client={client} t={t} status={creating}
          onDone={(issue) => {
            setCreating(null)
            if (issue !== null) setSelectedId(issue.id)
          }} />}

      <div className={css.body}>
        {view === 'board'
          ? (
            <div className={css.columns}>
              {STATUSES.map((status) => {
                const column = issues.filter(i => i.status === status)
                return (
                  <section
                    key={status}
                    className={css.column}
                    aria-label={t(`status.${status}`)}
                    onDragOver={(e) => { e.preventDefault() }}
                    onDrop={() => {
                      const moving = issues.find(i => i.id === dragId)
                      if (moving !== undefined && moving.status !== status) void client.updateIssue(moving.id, { status })
                      setDragId(null)
                    }}
                  >
                    <header className={css.row}>
                      <strong>{t(`status.${status}`)}</strong>
                      <span className={css.muted}>{column.length}</span>
                      <span className={css.spacer} />
                      <Button size="sm" aria-label={`${t('new.action')}: ${t(`status.${status}`)}`} onClick={() => { setCreating(status) }}>+</Button>
                    </header>
                    {column.length === 0 ? <p className={css.muted}>{t('column.empty')}</p> : <ul className={css.plain}>{column.map(card)}</ul>}
                  </section>
                )
              })}
            </div>
          )
          : (
            <table className={css.table}>
              <thead>
                <tr>
                  <th>{t('list.key')}</th>
                  <th>{t('list.issueTitle')}</th>
                  <th>{t('list.status')}</th>
                  <th>{t('list.priority')}</th>
                  <th>{t('list.assignee')}</th>
                  <th>{t('list.updated')}</th>
                </tr>
              </thead>
              <tbody>
                {issues.length === 0
                  ? <tr><td colSpan={6}>{t('list.empty')}</td></tr>
                  : issues.map(issue => (
                    <tr key={issue.id} aria-selected={selectedId === issue.id}>
                      <td>{issueKey(snapshot, issue)}</td>
                      <td><button type="button" className={css.link} onClick={() => { setSelectedId(issue.id) }}>{issue.title}</button></td>
                      <td>{t(`status.${issue.status}`)}</td>
                      <td>{t(`priority.${issue.priority}`)}</td>
                      <td>{assigneeLabel(dir, issue.assignee, t)}</td>
                      <td>{relativeTime(issue.updatedAt)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        {selected === undefined
          ? null
          : (
            <IssueDetail key={selected.id} issue={selected} useTeam={useTeam} client={client} t={t}
              onClose={() => { setSelectedId(null) }} />
          )}
      </div>
    </div>
  )
}
