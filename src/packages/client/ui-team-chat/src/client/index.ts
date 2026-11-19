/**
 * Team chat: registers the `team-chat` main panel (direct multi-turn chats with
 * a workspace agent, `/clear` context boundaries, project context, and the live
 * streamed run of each reply) and its sidebar entry over `ctx.teamClient`.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-team-client/client'
import { ChatIcon } from './ChatIcon.tsx'
import { ChatPage } from './ChatPage.tsx'
import { en, NS, zh, type ChatKey } from './locales.ts'
import type { ChatInjected } from './props.ts'

export const PANEL_ID = 'team-chat' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Team chat copy. */
    'team.chat': ChatKey
  }
}

export const inject = ['slots', 'locale', 'teamClient']

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-team-chat: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: (): ChatInjected => ({ hooks: { team: ctx.teamClient.state }, client: ctx.teamClient }),
  }, ChatPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 24,
    locale: NS,
    label: () => t('panel'),
  }, ChatIcon))
}
