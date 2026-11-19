/**
 * Runtimes and the host⇄daemon protocol.
 *
 * A runtime = one machine + one backend (agent CLI or dsh itself). A daemon on a
 * machine registers one runtime per detected backend per workspace, heartbeats,
 * claims runs, streams events, and reports completion. The host never executes
 * commands on a runtime machine.
 *
 * Transport: WebSocket at `TEAM_API_ROUTES.daemonSocket` carrying newline-free
 * JSON frames `{ id?, method, params }` / `{ id, result | error }` (JSON-RPC 2.0
 * shape without the `jsonrpc` field). HTTP polling fallback uses the same method
 * names as `POST /api/team/daemon/<method>`.
 */
import { z } from 'zod'
import { AgentDefinition, Skill } from './agents.ts'
import { AgentProviderKind } from './agents.ts'
import { Run, RunEvent, RunFailureReason, RunUsage } from './runs.ts'
import { MachineId, RunId, RuntimeId, UserId, WorkspaceId } from './ids.ts'

export const RuntimeAvailability = z.enum(['online', 'offline', 'unstable'])
export type RuntimeAvailability = z.infer<typeof RuntimeAvailability>

export const Runtime = z.object({
  id: RuntimeId,
  workspaceId: WorkspaceId,
  ownerId: UserId,
  machineId: MachineId,
  machineLabel: z.string().max(256),
  provider: AgentProviderKind,
  /** Custom runtime profile name, when the backend was registered from one. */
  profileName: z.string().nullable().default(null),
  cliVersion: z.string().nullable().default(null),
  /** Private runtimes accept agents of their owner only. */
  visibility: z.enum(['private', 'public']).default('private'),
  availability: RuntimeAvailability,
  lastHeartbeatAt: z.iso.datetime().nullable(),
  maxConcurrentRuns: z.number().int().min(1).default(20),
  /** Models the backend advertised at registration (for the agent model picker). */
  models: z.array(z.string()).default([]),
})
export type Runtime = z.infer<typeof Runtime>

/** Defaults mirroring the documented behaviour of the reference product. */
export const RUNTIME_TIMING = {
  heartbeatIntervalMs: 15_000,
  offlineAfterMs: 180_000,
  dispatchedTimeoutMs: 300_000,
  reconnectGraceMs: 600_000,
} as const

/** Everything a runtime needs to execute one run without calling back for context. */
export const RunAssignment = z.object({
  run: Run,
  agent: AgentDefinition,
  skills: z.array(Skill),
  /** Fully rendered prompt sections (workspace context, project, issue, comments, squad protocol). */
  prompt: z.object({
    system: z.string(),
    user: z.string(),
  }),
  /** Short-lived token the run uses to call the team API as this agent (24h max). */
  runToken: z.string().min(16),
  serverUrl: z.url(),
  /** Workdir hint: project resource to check out or local directory to use. */
  workdir: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('fresh') }),
    z.object({ kind: z.literal('reuse'), path: z.string() }),
    z.object({ kind: z.literal('git'), url: z.string(), ref: z.string().optional() }),
    z.object({ kind: z.literal('local-directory'), path: z.string() }),
  ]),
})
export type RunAssignment = z.infer<typeof RunAssignment>

/** Environment variables injected into every backend process (integration contract). */
export const RUN_ENV = {
  token: 'DSH_TEAM_TOKEN',
  runId: 'DSH_TEAM_RUN_ID',
  agentId: 'DSH_TEAM_AGENT_ID',
  workspaceId: 'DSH_TEAM_WORKSPACE_ID',
  serverUrl: 'DSH_TEAM_SERVER_URL',
} as const

/** Daemon → host requests. */
export const DaemonRequest = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('register'),
    params: z.object({
      machineId: MachineId,
      machineLabel: z.string(),
      daemonVersion: z.string(),
      backends: z.array(z.object({
        provider: AgentProviderKind,
        cliVersion: z.string().nullable(),
        models: z.array(z.string()).default([]),
        profileName: z.string().nullable().default(null),
      })),
      workspaceIds: z.array(WorkspaceId),
      maxConcurrentRuns: z.number().int().min(1),
    }),
  }),
  z.object({ method: z.literal('heartbeat'), params: z.object({ machineId: MachineId, activeRunIds: z.array(RunId) }) }),
  z.object({ method: z.literal('claim'), params: z.object({ runtimeIds: z.array(RuntimeId), slots: z.number().int().min(1) }) }),
  z.object({ method: z.literal('run.started'), params: z.object({ runId: RunId, workdir: z.string(), backendSessionRef: z.string().nullable() }) }),
  z.object({ method: z.literal('run.waiting-directory'), params: z.object({ runId: RunId, path: z.string() }) }),
  z.object({ method: z.literal('run.events'), params: z.object({ runId: RunId, events: z.array(RunEvent) }) }),
  z.object({
    method: z.literal('run.completed'),
    params: z.object({
      runId: RunId, resultSummary: z.string().nullable(), usage: RunUsage.nullable(), backendSessionRef: z.string().nullable(),
    }),
  }),
  z.object({
    method: z.literal('run.failed'),
    params: z.object({ runId: RunId, reason: RunFailureReason, message: z.string(), backendSessionRef: z.string().nullable() }),
  }),
  z.object({ method: z.literal('deregister'), params: z.object({ machineId: MachineId }) }),
])
export type DaemonRequest = z.infer<typeof DaemonRequest>

/** Host → daemon notifications (no response expected). */
export const DaemonNotification = z.discriminatedUnion('method', [
  /** A run became claimable for one of this daemon's runtimes; the daemon should `claim`. */
  z.object({ method: z.literal('runs.available'), params: z.object({ runtimeIds: z.array(RuntimeId) }) }),
  /** Cancel a running/dispatched run. */
  z.object({ method: z.literal('run.cancel'), params: z.object({ runId: RunId }) }),
  /** Steer: deliver a follow-up message into a live run at the next step boundary. */
  z.object({ method: z.literal('run.steer'), params: z.object({ runId: RunId, text: z.string() }) }),
])
export type DaemonNotification = z.infer<typeof DaemonNotification>

export const RegisterResult = z.object({ runtimes: z.array(Runtime) })
export type RegisterResult = z.infer<typeof RegisterResult>
export const ClaimResult = z.object({ assignments: z.array(RunAssignment) })
export type ClaimResult = z.infer<typeof ClaimResult>
