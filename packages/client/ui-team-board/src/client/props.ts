/** Injected face shared by the board components. */
import type { InjectFace, HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { TeamClient, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export interface BoardInjected {
  readonly hooks: { readonly team: HostObservable<TeamSnapshot> }
  readonly client: TeamClient
}

export type BoardProps = InjectFace<BoardInjected> & PropsLocale<'team.board'>
