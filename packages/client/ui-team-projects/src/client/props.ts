/** Injected face shared by the projects page components. */
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { TeamClient, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'

export interface ProjectsInjected {
  readonly hooks: { readonly team: HostObservable<TeamSnapshot> }
  readonly client: TeamClient
  /** Focus an issue on the board and switch to the board panel. */
  readonly openIssue: (issueId: string) => void
}

export type ProjectsProps = InjectFace<ProjectsInjected> & PropsLocale<'team.projects'>
export type T = TranslateNS<'team.projects'>

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
