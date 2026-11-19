/**
 * Team agents: registers the `team-agents` main panel (agents with Access and
 * model picker, squads, skills, runtimes) and its sidebar entry over
 * `ctx.teamClient`.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-team-client/client'
import { AgentsIcon } from './AgentsIcon.tsx'
import { AgentsPage } from './AgentsPage.tsx'
import { en, NS, zh, type AgentsKey } from './locales.ts'
import type { AgentsInjected } from './props.ts'

export const PANEL_ID = 'team-agents' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Team agents, squads, skills, and runtimes copy. */
    'team.agents': AgentsKey
  }
}

export const inject = ['slots', 'locale', 'teamClient']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-team-agents: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: (): AgentsInjected => ({ hooks: { team: ctx.teamClient.state }, client: ctx.teamClient }),
  }, AgentsPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 21,
    locale: NS,
    label: () => t('panel'),
  }, AgentsIcon))
}
