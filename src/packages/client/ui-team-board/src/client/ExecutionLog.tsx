/** Runs of one issue, each expandable into its live transcript. */
import { useState } from 'react'
import { Button, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Run, RunEvent } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { agentName, relativeTime } from './format.ts'
import type { BoardProps } from './props.ts'
import css from './Board.module.css'

const ACTIVE = new Set<Run['status']>(['deferred', 'queued', 'dispatched', 'waiting_local_directory', 'running'])

function dot(status: Run['status']): StateDotState {
  if (status === 'completed') return 'done'
  if (status === 'failed') return 'error'
  if (ACTIVE.has(status)) return 'ongoing'
  return 'idle'
}

function eventLine(event: RunEvent): string {
  switch (event.type) {
    case 'status': return `· ${event.status}`
    case 'assistant-text': return event.text
    case 'reasoning': return `💭 ${event.text}`
    case 'tool-call': return `→ ${event.name}(${JSON.stringify(event.input)})`
    case 'tool-result': return `${event.ok ? '✓' : '✗'} ${event.output}`
    case 'error': return `! ${event.message}`
    case 'usage': return `Σ ${event.usage.inputTokens} in / ${event.usage.outputTokens} out`
  }
}

export function RunRow({ run, useTeam, client, t }: Pick<BoardProps, 'useTeam' | 'client' | 't'> & { readonly run: Run }) {
  const [open, setOpen] = useState(false)
  const events = useTeam(s => s.runEvents[run.id])
  const agents = useTeam(s => s.agents)
  const squads = useTeam(s => s.squads)
  const members = useTeam(s => s.members)
  const toggle = () => {
    if (!open && events === undefined) void client.loadRunEvents(run.id)
    setOpen(!open)
  }
  return (
    <li className={css.run} data-testid="run-row" data-status={run.status}>
      <div className={css.row}>
        <StateDot state={dot(run.status)} />
        <strong>{agentName({ agents, squads, members }, run.agentId)}</strong>
        <span>{run.status}</span>
        {run.attempt > 1 ? <span className={css.muted}>{t('run.attempt', { n: run.attempt })}</span> : null}
        <span className={css.muted}>{relativeTime(run.createdAt)}</span>
        <span className={css.spacer} />
        {ACTIVE.has(run.status) ? <Button size="sm" onClick={() => { void client.cancelRun(run.id) }}>{t('run.cancel')}</Button> : null}
        {run.status === 'failed' || run.status === 'cancelled'
          ? <Button size="sm" onClick={() => { void client.retryRun(run.id) }}>{t('run.retry')}</Button>
          : null}
        <Button size="sm" aria-expanded={open} onClick={toggle}>{open ? t('run.hide') : t('run.transcript')}</Button>
      </div>
      {run.failureReason === null ? null : <p className={css.error}>{run.failureReason}{run.failureMessage === null ? '' : `: ${run.failureMessage}`}</p>}
      {run.resultSummary === null ? null : <p>{run.resultSummary}</p>}
      {open
        ? (
          <pre className={css.transcript} aria-live="polite">
            {events === undefined || events.length === 0 ? t('run.empty') : events.map(eventLine).join('\n')}
          </pre>
        )
        : null}
    </li>
  )
}
