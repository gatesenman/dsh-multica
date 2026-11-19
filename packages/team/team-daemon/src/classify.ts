/**
 * Map backend failure text (CLI stderr, provider error messages, LLM failure
 * codes) to the contract's `agent_error.*` reasons. First match wins, so the
 * specific rules come before the broad ones.
 */
import type { RunFailureReason } from '@deepseek-ai/dsh-team-contracts'

type AgentErrorReason = Extract<RunFailureReason, `agent_error.${string}`>

const RULES: ReadonlyArray<readonly [AgentErrorReason, RegExp]> = [
  ['agent_error.context_overflow', /context[ _-]?(length|window|overflow)|maximum context|too many tokens|prompt is too long|CONTEXT_OVERFLOW|CONTEXT_LENGTH/i],
  ['agent_error.provider_quota_limit', /quota|insufficient[ _](balance|funds|credit)|billing|credit balance|QUOTA/i],
  ['agent_error.provider_capacity_or_rate_limit', /rate[ _-]?limit|too many requests|\b429\b|overloaded|capacity|RATE_LIMIT/i],
  ['agent_error.provider_auth_or_access', /unauthori[sz]ed|forbidden|\b401\b|\b403\b|invalid[ _-]?api[ _-]?key|authentication|not logged in|please log ?in|login required|AUTH/i],
  ['agent_error.model_not_found_or_unavailable', /model[^\n]{0,40}(not found|does not exist|unavailable|not supported)|unknown model|MODEL_NOT_FOUND/i],
  ['agent_error.missing_config', /missing (config|configuration|api key)|no api key|not configured|environment variable [A-Z_]+ (is )?(not set|required)|MISSING_CONFIG/i],
  ['agent_error.runtime_version_unsupported', /unsupported (cli )?version|version [^\n]{0,30} (is )?not supported|please upgrade|requires version|protocol version/i],
  ['agent_error.provider_server_error', /\b50[0-4]\b|internal server error|bad gateway|service unavailable|SERVER_ERROR/i],
  ['agent_error.provider_network', /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|NETWORK/i],
  ['agent_error.agent_timeout', /timed out|timeout|TIMEOUT/i],
]

/**
 * Classify one failure description.
 * @param text - error message, stderr tail, or `code: message`.
 * @param fallback - reason when no rule matches.
 */
export function classifyAgentError(text: string, fallback: AgentErrorReason = 'agent_error.unknown'): AgentErrorReason {
  for (const [reason, pattern] of RULES) if (pattern.test(text)) return reason
  return fallback
}

/** Keep the tail of long diagnostic text within the contract's 8000-char message bound. */
export function boundMessage(text: string, max = 8000): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed === '' ? 'no diagnostic output' : trimmed
  return `…${trimmed.slice(trimmed.length - max + 1)}`
}
