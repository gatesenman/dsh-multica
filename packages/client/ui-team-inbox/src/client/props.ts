/** Injected face shared by the inbox page components. */
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { TeamClient, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export interface InboxInjected {
  readonly hooks: { readonly team: HostObservable<TeamSnapshot> }
  readonly client: TeamClient
  /** Focus an issue on the board and switch to the board panel. */
  readonly openIssue: (issueId: string) => void
}

export type InboxProps = InjectFace<InboxInjected> & PropsLocale<'team.inbox'>
export type T = TranslateNS<'team.inbox'>
