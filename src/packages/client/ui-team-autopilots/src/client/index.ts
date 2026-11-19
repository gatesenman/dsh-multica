/**
 * Team autopilots: registers the `team-autopilots` main panel (autopilot
 * list, create/edit with cron schedules and webhooks, run history, deliveries
 * and replay) and its sidebar entry over `ctx.teamClient`. Opening an issue an
 * autopilot run created focuses it on the board panel.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-team-client/client'
import { AutopilotsIcon } from './AutopilotsIcon.tsx'
import { AutopilotsPage } from './AutopilotsPage.tsx'
import { en, NS, zh, type AutopilotsKey } from './locales.ts'
import type { AutopilotsInjected } from './props.ts'

export const PANEL_ID = 'team-autopilots' as MainPanelId
const BOARD_PANEL_ID = 'team-board' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Team autopilots copy. */
    'team.autopilots': AutopilotsKey
  }
}

export const inject = ['slots', 'locale', 'layout', 'teamClient']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-team-autopilots: dictionaries')
  const t = ctx.locale.bind(NS)
  const openIssue = (issueId: string): void => {
    ctx.teamClient.focusIssue(issueId)
    try {
      ctx.layout.selectPanel(BOARD_PANEL_ID)
    } catch {
      // The board panel is not mounted in this composition; the focus still applies once it is.
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: (): AutopilotsInjected => ({ hooks: { team: ctx.teamClient.state }, client: ctx.teamClient, openIssue }),
  }, AutopilotsPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 23,
    locale: NS,
    label: () => t('panel'),
  }, AutopilotsIcon))
}
