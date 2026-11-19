/** Autopilots: recurring or event-driven agent work. */
import { z } from 'zod'
import { Assignee } from './board.ts'
import { AutopilotId, AutopilotRunId, AutopilotTriggerId, IssueId, ProjectId, RunId, UserId, WebhookDeliveryId, WorkspaceId } from './ids.ts'

export const AutopilotTrigger = z.discriminatedUnion('kind', [
  z.object({
    id: AutopilotTriggerId,
    kind: z.literal('schedule'),
    /** Standard 5-field cron (no seconds). */
    cron: z.string().min(9),
    /** IANA time zone, e.g. `Asia/Shanghai`. */
    timeZone: z.string().min(1),
    enabled: z.boolean().default(true),
  }),
  z.object({
    id: AutopilotTriggerId,
    kind: z.literal('webhook'),
    /** SHA-256 of the URL token; the clear token is shown once on create/rotate. */
    tokenHash: z.string().min(16),
    tokenHint: z.string().max(8),
    /** Optional HMAC secret credential reference (GitHub-style signature). */
    signingSecretRef: z.string().nullable().default(null),
    /** Empty = accept all. A row matches when event equals and (actions empty or includes action). */
    filters: z.array(z.object({ event: z.string().min(1), actions: z.array(z.string()).default([]) })).default([]),
    enabled: z.boolean().default(true),
  }),
])
export type AutopilotTrigger = z.infer<typeof AutopilotTrigger>

/**
 * Client-supplied trigger: the id is optional (the service mints one) and a
 * webhook trigger carries no token material — the service mints the URL token
 * (returned once) and the HMAC secret is set through `setSigningSecret`.
 * A full stored `AutopilotTrigger` is also a valid draft (existing ids keep their token).
 */
export const AutopilotTriggerDraft = z.discriminatedUnion('kind', [
  z.object({
    id: AutopilotTriggerId.optional(),
    kind: z.literal('schedule'),
    cron: z.string().min(9),
    timeZone: z.string().min(1),
    enabled: z.boolean().default(true),
  }),
  z.object({
    id: AutopilotTriggerId.optional(),
    kind: z.literal('webhook'),
    filters: z.array(z.object({ event: z.string().min(1), actions: z.array(z.string()).default([]) })).default([]),
    enabled: z.boolean().default(true),
  }),
])
export type AutopilotTriggerDraft = z.input<typeof AutopilotTriggerDraft>

export const Autopilot = z.object({
  id: AutopilotId,
  workspaceId: WorkspaceId,
  name: z.string().min(1).max(256),
  runbook: z.string().max(64_000),
  /** Agent or squad only. */
  assignee: Assignee,
  projectId: ProjectId.nullable().default(null),
  mode: z.enum(['create_issue', 'run_only']),
  subscriberIds: z.array(UserId).default([]),
  collaboratorIds: z.array(UserId).default([]),
  triggers: z.array(AutopilotTrigger),
  status: z.enum(['active', 'paused', 'archived']).default('active'),
  pausedReason: z.string().nullable().default(null),
  createdBy: UserId,
  createdAt: z.iso.datetime(),
})
export type Autopilot = z.infer<typeof Autopilot>

export const AutopilotRun = z.object({
  id: AutopilotRunId,
  autopilotId: AutopilotId,
  triggerId: AutopilotTriggerId.nullable(),
  source: z.enum(['schedule', 'webhook', 'manual', 'replay']),
  status: z.enum(['accepted', 'skipped', 'ignored', 'completed', 'failed']),
  reason: z.string().nullable().default(null),
  issueId: IssueId.nullable().default(null),
  runId: RunId.nullable().default(null),
  at: z.iso.datetime(),
})
export type AutopilotRun = z.infer<typeof AutopilotRun>

export const WebhookDelivery = z.object({
  id: WebhookDeliveryId,
  autopilotId: AutopilotId,
  triggerId: AutopilotTriggerId,
  idempotencyKey: z.string().nullable(),
  event: z.string(),
  payload: z.unknown(),
  response: z.enum(['accepted', 'skipped', 'ignored', 'duplicate', 'rejected']),
  autopilotRunId: AutopilotRunId.nullable(),
  receivedAt: z.iso.datetime(),
})
export type WebhookDelivery = z.infer<typeof WebhookDelivery>

/** Max webhook body, bytes. */
export const AUTOPILOT_WEBHOOK_MAX_BYTES = 256 * 1024

/** The four outcomes a webhook sender receives with HTTP 200. */
export type AutopilotWebhookStatus = 'accepted' | 'skipped' | 'ignored' | 'duplicate'

/** JSON body of every HTTP 200 autopilot webhook answer. */
export interface AutopilotWebhookAnswer {
  readonly status: AutopilotWebhookStatus
  /** Delivery record id; for `duplicate`, the id of the first delivery with that key. */
  readonly deliveryId: WebhookDeliveryId
  readonly autopilotRunId: string | null
  /** Machine-readable reason for `skipped` / `ignored` / `duplicate`. */
  readonly reason: string | null
  /** Inferred event and action, echoed so senders can debug filters. */
  readonly event: string
  readonly action: string | null
}

/** Transport-neutral autopilot webhook result: an HTTP status and its JSON body. */
export type AutopilotWebhookResult =
  | { readonly httpStatus: 200; readonly body: AutopilotWebhookAnswer }
  | {
    readonly httpStatus: 400 | 401 | 404 | 405 | 413 | 503
    readonly body: { readonly error: { readonly code: string; readonly message: string } }
  }

/** Header bag as seen by webhook ingress (lower-case keys). */
export type WebhookHeaders = Readonly<Record<string, string | readonly string[] | undefined>>
