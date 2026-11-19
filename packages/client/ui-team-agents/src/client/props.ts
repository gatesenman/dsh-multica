/** Injected face shared by the agents page components. */
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { TeamClient, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export interface AgentsInjected {
  readonly hooks: { readonly team: HostObservable<TeamSnapshot> }
  readonly client: TeamClient
}

export type AgentsProps = InjectFace<AgentsInjected> & PropsLocale<'team.agents'>
export type T = TranslateNS<'team.agents'>

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
