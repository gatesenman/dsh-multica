/**
 * Team inbox: registers the `team-inbox` main panel (inbox items merged per
 * issue, read/archive, filters) and its sidebar entry over `ctx.teamClient`.
 * Opening an item focuses its issue on the board panel.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-team-client/client'
import { InboxIcon } from './InboxIcon.tsx'
import { InboxPage } from './InboxPage.tsx'
import { en, NS, zh, type InboxKey } from './locales.ts'
import type { InboxInjected } from './props.ts'

export const PANEL_ID = 'team-inbox' as MainPanelId
const BOARD_PANEL_ID = 'team-board' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Team inbox copy. */
    'team.inbox': InboxKey
  }
}

export const inject = ['slots', 'locale', 'layout', 'teamClient']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-team-inbox: dictionaries')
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
    inject: (): InboxInjected => ({ hooks: { team: ctx.teamClient.state }, client: ctx.teamClient, openIssue }),
  }, InboxPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 19,
    locale: NS,
    label: () => t('panel'),
  }, InboxIcon))
}
