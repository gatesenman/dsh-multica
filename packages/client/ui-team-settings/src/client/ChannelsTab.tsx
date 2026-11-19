/**
 * IM channels: link your own IM account with a binding code, install a bot
 * bound to an agent (per-provider settings and secrets), switch the agent,
 * enable/disable, uninstall, list an installation's member bindings (all rows
 * for owners/admins, your own otherwise) with unbind, and (owner/admin) bind
 * an IM account to a member.
 */
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ChannelInstallation, ChannelProviderKind } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { CHANNEL_FIELDS, channelFields, formatAt } from './format.ts'
import type { TabProps } from './MembersTab.tsx'
import type { SettingsKey } from './locales.ts'
import { message } from './props.ts'
import css from './Settings.module.css'

const fieldLabel = (key: string) => `field.${key}` as SettingsKey

export function ChannelsTab({ useTeam, client, t, myRole }: TabProps) {
  const channels = useTeam(s => s.channels)
  const providers = useTeam(s => s.channelProviders)
  const agents = useTeam(s => s.agents).filter(a => !a.archived)
  const kinds = (providers.length === 0 ? Object.keys(CHANNEL_FIELDS) : providers) as ChannelProviderKind[]
  const [provider, setProvider] = useState<ChannelProviderKind>(kinds[0] ?? 'slack')
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '')
  const [values, setValues] = useState<Readonly<Record<string, string>>>({})
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const manage = myRole === 'owner' || myRole === 'admin'
  const fields = channelFields(provider)
  const complete = agentId !== '' && fields.every(f => f.optional === true || (values[f.key] ?? '').trim() !== '')

  const act = (work: () => Promise<unknown>) => {
    setError(null)
    setNotice(null)
    work().then((done) => { if (typeof done === 'string') setNotice(done) }).catch((err: unknown) => { setError(message(err)) })
  }
  const redeem = (event: FormEvent) => {
    event.preventDefault()
    if (code.trim() === '') return
    act(async () => {
      const bound = await client.redeemBindingCode(code.trim())
      setCode('')
      await client.loadChannelBindings(bound.installationId).catch(() => undefined)
      return t('channels.redeem.done', { external: bound.externalUserId })
    })
  }
  const install = (event: FormEvent) => {
    event.preventDefault()
    if (!complete) return
    const settings: Record<string, string> = {}
    const secrets: Record<string, string> = {}
    for (const field of fields) {
      const value = (values[field.key] ?? '').trim()
      if (value !== '') (field.kind === 'secret' ? secrets : settings)[field.key] = value
    }
    act(async () => {
      await client.installChannel({ provider, agentId, settings, secrets })
      setValues({})
    })
  }

  return (
    <div className={css.panel} role="tabpanel" aria-label={t('tab.channels')}>
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      {notice === null ? null : <p role="status" className={css.muted}>{notice}</p>}
      <form className={`${css.card} ${css.row}`} onSubmit={redeem} aria-label={t('channels.redeem')}>
        <h2>{t('channels.redeem')}</h2>
        <span className={css.muted}>{t('channels.redeem.hint')}</span>
        <label className={css.row}>{t('channels.redeem.code')}
          <input className={css.mono} value={code} placeholder="ABCD-EFGH" onChange={(e) => { setCode(e.target.value) }} />
        </label>
        <Button type="submit" size="sm" variant="primary" disabled={code.trim() === ''}>{t('channels.redeem.submit')}</Button>
      </form>
      <section className={css.card} aria-label={t('channels.installations')}>
        <h2>{t('channels.installations')}</h2>
        {manage ? null : <p className={css.muted}>{t('adminOnly')}</p>}
        {channels.length === 0 ? <p className={css.muted}>{t('channels.empty')}</p> : null}
        <ul className={css.plain}>
          {channels.map(c => (
            <InstallationCard key={c.id} useTeam={useTeam} client={client} t={t} installation={c} manage={manage} act={act} />
          ))}
        </ul>
      </section>
      {manage
        ? (
          <form className={`${css.card} ${css.editor}`} onSubmit={install} aria-label={t('channels.install')}>
            <h2>{t('channels.install')}</h2>
            <label>{t('channels.provider')}
              <select value={provider} onChange={(e) => {
                setProvider(e.target.value as ChannelProviderKind)
                setValues({})
              }}>
                {kinds.map(k => <option key={k} value={k}>{t(`provider.${k}`)}</option>)}
              </select>
            </label>
            <label>{t('channels.agent')}
              <select value={agentId} required onChange={(e) => { setAgentId(e.target.value) }}>
                <option value="" disabled>—</option>
                {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            {fields.map(field => (
              <label key={field.key}>
                <span>{t(fieldLabel(field.key))} {field.optional === true ? <span className={css.muted}>{t('channels.optional')}</span> : null}</span>
                <input type={field.kind === 'secret' ? 'password' : 'text'} autoComplete="off" required={field.optional !== true}
                  value={values[field.key] ?? ''} onChange={(e) => { setValues(v => ({ ...v, [field.key]: e.target.value })) }} />
              </label>
            ))}
            <span><Button type="submit" size="sm" variant="primary" disabled={!complete}>{t('channels.install.submit')}</Button></span>
          </form>
        )
        : null}
    </div>
  )
}

