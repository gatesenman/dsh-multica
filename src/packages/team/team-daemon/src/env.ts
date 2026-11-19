/** `RUN_ENV` injection for one claimed run. */
import { RUN_ENV, type RunAssignment } from '@deepseek-ai/dsh-team-contracts'

/**
 * Build the environment variables every backend process receives for a run.
 * @param assignment - the claimed run's self-contained assignment.
 * @returns `RUN_ENV` names mapped to this run's values.
 */
export function runEnv(assignment: RunAssignment): Record<string, string> {
  return {
    [RUN_ENV.token]: assignment.runToken,
    [RUN_ENV.runId]: assignment.run.id,
    [RUN_ENV.agentId]: assignment.agent.id,
    [RUN_ENV.workspaceId]: assignment.run.workspaceId,
    [RUN_ENV.serverUrl]: assignment.serverUrl,
  }
}
