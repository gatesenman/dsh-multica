/** Pure runtime availability rule shared by the registry sweep and reads. */
import type { RuntimeAvailability } from '@deepseek-ai/dsh-team-contracts'

/** Timing knobs; defaults are `RUNTIME_TIMING` from the contracts. */
export interface AvailabilityTiming {
  readonly heartbeatIntervalMs: number
  readonly offlineAfterMs: number
}

/**
 * Derive availability from the last heartbeat. A runtime is `online` while its
 * daemon heartbeats within two intervals (one missed beat is tolerated),
 * `unstable` until `offlineAfterMs` elapses, then `offline`. A deregistered or
 * never-seen machine is `offline`.
 * @param lastHeartbeatMs - epoch ms of the last heartbeat or registration; undefined when unknown.
 * @param now - current epoch ms.
 * @param timing - heartbeat and offline thresholds.
 */
export function availabilityAt(
  lastHeartbeatMs: number | undefined,
  now: number,
  timing: AvailabilityTiming,
): RuntimeAvailability {
  if (lastHeartbeatMs === undefined) return 'offline'
  const age = now - lastHeartbeatMs
  if (age <= timing.heartbeatIntervalMs * 2) return 'online'
  if (age < timing.offlineAfterMs) return 'unstable'
  return 'offline'
}
