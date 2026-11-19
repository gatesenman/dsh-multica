/**
 * Code integrations: connect a Git host with a token (the webhook URL and secret
 * are shown once), per-connection automation settings, webhook URL reveal,
 * webhook secret rotation (the new secret is shown once), the connection's
 * repositories, and disconnect.
 */
import { useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { VcsConnection, VcsProviderKind } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { FALLBACK_VCS_PROVIDERS, formatAt, MERGED_STATUSES, VCS_DEFAULT_BASE, VCS_TOGGLES } from './format.ts'
import type { TabProps } from './MembersTab.tsx'
import { message } from './props.ts'
import css from './Settings.module.css'

export function VcsTab({ useTeam, client, t, myRole }: TabProps) {
  const connections = useTeam(s => s.vcsConnections)
  const providers = useTeam(s => s.vcsProviders)
  const kinds = providers.length === 0 ? FALLBACK_VCS_PROVIDERS : providers
  const [provider, setProvider] = useState<VcsProviderKind>(kinds[0] ?? 'github')
  const [baseUrl, setBaseUrl] = useState(VCS_DEFAULT_BASE[kinds[0] ?? 'github'] ?? '')
  const [token, setToken] = useState('')
  const [connected, setConnected] = useState<{ webhookUrl: string; webhookSecret: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const manage = myRole === 'owner' || myRole === 'admin'

  const connect = (event: FormEvent) => {
    event.preventDefault()
    if (busy || baseUrl.trim() === '' || token === '') return
    setBusy(true)
    setError(null)
    client.connectVcs({ provider, baseUrl: baseUrl.trim(), token })
      .then((result) => {
        setToken('')
        setConnected({ webhookUrl: result.webhookUrl, webhookSecret: result.webhookSecret })
      })
      .catch((err: unknown) => { setError(message(err)) })
      .finally(() => { setBusy(false) })
  }

  return (
    <div className={css.panel} role="tabpanel" aria-label={t('tab.vcs')}>
      {manage ? null : <p className={css.muted}>{t('adminOnly')}</p>}
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      {connected === null
        ? null
        : (
          <section className={`${css.card} ${css.warning}`} aria-label={t('vcs.connected')}>
            <p>{t('vcs.connected')}</p>
            <span className={css.muted}>{t('vcs.webhookUrl')}</span>
            <code className={css.mono} data-testid="vcs-webhook-url">{connected.webhookUrl}</code>
            <span className={css.muted}>{t('vcs.webhookSecret')}</span>
            <code className={css.mono} data-testid="vcs-webhook-secret">{connected.webhookSecret}</code>
            <span><Button size="sm" onClick={() => { setConnected(null) }}>{t('done')}</Button></span>
          </section>
        )}
      <section className={css.card} aria-label={t('vcs.connections')}>
        <h2>{t('vcs.connections')}</h2>
        {connections.length === 0 ? <p className={css.muted}>{t('vcs.empty')}</p> : null}
        <ul className={css.plain}>
          {connections.map(c => (
            <ConnectionCard key={c.id} useTeam={useTeam} client={client} t={t} connection={c} manage={manage} onError={setError} />
          ))}
        </ul>
      </section>
      {manage
        ? (
          <form className={`${css.card} ${css.editor}`} onSubmit={connect} aria-label={t('vcs.connect')}>
            <h2>{t('vcs.connect')}</h2>
            <label>{t('vcs.provider')}
              <select value={provider} onChange={(e) => {
                const next = e.target.value as VcsProviderKind
                setProvider(next)
                setBaseUrl(VCS_DEFAULT_BASE[next] ?? '')
              }}>
                {kinds.map(k => <option key={k} value={k}>{t(`provider.${k}`)}</option>)}
              </select>
            </label>
            <label>{t('vcs.baseUrl')}
              <input type="url" required value={baseUrl} placeholder="https://git.example.com/api/v1" onChange={(e) => { setBaseUrl(e.target.value) }} />
            </label>
            <label>{t('vcs.token')}
              <input type="password" autoComplete="off" required value={token} onChange={(e) => { setToken(e.target.value) }} />
              <span className={css.muted}>{t('vcs.token.hint')}</span>
            </label>
            <span>
              <Button type="submit" size="sm" variant="primary" disabled={busy || baseUrl.trim() === '' || token === ''}>{t('vcs.connect.submit')}</Button>
            </span>
          </form>
        )
        : null}
    </div>
  )
}

interface ConnectionCardProps extends Pick<TabProps, 'useTeam' | 'client' | 't'> {
  readonly connection: VcsConnection
  readonly manage: boolean
  readonly onError: (error: string | null) => void
}

function ConnectionCard({ useTeam, client, t, connection, manage, onError }: ConnectionCardProps) {
  const repos = useTeam(s => s.vcsRepositories[connection.id])
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [confirmRotate, setConfirmRotate] = useState(false)
  const [rotated, setRotated] = useState<{ webhookUrl: string; webhookSecret: string } | null>(null)
  const act = (work: () => Promise<unknown>) => {
    onError(null)
    work().catch((err: unknown) => { onError(message(err)) })
  }
  const rotate = () => {
    setConfirmRotate(false)
    act(async () => { setRotated(await client.rotateVcsWebhookSecret(connection.id)) })
  }
  const label = `${t(`provider.${connection.provider}`)} · ${connection.baseUrl}`

  return (
    <li className={css.card} data-testid="vcs-connection" aria-label={label}>
      <div className={css.row}>
        <strong>{t(`provider.${connection.provider}`)}</strong>
        <span className={css.mono}>{connection.baseUrl}</span>
        <span className={css.spacer} />
        {manage && !confirmDisconnect ? <Button size="sm" onClick={() => { setConfirmDisconnect(true) }}>{t('vcs.disconnect')}</Button> : null}
      </div>
      {confirmDisconnect
        ? (
          <div className={`${css.row} ${css.warning}`} role="alertdialog" aria-label={t('vcs.disconnect.confirm')}>
            {t('vcs.disconnect.confirm')}
            <Button size="sm" variant="primary" onClick={() => { act(() => client.disconnectVcs(connection.id)) }}>{t('confirm')}</Button>
            <Button size="sm" onClick={() => { setConfirmDisconnect(false) }}>{t('cancel')}</Button>
          </div>
        )
        : null}
      <div className={css.row}>
        {webhookUrl === null
          ? (
            <Button size="sm" onClick={() => { act(async () => { setWebhookUrl(await client.vcsWebhookUrl(connection.id)) }) }}>
              {t('vcs.webhook.show')}
            </Button>
          )
          : <code className={css.mono} data-testid="vcs-webhook-url">{webhookUrl}</code>}
        {manage && !confirmRotate && rotated === null
          ? <Button size="sm" onClick={() => { setConfirmRotate(true) }}>{t('vcs.webhook.rotate')}</Button>
          : null}
      </div>
      {confirmRotate
        ? (
          <div className={`${css.row} ${css.warning}`} role="alertdialog" aria-label={t('vcs.webhook.rotate.confirm')}>
            {t('vcs.webhook.rotate.confirm')}
            <Button size="sm" variant="primary" onClick={rotate}>{t('confirm')}</Button>
            <Button size="sm" onClick={() => { setConfirmRotate(false) }}>{t('cancel')}</Button>
          </div>
        )
        : null}
      {rotated === null
        ? null
        : (
          <section className={`${css.card} ${css.warning}`} aria-label={t('vcs.webhook.rotated')}>
            <p>{t('vcs.webhook.rotated')}</p>
            <span className={css.muted}>{t('vcs.webhookUrl')}</span>
            <code className={css.mono} data-testid="vcs-rotated-url">{rotated.webhookUrl}</code>
            <span className={css.muted}>{t('vcs.webhookSecret')}</span>
            <code className={css.mono} data-testid="vcs-rotated-secret">{rotated.webhookSecret}</code>
            <span><Button size="sm" onClick={() => { setRotated(null) }}>{t('done')}</Button></span>
          </section>
        )}
      <fieldset disabled={!manage}>
        {VCS_TOGGLES.map(key => (
          <label key={key} className={css.row}>
            <input type="checkbox" checked={connection.settings[key]}
              onChange={(e) => { act(() => client.updateVcsSettings(connection.id, { [key]: e.target.checked })) }} />
            {t(`vcs.settings.${key}`)}
          </label>
        ))}
        <label className={css.row}>{t('vcs.settings.statusOnAllMerged')}
          <select value={connection.settings.statusOnAllMerged ?? ''}
            onChange={(e) => { act(() => client.updateVcsSettings(connection.id, { statusOnAllMerged: e.target.value === '' ? null : e.target.value })) }}>
            <option value="">{t('vcs.settings.leave')}</option>
            {MERGED_STATUSES.map(s => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
          </select>
        </label>
      </fieldset>
      <div>
        <div className={css.row}>
          <strong>{t('vcs.repos')}</strong>
          <Button size="sm" onClick={() => { act(() => client.loadVcsRepositories(connection.id)) }}>{t('vcs.repos.load')}</Button>
        </div>
        {repos === undefined
          ? null
          : repos.length === 0
            ? <p className={css.muted}>{t('vcs.repos.empty')}</p>
            : (
              <ul className={css.plain} aria-label={t('vcs.repos')}>
                {repos.map(r => (
                  <li key={r.repo} className={css.row} data-testid="vcs-repo">
                    <a className={css.mono} href={r.url} target="_blank" rel="noreferrer">{r.repo}</a>
                    <span className={css.muted}>{t('vcs.repos.count', { total: r.pullRequestCount, open: r.openPullRequestCount })}</span>
                    <span className={css.muted}>
                      {r.lastEventAt === null ? t('vcs.repos.noEvent') : t('vcs.repos.lastEvent', { at: formatAt(r.lastEventAt) })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
      </div>
    </li>
  )
}
