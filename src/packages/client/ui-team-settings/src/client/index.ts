/**
 * Team settings: registers the `team-settings` main panel (members and roles,
 * Git host code integrations, IM channel installations and bindings) and its
 * sidebar entry over `ctx.teamClient`.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-team-client/client'
import { SettingsIcon } from './SettingsIcon.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { en, NS, zh, type SettingsKey } from './locales.ts'
import type { SettingsInjected } from './props.ts'

export const PANEL_ID = 'team-settings' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Team settings copy. */
    'team.settings': SettingsKey
  }
}

export const inject = ['slots', 'locale', 'teamClient']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-team-settings: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: (): SettingsInjected => ({ hooks: { team: ctx.teamClient.state }, client: ctx.teamClient }),
  }, SettingsPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 29,
    locale: NS,
    label: () => t('panel'),
  }, SettingsIcon))
}
