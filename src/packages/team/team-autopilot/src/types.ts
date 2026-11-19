/**
 * Types of `@deepseek-ai/dsh-team-autopilot`. The webhook answer shapes and
 * the methods this package offered beyond the Phase 1 contract are now part
 * of `@deepseek-ai/dsh-team-contracts` (v2); they are re-exported here for
 * existing imports.
 */
import type { TeamAutopilotService } from '@deepseek-ai/dsh-team-contracts'

export type {
  AutopilotWebhookAnswer, AutopilotWebhookResult, AutopilotWebhookStatus, WebhookHeaders,
} from '@deepseek-ai/dsh-team-contracts'

/**
 * @deprecated Merged into `TeamAutopilotService` (contracts v2); kept as an alias for existing imports.
 */
export type TeamAutopilotServiceExtension = TeamAutopilotService
