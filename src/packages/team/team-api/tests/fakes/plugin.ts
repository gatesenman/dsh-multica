/**
 * Test-only Cordis plugin providing every team service from the in-memory
 * fakes, emitting `team/*` events on the context like the real services, and
 * optionally seeding a demo workspace owned by the local owner.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-team-contracts'
import { TEAM_SERVICE_KEYS } from '../../src/services.ts'
import { createFakeTeam, type FakeTeam } from './index.ts'

export const name = 'team-fakes'

export interface FakeTeamConfig {
  /** Seed `demo` (prefix DEMO) owned by the local owner, with a workspace-access dsh agent and an online runtime. */
  readonly seed?: boolean
}

/** Last instance, for assertions in tests that boot through the Loader. */
export let lastFakeTeam: FakeTeam | undefined

export function apply(ctx: Context, config: FakeTeamConfig = {}): void {
  const team = createFakeTeam((event, ...args) => { (ctx.emit as (n: string, ...a: unknown[]) => void)(event, ...args) })
  lastFakeTeam = team
  for (const key of TEAM_SERVICE_KEYS) ctx.provide(key, team.services[key])
  if (config.seed === true) {
    const ws = team.addWorkspace(team.localOwner, 'demo', 'DEMO')
    const runtime = team.addRuntime(ws.id, team.localOwner.id)
    void team.services.teamAgents.createAgent({ kind: 'user', userId: team.localOwner.id }, ws.id, {
      name: 'Builder', description: 'Builds things', instructions: '', conversationStarters: [], provider: 'dsh', runtimeId: runtime.id,
      model: null, thinkingLevel: null, skillIds: [], access: { mode: 'workspace' }, maxConcurrentRuns: 6, envCredentialRefs: {},
      extraCliArgs: [], mcpServers: [],
    })
  }
}
