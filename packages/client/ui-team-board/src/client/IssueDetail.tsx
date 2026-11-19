/** Issue detail: properties, description, pull request cards, execution log, and the activity timeline with the composer. */
import { useEffect, useMemo } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ActivityEntry, Comment, Issue, PullRequest } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { AssigneeSelect } from './AssigneeSelect.tsx'
import { Composer } from './Composer.tsx'
import { RunRow } from './ExecutionLog.tsx'
import { actorLabel, issueKey, PRIORITIES, relativeTime, STATUSES, type T } from './format.ts'
import type { BoardProps } from './props.ts'
import css from './Board.module.css'

export interface IssueDetailProps extends Pick<BoardProps, 'useTeam' | 'client' | 't'> {
  readonly issue: Issue
  readonly onClose: () => void
}

function PrCard({ pr, t }: { readonly pr: PullRequest; readonly t: T }) {
  return (
    <li className={css.pr} data-state={pr.state}>
      <a href={pr.url} target="_blank" rel="noreferrer">{pr.repo}#{pr.number} {pr.title}</a>
      <div className={css.row}>
        <span className={css.badge}>{pr.state}</span>
        <span className={css.muted}>{pr.branch}</span>
        <span className={css.muted}>{t('pr.ci', { state: pr.ci })}</span>
        {pr.additions === null ? null : <span className={css.add}>+{pr.additions}</span>}
        {pr.deletions === null ? null : <span className={css.del}>−{pr.deletions}</span>}
      </div>
    </li>
  )
}

type TimelineItem =
  | { readonly kind: 'comment'; readonly at: string; readonly comment: Comment }
  | { readonly kind: 'activity'; readonly at: string; readonly entry: ActivityEntry }

/** Comment bodies keep mention links readable: `[@Name](mention://…)` renders as `@Name`. */
function readable(body: string): string {
  return body.replace(/\[([^\]\n]+)\]\(mention:\/\/[^)]*\)/g, '$1')
}

export function IssueDetail({ issue, onClose, useTeam, client, t }: IssueDetailProps) {
  const snapshot = useTeam(s => s)
  const detail = snapshot.issueDetails[issue.id]
  useEffect(() => { void client.loadIssue(issue.id) }, [client, issue.id])
  const dir = { agents: snapshot.agents, squads: snapshot.squads, members: snapshot.members }
  const projects = snapshot.projects.filter(p => p.status !== 'cancelled' || p.id === issue.projectId)

  const timeline = useMemo<readonly TimelineItem[]>(() => {
    if (detail === undefined) return []
    return [
      ...detail.comments.map(comment => ({ kind: 'comment' as const, at: comment.createdAt, comment })),
      ...detail.activity.map(entry => ({ kind: 'activity' as const, at: entry.at, entry })),
    ].sort((a, b) => a.at.localeCompare(b.at))
  }, [detail])

  const runs = detail?.runs ?? snapshot.runs.filter(r => 'issueId' in r.trigger && r.trigger.issueId === issue.id)
  const update = (patch: Parameters<typeof client.updateIssue>[1]) => { void client.updateIssue(issue.id, patch) }

  return (
    <aside className={css.detail} aria-label={issueKey(snapshot, issue)}>
      <header className={css.row}>
        <span className={css.muted}>{issueKey(snapshot, issue)}</span>
        <span className={css.spacer} />
        <Button size="sm" onClick={() => { void client.rerun(issue.id) }}>{t('detail.rerun')}</Button>
        <Button size="sm" onClick={() => { void client.deleteIssue(issue.id).then(onClose) }}>{t('detail.delete')}</Button>
        <Button size="sm" aria-label={t('detail.close')} onClick={onClose}>×</Button>
      </header>
      <h2>{issue.title}</h2>

      <section aria-label={t('detail.properties')} className={css.properties}>
        <label>{t('list.status')}
          <select value={issue.status} onChange={(e) => { update({ status: e.target.value as Issue['status'] }) }}>
            {STATUSES.map(s => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
          </select>
        </label>
        <label>{t('list.priority')}
          <select value={issue.priority} onChange={(e) => { update({ priority: e.target.value as Issue['priority'] }) }}>
            {PRIORITIES.map(p => <option key={p} value={p}>{t(`priority.${p}`)}</option>)}
          </select>
        </label>
        <label>{t('list.assignee')}
          <AssigneeSelect dir={dir} value={issue.assignee} onChange={(assignee) => { update({ assignee }) }} label={t('list.assignee')} t={t} />
        </label>
        <label>{t('list.project')}
          <select value={issue.projectId ?? ''} onChange={(e) => { update({ projectId: e.target.value === '' ? null : e.target.value as never }) }}>
            <option value="">{t('project.none')}</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </section>

      <section>
        <h3>{t('detail.description')}</h3>
        <p className={css.description}>{issue.description === '' ? t('detail.noDescription') : issue.description}</p>
      </section>

      {detail !== undefined && detail.pullRequests.length > 0
        ? (
          <section>
            <h3>{t('detail.pullRequests')}</h3>
            <ul className={css.plain}>{detail.pullRequests.map(pr => <PrCard key={pr.id} pr={pr} t={t} />)}</ul>
          </section>
        )
        : null}

      <section>
        <h3>{t('detail.runs')}</h3>
        {runs.length === 0
          ? <p className={css.muted}>{t('detail.noRuns')}</p>
          : <ul className={css.plain}>{runs.map(run => <RunRow key={run.id} run={run} useTeam={useTeam} client={client} t={t} />)}</ul>}
      </section>

      <section>
        <h3>{t('detail.activity')}</h3>
        {detail?.error == null ? null : <p role="alert" className={css.error}>{detail.error}</p>}
        <ol className={css.timeline}>
          {timeline.map(item => (item.kind === 'comment'
            ? (
              <li key={item.comment.id} className={css.comment}>
                <div className={css.row}>
                  <strong>{actorLabel(dir, item.comment.author, t)}</strong>
                  <span className={css.muted}>{relativeTime(item.at)}</span>
                </div>
                <p>{readable(item.comment.body)}</p>
              </li>
            )
            : (
              <li key={item.entry.id} className={css.activity}>
                <span>{actorLabel(dir, item.entry.actor, t)}</span>{' '}
                <span>{item.entry.kind === 'created' ? t('activity.created') : t('activity.generic', { kind: item.entry.kind })}</span>{' '}
                <span className={css.muted}>{relativeTime(item.at)}</span>
              </li>
            )))}
        </ol>
        <Composer issueId={issue.id} useTeam={useTeam} client={client} t={t} />
      </section>
    </aside>
  )
}
