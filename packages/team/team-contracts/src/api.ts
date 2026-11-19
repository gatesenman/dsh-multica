/**
 * HTTP surface of the team plane. Paths are owned as listed; only the owner
 * registers a route on `ctx.webServer`. All JSON bodies validate with the
 * schemas in this package. Errors: `{ error: { code, message } }` with
 * `TeamError.code` → 404/403/401/409/400/503/429.
 */
export const TEAM_API_PREFIX = '/api/team'

export const TEAM_API_ROUTES = {
  // WS-F (team-api) owns the REST CRUD surface under /api/team/v1/...
  rest: `${TEAM_API_PREFIX}/v1`,
  /** Server-sent events stream of TeamEvents filtered to the principal's workspaces (WS-F). */
  events: `${TEAM_API_PREFIX}/v1/events`,
  // WS-C (team-runtime) owns the daemon endpoints.
  daemonSocket: `${TEAM_API_PREFIX}/daemon/ws`,
  daemonHttp: `${TEAM_API_PREFIX}/daemon`,
  /** HTTP-fallback long poll for host → daemon notifications: `POST { machineId, waitMs }` → `{ notifications }`. */
  daemonNotifications: `${TEAM_API_PREFIX}/daemon/notifications`,
  // WS-D owns ingress for autopilot and VCS webhooks.
  autopilotWebhook: `${TEAM_API_PREFIX}/hooks/autopilot`, // + /<token>
  vcsWebhook: `${TEAM_API_PREFIX}/hooks/vcs`, // + /<connectionId>
  // WS-E owns IM ingress (for providers that push over HTTP: Slack events fallback, Telegram webhook mode, Lark callbacks).
  channelWebhook: `${TEAM_API_PREFIX}/hooks/channel`, // + /<installationId>
  // WS-A owns login/session endpoints.
  auth: `${TEAM_API_PREFIX}/auth`,
} as const

/** Standard ctx keys of the team plane; one owning package each. */
export const TEAM_CTX_KEYS = {
  teamAuth: 'WS-A @deepseek-ai/dsh-team-auth',
  teamWorkspaces: 'WS-A @deepseek-ai/dsh-team-auth',
  teamAccess: 'WS-A @deepseek-ai/dsh-team-auth',
  teamBoard: 'WS-A @deepseek-ai/dsh-team-board',
  teamAgents: 'WS-B @deepseek-ai/dsh-team-agents',
  teamRuns: 'WS-B @deepseek-ai/dsh-team-runs',
  teamDispatch: 'WS-B @deepseek-ai/dsh-team-dispatch',
  teamChat: 'WS-B @deepseek-ai/dsh-team-dispatch',
  teamRuntimes: 'WS-C @deepseek-ai/dsh-team-runtime',
  teamBackends: 'WS-C @deepseek-ai/dsh-team-daemon',
  teamAutopilots: 'WS-D @deepseek-ai/dsh-team-autopilot',
  teamVcs: 'WS-D @deepseek-ai/dsh-team-vcs',
  teamChannels: 'WS-E @deepseek-ai/dsh-team-channels',
} as const
