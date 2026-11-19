/**
 * Shared runner for the env-gated live smoke scripts of the `team-channel-*`
 * providers. It starts one provider against the real platform with secrets
 * from environment variables (never from files), prints every bot-addressed
 * message, and replies `echo: <text>` into the same conversation, so a human
 * can check DM and thread routing end to end. Missing variables skip with
 * exit code 0, so the scripts are safe to run anywhere.
 */
import type { ChannelInstallation, ChannelProviderKind, TeamChannelProvider } from '@deepseek-ai/dsh-team-contracts'
import type { ChannelSecretResolver } from '../src/types.ts'

export interface LiveSmokeSpec {
  readonly provider: ChannelProviderKind
  /** Secret name → environment variable. */
  readonly secrets: Readonly<Record<string, string>>
  /** Setting name → environment variable; `optional` ones may be unset. */
  readonly settings: Readonly<Record<string, string>>
  readonly optionalSettings?: Readonly<Record<string, string>>
  /** Build the provider from a secret resolver. */
  create(secret: ChannelSecretResolver): TeamChannelProvider
}

export async function runLiveSmoke(spec: LiveSmokeSpec): Promise<void> {
  const env = process.env
  const missing = [...Object.values(spec.secrets), ...Object.values(spec.settings)].filter(name => (env[name] ?? '') === '')
  if (missing.length > 0) {
    console.log(`[${spec.provider}] live smoke skipped; set ${missing.join(', ')}`)
    return
  }
  const settings: Record<string, string> = {}
  for (const [key, name] of Object.entries({ ...spec.settings, ...spec.optionalSettings })) {
    const value = env[name]
    if (value !== undefined && value !== '') settings[key] = value
  }
  const installation = {
    id: `smoke_${spec.provider}`, workspaceId: 'smoke', provider: spec.provider, agentId: 'smoke-agent', credentialRefs: {}, settings,
    enabled: true, createdBy: 'smoke', createdAt: new Date().toISOString(),
  } as unknown as ChannelInstallation
  const secret: ChannelSecretResolver = async (_installation, name) => {
    const variable = spec.secrets[name]
    const value = variable === undefined ? undefined : env[variable]
    if (value === undefined || value === '') throw new Error(`no ${name} secret configured`)
    return value
  }
  const provider = spec.create(secret)
  const seconds = Number(env.DSH_SMOKE_SECONDS ?? '120')
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  const timer = setTimeout(() => controller.abort(), seconds * 1000)
  const greet = env.DSH_SMOKE_CONVERSATION
  console.log(`[${spec.provider}] connecting; DM the bot or @-mention it within ${seconds}s (Ctrl-C to stop)`)
  const running = provider.start(installation, async (message) => {
    console.log(`[${spec.provider}] ${message.isDirect ? 'DM' : 'mention'} ${message.conversationKey} from ${message.externalUserId}: ${message.text}`)
    await provider.send(installation, message.conversationKey, `echo: ${message.text}`, controller.signal)
  }, controller.signal)
  if (greet !== undefined && greet !== '') {
    await provider.send(installation, greet, `dsh team-channels ${spec.provider} smoke test is online`, controller.signal)
    console.log(`[${spec.provider}] greeting sent to ${greet}`)
  }
  try {
    await running
  } finally {
    clearTimeout(timer)
  }
  console.log(`[${spec.provider}] stopped`)
}
