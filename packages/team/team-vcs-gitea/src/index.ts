/**
 * Gitea and Forgejo providers for `ctx.teamVcs` (kinds `gitea` and
 * `forgejo`): verify an access token, check `X-Gitea-Signature` /
 * `X-Forgejo-Signature` HMACs, normalize pull request events, and mirror the
 * combined commit status and mergeability.
 * @module @deepseek-ai/dsh-team-vcs-gitea
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import type { ProviderEnv } from '@deepseek-ai/dsh-team-vcs'
import { GiteaVcsProvider } from './provider.ts'

export * from './provider.ts'

export const name = 'team-vcs-gitea'
export const inject = ['teamVcs', 'credentials']

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** Register the `gitea` and `forgejo` providers for the lifetime of this plugin. */
export function apply(ctx: Context): void {
  const env: ProviderEnv = {
    resolveCredential: async ref => (await ctx.credentials.resolve(credentialRef(ref)))?.value,
    fetch: (input, init) => fetch(input, init),
  }
  for (const kind of ['gitea', 'forgejo'] as const) {
    const provider = new GiteaVcsProvider(kind, env)
    ctx.effect(() => ctx.teamVcs.registerProvider(provider), `team-vcs-gitea: ${kind} provider`)
  }
}
