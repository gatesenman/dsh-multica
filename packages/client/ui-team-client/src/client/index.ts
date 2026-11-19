/**
 * Browser half of the team data service: provides `ctx.teamClient`, the
 * snapshot of the selected workspace kept live from `/api/team/v1/events`.
 * The team pages (`ui-team-*`) inject it; it renders nothing itself.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { provideTeamClient, teamApiBase } from './service.ts'

export type {
  TeamClient, IssueDraft, ProjectDraft, AutopilotDraft, AutopilotUpdate, ChannelDraft, VcsConnectResult,
} from './service.ts'
export type * from './types.ts'

export const inject: string[] = []

export function apply(ctx: ClientContext): void {
  provideTeamClient(ctx, {
    base: teamApiBase(document.baseURI),
    fetch: (input, init) => fetch(input, init),
    eventSource: url => new EventSource(url) as unknown as import('./service.ts').EventSourceLike,
    storage: window.localStorage,
  })
}
