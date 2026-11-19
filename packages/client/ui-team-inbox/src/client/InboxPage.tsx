/** Full inbox main panel: items merged per issue, unread/all/archived views, reason and text filters, read and archive actions. */
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { InboxReason } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { groupInbox, REASONS, relativeTime, type InboxGroup } from './format.ts'
import type { InboxProps } from './props.ts'
import css from './Inbox.module.css'

export type InboxPageProps = PropsRuntime<'main'> & InboxProps

type View = 'unread' | 'all' | 'archived'

function GroupRow({ group, view, prefix, client, t, openIssue }: Pick<InboxProps, 'client' | 't' | 'openIssue'> & {
  readonly group: InboxGroup
  readonly view: View
  readonly prefix: string
}) {
  const [open, setOpen] = useState(false)
  const ids = group.items.map(i => i.id)
  const issueId = group.issueId
  let heading: string
  if (issueId === null) heading = t('group.noIssue')
  else if (group.issue === undefined) heading = t('group.deleted')
  else heading = `${prefix}-${group.issue.number} ${group.issue.title}`
  return (
    <li className={css.group} data-testid="inbox-group" data-unread={group.unread > 0} aria-label={heading}>
      <div className={css.row}>
        {group.unread > 0 ? <span className={css.dot} aria-label={t('group.unread', { n: group.unread })}>●</span> : null}
        {issueId === null || group.issue === undefined
          ? <strong>{heading}</strong>
          : (
            <button type="button" className={css.link} onClick={() => {
              if (group.unread > 0) void client.markInbox(ids, { read: true })
              openIssue(issueId)
            }}>
              <strong>{heading}</strong>
            </button>
          )}
        <span className={css.spacer} />
        <span className={css.muted}>{relativeTime(group.latest.at)}</span>
      </div>
      <div className={css.row}>
        {group.reasons.map(r => <span key={r} className={css.badge}>{t(`reason.${r}`)}</span>)}
        <span>{group.latest.summary}</span>
        {group.items.length > 1 ? <span className={css.muted}>{t('group.updates', { n: group.items.length })}</span> : null}
      </div>
      <div className={css.row}>
        {issueId === null || group.issue === undefined
          ? null
          : <Button size="sm" onClick={() => {
            if (group.unread > 0) void client.markInbox(ids, { read: true })
            openIssue(issueId)
          }}>{t('open')}</Button>}
        {group.unread > 0
          ? <Button size="sm" onClick={() => { void client.markInbox(ids, { read: true }) }}>{t('markRead')}</Button>
          : <Button size="sm" onClick={() => { void client.markInbox(ids, { read: false }) }}>{t('markUnread')}</Button>}
        {view === 'archived'
          ? <Button size="sm" onClick={() => { void client.markInbox(ids, { archived: false }) }}>{t('unarchive')}</Button>
          : <Button size="sm" onClick={() => { void client.markInbox(ids, { archived: true, read: true }) }}>{t('archive')}</Button>}
        {group.items.length > 1
          ? <Button size="sm" aria-expanded={open} onClick={() => { setOpen(!open) }}>{open ? t('details.hide') : t('details.show')}</Button>
          : null}
      </div>
      {open
        ? (
          <ul className={css.items}>
            {group.items.map(item => (
              <li key={item.id}>
                <span className={css.badge}>{t(`reason.${item.reason}`)}</span> {item.summary}{' '}
                <span className={css.muted}>{relativeTime(item.at)}</span>
              </li>
            ))}
          </ul>
        )
        : null}
    </li>
  )
}

export function InboxPage(props: InboxPageProps) {
  const { useTeam, client, t, openIssue } = props
  const status = useTeam(s => s.status)
  const error = useTeam(s => s.error)
  const live = useTeam(s => s.live)
  const inbox = useTeam(s => s.inbox)
  const archived = useTeam(s => s.archivedInbox)
  const issues = useTeam(s => s.issues)
  const prefix = useTeam(s => s.workspaces.find(w => w.id === s.workspaceId)?.issuePrefix ?? 'ISS')
  const workspaceId = useTeam(s => s.workspaceId)
  const [view, setView] = useState<View>('unread')
  const [reason, setReason] = useState<InboxReason | null>(null)
  const [text, setText] = useState('')

  useEffect(() => {
    if (view === 'archived' && archived === null && workspaceId !== null) void client.loadArchivedInbox()
  }, [view, archived, workspaceId, client])

  const source = view === 'archived' ? archived ?? [] : inbox
  const groups = useMemo(() => groupInbox(source, issues, { unreadOnly: view === 'unread', reason, text }), [source, issues, view, reason, text])
  const unread = inbox.filter(i => !i.read)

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
        <div role="tablist" aria-label={t('view.label')} className={css.tabs}>
          {(['unread', 'all', 'archived'] as const).map(v => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => { setView(v) }}>
              {t(`view.${v}`)}{v === 'unread' && unread.length > 0 ? ` (${unread.length})` : ''}
            </button>
          ))}
        </div>
        <select aria-label={t('filter.reason')} value={reason ?? ''}
          onChange={(e) => { setReason(e.target.value === '' ? null : e.target.value as InboxReason) }}>
          <option value="">{t('filter.anyReason')}</option>
          {REASONS.map(r => <option key={r} value={r}>{t(`reason.${r}`)}</option>)}
        </select>
        <input aria-label={t('filter.text')} placeholder={t('filter.text')} value={text} onChange={(e) => { setText(e.target.value) }} />
        <span className={css.spacer} />
        <span className={css.muted} aria-live="polite">{live ? t('live') : t('offline')}</span>
        <Button size="sm" disabled={unread.length === 0} onClick={() => { void client.markInbox(unread.map(i => i.id), { read: true }) }}>
          {t('markAllRead')}
        </Button>
      </header>
      {status === 'loading' || status === 'idle' ? <p className={css.muted}>{t('loading')}</p> : null}
      <div role="tabpanel" className={css.body}>
        {groups.length === 0
          ? <p className={css.muted}>{t(`empty.${view}`)}</p>
          : (
            <ul className={css.groups}>
              {groups.map(group => (
                <GroupRow key={group.key} group={group} view={view} prefix={prefix} client={client} t={t} openIssue={openIssue} />
              ))}
            </ul>
          )}
      </div>
    </div>
  )
}
