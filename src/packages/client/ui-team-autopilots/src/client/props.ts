/** Injected face shared by the autopilots page components. */
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { TeamClient, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export interface AutopilotsInjected {
  readonly hooks: { readonly team: HostObservable<TeamSnapshot> }
  readonly client: TeamClient
  /** Focus an issue on the board and switch to the board panel. */
  readonly openIssue: (issueId: string) => void
}

export type AutopilotsProps = InjectFace<AutopilotsInjected> & PropsLocale<'team.autopilots'>
export type T = TranslateNS<'team.autopilots'>

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
