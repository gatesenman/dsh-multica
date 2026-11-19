/** Injected face shared by the settings page components. */
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { TeamClient, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export interface SettingsInjected {
  readonly hooks: { readonly team: HostObservable<TeamSnapshot> }
  readonly client: TeamClient
}

export type SettingsProps = InjectFace<SettingsInjected> & PropsLocale<'team.settings'>
export type T = TranslateNS<'team.settings'>

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