interface InstallationCardProps extends Pick<TabProps, 'useTeam' | 'client' | 't'> {
  readonly installation: ChannelInstallation
  readonly manage: boolean
  readonly act: (work: () => Promise<unknown>) => void
}

function InstallationCard({ useTeam, client, t, installation, manage, act }: InstallationCardProps) {
  const agents = useTeam(s => s.agents)
  const members = useTeam(s => s.members)
  const me = useTeam(s => s.me?.userId ?? null)
  const bindings = useTeam(s => s.channelBindings[installation.id])
  const [external, setExternal] = useState('')
  const [userId, setUserId] = useState(members[0]?.userId ?? '')
  const [confirmUninstall, setConfirmUninstall] = useState(false)
  const agentName = (id: string) => agents.find(a => a.id === id)?.name ?? id
  const agent = agentName(installation.agentId)
  const label = `${t(`provider.${installation.provider}`)} · ${agent}`
  const memberName = (id: string) => members.find(m => m.userId === id)?.user?.displayName ?? id
  const choices = agents.filter(a => !a.archived || a.id === installation.agentId)

  useEffect(() => {
    client.loadChannelBindings(installation.id).catch(() => undefined)
  }, [client, installation.id])

  const bind = (event: FormEvent) => {
    event.preventDefault()
    const id = external.trim()
    if (id === '' || userId === '') return
    const name = memberName(userId)
    act(async () => {
      await client.bindChannelUser(installation.id, id, userId)
      setExternal('')
      return t('channels.bound', { external: id, name })
    })
  }
  const unbind = (id: string) => {
    act(async () => {
      await client.unbindChannelUser(installation.id, id)
      return t('channels.unbound', { external: id })
    })
  }
  const switchAgent = (next: string) => {
    if (next === installation.agentId) return
    act(async () => {
      const updated = await client.setChannelAgent(installation.id, next)
      return t('channels.agent.changed', { agent: agentName(updated.agentId) })
    })
  }
  const bindingsLabel = manage ? t('channels.bindings') : t('channels.bindings.mine')

  return (
    <li className={css.card} data-testid="channel-installation" aria-label={label}>
      <div className={css.row}>
        <strong>{t(`provider.${installation.provider}`)}</strong>
        {manage
          ? (
            <label className={css.row}>{t('channels.agent.change')}
              <select value={installation.agentId} onChange={(e) => { switchAgent(e.target.value) }}>
                {choices.map(a => <option key={a.id} value={a.id} disabled={a.archived}>{a.name}</option>)}
              </select>
            </label>
          )
          : <span className={css.badge}>{agent}</span>}
        <span className={css.muted}>{Object.entries(installation.settings).map(([k, v]) => `${k}=${v}`).join(' · ')}</span>
        <span className={css.spacer} />
        <label className={css.row}>
          <input type="checkbox" checked={installation.enabled} disabled={!manage}
            onChange={(e) => { act(() => client.setChannelEnabled(installation.id, e.target.checked)) }} />
          {t('channels.enabled')}
        </label>
        {manage && !confirmUninstall ? <Button size="sm" onClick={() => { setConfirmUninstall(true) }}>{t('channels.uninstall')}</Button> : null}
      </div>
      {confirmUninstall
        ? (
          <div className={`${css.row} ${css.warning}`} role="alertdialog" aria-label={t('channels.uninstall.confirm')}>
            {t('channels.uninstall.confirm')}
            <Button size="sm" variant="primary" onClick={() => { act(() => client.uninstallChannel(installation.id)) }}>{t('confirm')}</Button>
            <Button size="sm" onClick={() => { setConfirmUninstall(false) }}>{t('cancel')}</Button>
          </div>
        )
        : null}
      <section aria-label={bindingsLabel}>
        <span className={css.muted}>{bindingsLabel}</span>
        {bindings !== undefined && bindings.length === 0 ? <p className={css.muted}>{t('channels.bindings.empty')}</p> : null}
        <ul className={css.plain}>
          {(bindings ?? []).map(b => (
            <li key={b.externalUserId} className={css.row} data-testid="channel-binding" aria-label={b.externalUserId}>
              <span className={css.mono}>{t('channels.bindings.row', { external: b.externalUserId, name: memberName(b.userId) })}</span>
              <span className={css.muted}>{t('channels.bindings.since', { at: formatAt(b.boundAt) })}</span>
              {manage || b.userId === me
                ? <Button size="sm" onClick={() => { unbind(b.externalUserId) }}>{t('channels.unbind.submit')}</Button>
                : null}
            </li>
          ))}
        </ul>
      </section>
      {manage
        ? (
          <form className={css.row} onSubmit={bind} aria-label={t('channels.bind')}>
            <span className={css.muted}>{t('channels.bind')}</span>
            <label className={css.row}>{t('channels.bind.external')}
              <input className={css.mono} value={external} onChange={(e) => { setExternal(e.target.value) }} />
            </label>
            <label className={css.row}>{t('channels.bind.member')}
              <select value={userId} onChange={(e) => { setUserId(e.target.value) }}>
                {members.map(m => <option key={m.userId} value={m.userId}>{m.user?.displayName ?? m.userId}</option>)}
              </select>
            </label>
            <Button type="submit" size="sm" disabled={external.trim() === '' || userId === ''}>{t('channels.bind.submit')}</Button>
          </form>
        )
        : null}
    </li>
  )
}
