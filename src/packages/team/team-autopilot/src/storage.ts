/** Durable autopilot state: definitions, run history, webhook deliveries, schedule cursors. */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import {
  Autopilot, AutopilotId, AutopilotRun, AutopilotTriggerId, WebhookDelivery,
} from '@deepseek-ai/dsh-team-contracts'
import type { AutopilotRunId, WebhookDeliveryId } from '@deepseek-ai/dsh-team-contracts'

/** Next committed fire instant of one schedule trigger, with the rule it was computed from. */
export const ScheduleCursor = z.object({
  autopilotId: AutopilotId,
  triggerId: AutopilotTriggerId,
  cron: z.string(),
  timeZone: z.string(),
  nextAt: z.iso.datetime().nullable(),
})
export type ScheduleCursor = z.infer<typeof ScheduleCursor>

/** Storage unit `team_autopilot` (storage unit names allow `[a-z0-9_]` only). */
export const autopilotDomain = defineDomain({
  name: 'team_autopilot',
  version: 1,
  tables: {
    autopilots: domainTable<AutopilotId, Autopilot>(Autopilot),
    runs: domainTable<AutopilotRunId, AutopilotRun>(AutopilotRun),
    deliveries: domainTable<WebhookDeliveryId, WebhookDelivery>(WebhookDelivery),
    /** Keyed by `${autopilotId}/${triggerId}`. */
    cursors: domainTable<string, ScheduleCursor>(ScheduleCursor),
  },
})
