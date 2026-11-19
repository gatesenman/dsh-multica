/**
 * Autopilots for the dsh team plane (`ctx.teamAutopilots`): recurring
 * (cron + IANA zone) or event-driven (signed, idempotent webhook) agent work
 * that either files an issue (`create_issue`) or enqueues a run (`run_only`).
 * @module @deepseek-ai/dsh-team-autopilot
 */
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import { TeamAutopilotServiceImpl } from './service.ts'

export type * from './types.ts'
export { autopilotDomain, ScheduleCursor } from './storage.ts'
export { MAX_PREVIEW_RUNS, nextCronRun, normalizeCron, previewCronRuns } from './cron.ts'
export {
  EVENT_HEADERS, IDEMPOTENCY_HEADERS, filtersMatch, generateWebhookToken, hashWebhookToken, idempotencyKey, inferEvent,
  verifyHmacSha256, webhookTokenHint,
} from './webhook.ts'
export {
  AUTO_PAUSE_FAILURE_RATIO, AUTO_PAUSE_MIN_RUNS, AUTO_PAUSE_WINDOW_MS, MAX_DELIVERIES_PER_AUTOPILOT, MAX_RUNS_PER_AUTOPILOT,
  TeamAutopilotServiceImpl,
} from './service.ts'
export type { Config } from './service.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

export default TeamAutopilotServiceImpl
