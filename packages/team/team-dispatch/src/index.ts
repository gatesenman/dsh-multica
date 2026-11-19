/**
 * Trigger routing (assignment, mention, reply, squad leader), agent chat,
 * prompt rendering, and write-back: provides `ctx.teamDispatch` and
 * `ctx.teamChat`. A function plugin that mounts both services.
 * @module @deepseek-ai/dsh-team-dispatch
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import { TeamChat } from './chat.ts'
import { TeamDispatcherService } from './dispatcher.ts'

export { TeamChat } from './chat.ts'
export type { TeamChatServiceExt } from './chat.ts'
export { TeamDispatcherService, actorOf, principalOf } from './dispatcher.ts'
export type { DispatcherConfig, TriggerPreview } from './dispatcher.ts'
export { planCommentTriggers } from './triggers.ts'
export type { PlannableComment, PlannedTrigger, TriggerLookups, TriggerVia } from './triggers.ts'
export { renderChatPrompt, renderIssuePrompt, renderSquadProtocol, renderSystemPrompt, PROMPT_LIMITS } from './prompt.ts'
export { teamChatDomain, teamDispatchDomain } from './spec.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

export const name = 'team-dispatch'

export const inject: string[] = []

export interface Config {
  /** Base URL agents use to reach the team API (`DSH_TEAM_SERVER_URL` in every run). */
  serverUrl?: string
}

export const Config: z<Config> = z.object({
  serverUrl: z.string().default('http://127.0.0.1:4096'),
})

/**
 * Mount the chat service and the dispatcher (which consumes the chat service).
 * @param ctx - Plugin context.
 * @param config - Validated config.
 */
export function apply(ctx: Context, config: Config = {}): void {
  ctx.plugin(TeamChat)
  ctx.plugin(TeamDispatcherService, config.serverUrl === undefined ? {} : { serverUrl: config.serverUrl })
}
