/** Runs: one concrete execution of an agent, queued on the host and claimed by a runtime. */
import { z } from 'zod'
import { AgentId, AutopilotRunId, ChatSessionId, CommentId, IssueId, RunId, RuntimeId, WorkspaceId } from './ids.ts'

export const RunStatus = z.enum([
  'deferred', 'queued', 'dispatched', 'waiting_local_directory', 'running', 'completed', 'failed', 'cancelled',
])
export type RunStatus = z.infer<typeof RunStatus>

export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set(['completed', 'failed', 'cancelled'])

/** Legal transitions; the run queue must reject anything else. */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  deferred: ['queued', 'cancelled'],
  queued: ['dispatched', 'failed', 'cancelled'],
  dispatched: ['waiting_local_directory', 'running', 'failed', 'cancelled'],
  waiting_local_directory: ['running', 'failed', 'cancelled'],
  running: ['completed', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
}

/** What caused a run. Exactly one context object is attached. */
export const RunTrigger = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('assignment'), issueId: IssueId }),
  z.object({ kind: z.literal('mention'), issueId: IssueId, commentIds: z.array(CommentId).min(1) }),
  z.object({ kind: z.literal('reply'), issueId: IssueId, commentIds: z.array(CommentId).min(1) }),
  z.object({ kind: z.literal('squad-leader'), issueId: IssueId, squadId: z.string().min(1), commentIds: z.array(CommentId).default([]) }),
  z.object({ kind: z.literal('chat'), chatSessionId: ChatSessionId, messageId: z.string().min(1) }),
  z.object({ kind: z.literal('autopilot'), autopilotRunId: AutopilotRunId, issueId: IssueId.nullable() }),
  z.object({ kind: z.literal('retry'), previousRunId: RunId }),
])
export type RunTrigger = z.infer<typeof RunTrigger>

/** Platform-side and backend-side failure reasons (backend ones prefixed `agent_error.`). */
export const RunFailureReason = z.enum([
  'runtime_offline', 'queued_expired', 'runtime_recovery', 'environment_prepare_failed', 'cancelled',
  'timeout', 'iteration_limit', 'agent_blocked', 'api_invalid_request',
  'agent_error.provider_auth_or_access', 'agent_error.provider_quota_limit',
  'agent_error.provider_capacity_or_rate_limit', 'agent_error.provider_server_error',
  'agent_error.provider_network', 'agent_error.model_not_found_or_unavailable',
  'agent_error.context_overflow', 'agent_error.missing_config', 'agent_error.runtime_missing_executable',
  'agent_error.runtime_version_unsupported', 'agent_error.process_failure',
  'agent_error.empty_or_unparseable_output', 'agent_error.agent_timeout', 'agent_error.unknown',
])
export type RunFailureReason = z.infer<typeof RunFailureReason>

/** Reasons the queue retries automatically (bounded by `maxAttempts`). */
export const AUTO_RETRYABLE_REASONS: ReadonlySet<RunFailureReason> = new Set([
  'runtime_offline', 'runtime_recovery', 'timeout', 'agent_error.provider_network',
])

export const RunUsage = z.object({
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  cachedInputTokens: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().nullable().default(null),
})
export type RunUsage = z.infer<typeof RunUsage>

export const Run = z.object({
  id: RunId,
  workspaceId: WorkspaceId,
  agentId: AgentId,
  trigger: RunTrigger,
  status: RunStatus,
  /** Pinned runtime (agent binding or session affinity); `null` = any eligible runtime. */
  runtimeId: RuntimeId.nullable().default(null),
  attempt: z.number().int().min(1).default(1),
  maxAttempts: z.number().int().min(1).default(2),
  failureReason: RunFailureReason.nullable().default(null),
  failureMessage: z.string().max(8000).nullable().default(null),
  /** Backend session to resume (dsh SessionId, Claude session id, Codex thread id, ...). */
  backendSessionRef: z.string().nullable().default(null),
  /** Absolute working directory used on the runtime machine (for retry/directory reuse). */
  workdir: z.string().nullable().default(null),
  notBefore: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(),
  claimedAt: z.iso.datetime().nullable().default(null),
  startedAt: z.iso.datetime().nullable().default(null),
  finishedAt: z.iso.datetime().nullable().default(null),
  usage: RunUsage.nullable().default(null),
  /** Final agent summary written back to the trigger context. */
  resultSummary: z.string().max(64_000).nullable().default(null),
})
export type Run = z.infer<typeof Run>

/** Streaming transcript events a runtime reports for one run (execution log). */
export const RunEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('status'), status: RunStatus, at: z.iso.datetime() }),
  z.object({ type: z.literal('assistant-text'), text: z.string(), at: z.iso.datetime() }),
  z.object({ type: z.literal('reasoning'), text: z.string(), at: z.iso.datetime() }),
  z.object({ type: z.literal('tool-call'), callId: z.string(), name: z.string(), input: z.unknown(), at: z.iso.datetime() }),
  z.object({ type: z.literal('tool-result'), callId: z.string(), ok: z.boolean(), output: z.string().max(65_536), at: z.iso.datetime() }),
  z.object({ type: z.literal('error'), message: z.string(), at: z.iso.datetime() }),
  z.object({ type: z.literal('usage'), usage: RunUsage, at: z.iso.datetime() }),
])
export type RunEvent = z.infer<typeof RunEvent>
