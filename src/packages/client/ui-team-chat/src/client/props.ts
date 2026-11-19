/** Injected face shared by the chat page components. */
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { TeamClient, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export interface ChatInjected {
  readonly hooks: { readonly team: HostObservable<TeamSnapshot> }
  readonly client: TeamClient
}

export type ChatProps = InjectFace<ChatInjected> & PropsLocale<'team.chat'>
export type T = TranslateNS<'team.chat'>

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
