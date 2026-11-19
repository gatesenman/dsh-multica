/**
 * Team board: registers the `team-board` main panel (workspace switcher,
 * kanban and list views, inbox, issue detail) and its sidebar entry. All data
 * comes from `ctx.teamClient`; the page keeps only view state.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-team-client/client'
import { BoardIcon } from './BoardIcon.tsx'
import { BoardPage } from './BoardPage.tsx'
import { en, NS, zh, type BoardKey } from './locales.ts'
import type { BoardInjected } from './props.ts'

export const PANEL_ID = 'team-board' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Team board, issue detail, and inbox copy. */
    'team.board': BoardKey
  }
}

export const inject = ['slots', 'locale', 'teamClient']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-team-board: dictionaries')
  const t = ctx.locale.bind(NS)
  const injected = (): BoardInjected => ({ hooks: { team: ctx.teamClient.state }, client: ctx.teamClient })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: injected,
  }, BoardPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 20,
    locale: NS,
    label: () => t('panel'),
  }, BoardIcon))
}
