/** Team settings main panel: Members, Code integrations, and Channels tabs. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { ChannelsTab } from './ChannelsTab.tsx'
import { MembersTab } from './MembersTab.tsx'
import type { SettingsProps } from './props.ts'
import { VcsTab } from './VcsTab.tsx'
import css from './Settings.module.css'

export type SettingsPageProps = PropsRuntime<'main'> & SettingsProps

const TABS = ['members', 'vcs', 'channels'] as const
type Tab = (typeof TABS)[number]

export function SettingsPage(props: SettingsPageProps) {
  const { useTeam, client, t } = props
  const status = useTeam(s => s.status)
  const error = useTeam(s => s.error)
  const live = useTeam(s => s.live)
  const me = useTeam(s => s.me)
  const myRole = useTeam(s => s.members.find(m => m.userId === me?.userId)?.role)
  const [tab, setTab] = useState<Tab>('members')
  const shared = { ...props, myRole }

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
        {myRole === undefined ? null : <span className={css.badge}>{t(`role.${myRole}`)}</span>}
        <span className={css.spacer} />
        <span className={css.muted} aria-live="polite">{live ? t('live') : t('offline')}</span>
      </header>
      {status === 'loading' || status === 'idle' ? <p className={css.muted}>{t('loading')}</p> : null}
      <div className={css.tabs} role="tablist" aria-label={t('panel')}>
        {TABS.map(key => (
          <button key={key} type="button" role="tab" className={css.tab} aria-selected={tab === key} onClick={() => { setTab(key) }}>
            {t(`tab.${key}`)}
          </button>
        ))}
      </div>
      {tab === 'members' ? <MembersTab {...shared} /> : null}
      {tab === 'vcs' ? <VcsTab {...shared} /> : null}
      {tab === 'channels' ? <ChannelsTab {...shared} /> : null}
    </div>
  )
}
