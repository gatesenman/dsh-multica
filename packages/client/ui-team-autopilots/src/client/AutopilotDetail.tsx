/**
 * One autopilot: status (with the auto-pause reason), run now / pause / resume /
 * archive, its triggers with next scheduled fires and webhook URLs (revealed
 * once after create or rotate), the signing secret, run history, and webhook
 * deliveries with replay.
 */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Autopilot, AutopilotTrigger } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { formatInstant, localZone } from './format.ts'
import { message, type AutopilotsProps, type T } from './props.ts'
import css from './Autopilots.module.css'

export interface AutopilotDetailProps extends Pick<AutopilotsProps, 'useTeam' | 'client' | 't' | 'openIssue'> {
  readonly autopilot: Autopilot
  /** Clear webhook URL tokens known to this page session (create / rotate), by trigger id. */
  readonly tokens: Readonly<Record<string, string>>
  readonly onToken: (triggerId: string, token: string) => void
  readonly onEdit: () => void
}

export function AutopilotDetail({ useTeam, client, t, openIssue, autopilot, tokens, onToken, onEdit }: AutopilotDetailProps) {
  const agents = useTeam(s => s.agents)
  const squads = useTeam(s => s.squads)
  const projects = useTeam(s => s.projects)
  const runs = useTeam(s => s.autopilotRuns[autopilot.id])
  const deliveries = useTeam(s => s.autopilotDeliveries[autopilot.id])
  const nextRuns = useTeam(s => s.autopilotNextRuns[autopilot.id])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const zone = localZone()

  useEffect(() => {
    client.loadAutopilot(autopilot.id).catch((err: unknown) => { setError(message(err)) })
  }, [client, autopilot.id])

  const act = (work: () => Promise<unknown>, done?: string) => {
    setError(null)
    setNotice(null)
    work().then(() => { if (done !== undefined) setNotice(done) }).catch((err: unknown) => { setError(message(err)) })
  }

  const assignee = autopilot.assignee.kind === 'agent'
    ? agents.find(a => a.id === (autopilot.assignee as { agentId: string }).agentId)?.name
    : autopilot.assignee.kind === 'squad'
      ? squads.find(s => s.id === (autopilot.assignee as { squadId: string }).squadId)?.name
      : undefined
  const project = projects.find(p => p.id === autopilot.projectId)
  const archived = autopilot.status === 'archived'

  return (
    <section className={css.detail} aria-label={autopilot.name}>
      <div className={css.row}>
        <h2>{autopilot.name}</h2>
        <span className={css.badge} data-testid="autopilot-status">{t(`status.${autopilot.status}`)}</span>
        <span className={css.spacer} />
        <Button size="sm" variant="primary" disabled={archived} onClick={() => { act(() => client.runAutopilot(autopilot.id)) }}>{t('action.run')}</Button>
        {autopilot.status === 'active'
          ? <Button size="sm" onClick={() => { act(() => client.updateAutopilot(autopilot.id, { status: 'paused' })) }}>{t('action.pause')}</Button>
          : null}
        {autopilot.status === 'paused'
          ? <Button size="sm" onClick={() => { act(() => client.updateAutopilot(autopilot.id, { status: 'active' })) }}>{t('action.resume')}</Button>
          : null}
        {archived ? null : <Button size="sm" onClick={onEdit}>{t('edit')}</Button>}
        {archived || confirmArchive ? null : <Button size="sm" onClick={() => { setConfirmArchive(true) }}>{t('action.archive')}</Button>}
      </div>
      {confirmArchive && !archived
        ? (
          <div className={`${css.row} ${css.warning}`} role="alertdialog" aria-label={t('action.archive.confirm')}>
            <span>{t('action.archive.confirm')}</span>
            <Button size="sm" variant="primary" onClick={() => {
              setConfirmArchive(false)
              act(() => client.archiveAutopilot(autopilot.id))
            }}>{t('confirm')}</Button>
            <Button size="sm" onClick={() => { setConfirmArchive(false) }}>{t('cancel')}</Button>
          </div>
        )
        : null}
      {autopilot.status === 'paused'
        ? (
          <p className={css.warning} role="status">
            {autopilot.pausedReason === null ? t('paused.manual') : t('paused.auto', { reason: autopilot.pausedReason })}
          </p>
        )
        : null}
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      {notice === null ? null : <p role="status" className={css.muted}>{notice}</p>}
      <dl className={css.grid}>
        <div><dt className={css.muted}>{t('field.assignee')}</dt><dd>{assignee ?? t('assignee.unknown')}</dd></div>
        <div><dt className={css.muted}>{t('field.mode')}</dt><dd>{t(`mode.${autopilot.mode}`)}</dd></div>
        <div><dt className={css.muted}>{t('field.project')}</dt><dd>{project?.name ?? t('field.project.none')}</dd></div>
      </dl>
      {autopilot.runbook === '' ? null : <p className={css.description}>{autopilot.runbook}</p>}

      <div>
        <h3>{t('triggers')}</h3>
        {autopilot.triggers.length === 0 ? <p className={css.muted}>{t('triggers.none')}</p> : null}
        <ul className={css.plain}>
          {autopilot.triggers.map(trigger => (
            <li key={trigger.id} className={css.trigger} data-testid="trigger" aria-label={t(`trigger.${trigger.kind}`)}>
              {trigger.kind === 'schedule'
                ? (
                  <>
                    <span className={css.row}>
                      <strong>{t('trigger.schedule')}</strong>
                      <code className={css.mono}>{trigger.cron}</code>
                      <span className={css.muted}>{trigger.timeZone}</span>
                      {trigger.enabled ? null : <span className={css.badge}>{t('status.paused')}</span>}
                    </span>
                    <span className={css.muted}>
                      {nextRuns?.[trigger.id] == null
                        ? t('nextRun.none')
                        : t('nextRun', { at: formatInstant(nextRuns[trigger.id] ?? '', trigger.timeZone) })}
                    </span>
                  </>
                )
                : (
                  <WebhookTrigger client={client} t={t} autopilot={autopilot} trigger={trigger} token={tokens[trigger.id]}
                    onToken={onToken} onError={setError} />
                )}
            </li>
          ))}
        </ul>
      </div>

      <div>
        <h3>{t('runs')}</h3>
        {runs === undefined || runs.length === 0
          ? <p className={css.muted}>{runs === undefined ? t('loading') : t('runs.empty')}</p>
          : (
            <table className={css.table} aria-label={t('runs')}>
              <thead><tr><th>{t('runs.at')}</th><th>{t('runs.source')}</th><th>{t('runs.status')}</th><th>{t('runs.result')}</th></tr></thead>
              <tbody>
                {runs.map(run => (
                  <tr key={run.id} data-testid="autopilot-run">
                    <td>{formatInstant(run.at, zone)}</td>
                    <td>{t(`source.${run.source}`)}</td>
                    <td>{run.status}{run.reason === null ? '' : ` — ${run.reason}`}</td>
                    <td>
                      {run.issueId === null
                        ? null
                        : <button type="button" className={css.link} onClick={() => { openIssue(run.issueId ?? '') }}>{t('runs.openIssue')}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>

      {autopilot.triggers.some(tr => tr.kind === 'webhook')
        ? (
          <div>
            <h3>{t('deliveries')}</h3>
            {deliveries === undefined || deliveries.length === 0
              ? <p className={css.muted}>{deliveries === undefined ? t('loading') : t('deliveries.empty')}</p>
              : (
                <table className={css.table} aria-label={t('deliveries')}>
                  <thead>
                    <tr><th>{t('runs.at')}</th><th>{t('deliveries.event')}</th><th>{t('deliveries.response')}</th><th>{t('deliveries.payload')}</th><th /></tr>
                  </thead>
                  <tbody>
                    {deliveries.map(delivery => (
                      <tr key={delivery.id} data-testid="delivery">
                        <td>{formatInstant(delivery.receivedAt, zone)}</td>
                        <td>{delivery.event}</td>
                        <td>{delivery.response}</td>
                        <td>
                          <details>
                            <summary>{t('deliveries.payload')}</summary>
                            <pre className={css.mono}>{JSON.stringify(delivery.payload, null, 2)}</pre>
                          </details>
                        </td>
                        <td>
                          <Button size="sm" disabled={archived}
                            onClick={() => { act(() => client.replayDelivery(autopilot.id, delivery.id), t('deliveries.replayed')) }}>
                            {t('deliveries.replay')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          </div>
        )
        : null}
    </section>
  )
}

interface WebhookTriggerProps {
  readonly client: AutopilotsProps['client']
  readonly t: T
  readonly autopilot: Autopilot
  readonly trigger: Extract<AutopilotTrigger, { kind: 'webhook' }>
  readonly token: string | undefined
  readonly onToken: (triggerId: string, token: string) => void
  readonly onError: (error: string | null) => void
}

/** A webhook trigger: URL (clear only right after create/rotate), rotate with confirmation, filters, signing secret. */
function WebhookTrigger({ client, t, autopilot, trigger, token, onToken, onError }: WebhookTriggerProps) {
  const [confirmRotate, setConfirmRotate] = useState(false)
  const [secret, setSecret] = useState('')
  const url = token === undefined ? null : client.autopilotWebhookUrl(token)
  const archived = autopilot.status === 'archived'

  const rotate = () => {
    setConfirmRotate(false)
    onError(null)
    client.rotateAutopilotWebhook(autopilot.id, trigger.id)
      .then((next) => { onToken(trigger.id, next) })
      .catch((err: unknown) => { onError(message(err)) })
  }
  const saveSecret = (value: string | null) => {
    onError(null)
    client.setAutopilotSigningSecret(autopilot.id, trigger.id, value)
      .then(() => { setSecret('') })
      .catch((err: unknown) => { onError(message(err)) })
  }

  return (
    <>
      <span className={css.row}>
        <strong>{t('trigger.webhook')}</strong>
        {trigger.enabled ? null : <span className={css.badge}>{t('status.paused')}</span>}
        <span className={css.muted}>
          {trigger.filters.length === 0
            ? t('webhook.filters.all')
            : trigger.filters.map(f => (f.actions.length === 0 ? f.event : `${f.event} (${f.actions.join(', ')})`)).join('; ')}
        </span>
      </span>
      <span className={css.muted}>{t('webhook.url')}</span>
      {url === null
        ? <span className={css.muted}>{t('webhook.url.hidden', { hint: trigger.tokenHint })}</span>
        : (
          <span className={css.row}>
            <code className={css.mono} data-testid="webhook-url">{url}</code>
            <Button size="sm" onClick={() => { void navigator.clipboard?.writeText(url).catch(() => {}) }}>{t('webhook.copy')}</Button>
            <span className={css.muted}>{t('webhook.url.once')}</span>
          </span>
        )}
      {confirmRotate
        ? (
          <span className={`${css.row} ${css.warning}`} role="alertdialog" aria-label={t('webhook.rotate.confirm')}>
            {t('webhook.rotate.confirm')}
            <Button size="sm" variant="primary" onClick={rotate}>{t('confirm')}</Button>
            <Button size="sm" onClick={() => { setConfirmRotate(false) }}>{t('cancel')}</Button>
          </span>
        )
        : <span><Button size="sm" disabled={archived} onClick={() => { setConfirmRotate(true) }}>{t('webhook.rotate')}</Button></span>}
      <span className={css.muted}>{trigger.signingSecretRef === null ? t('webhook.signing.unset') : t('webhook.signing.set')}</span>
      <span className={css.row}>
        <label className={css.row}>{t('webhook.signing')}
          <input type="password" autoComplete="off" value={secret} minLength={8} onChange={(e) => { setSecret(e.target.value) }} />
        </label>
        <Button size="sm" disabled={archived || secret.length < 8} onClick={() => { saveSecret(secret) }}>{t('webhook.signing.save')}</Button>
        {trigger.signingSecretRef === null
          ? null
          : <Button size="sm" disabled={archived} onClick={() => { saveSecret(null) }}>{t('webhook.signing.clear')}</Button>}
      </span>
    </>
  )
}
