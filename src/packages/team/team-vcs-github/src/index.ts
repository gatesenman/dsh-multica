/**
 * GitHub provider for `ctx.teamVcs`: verifies a personal access token,
 * checks `X-Hub-Signature-256` webhook signatures, normalizes
 * `pull_request` events, and mirrors CI (check runs + commit statuses) and
 * mergeability. GitHub App installation is deferred.
 * @module @deepseek-ai/dsh-team-vcs-github
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import { GitHubVcsProvider } from './provider.ts'

export * from './provider.ts'

export const name = 'team-vcs-github'
export const inject = ['teamVcs', 'credentials']

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** Register the GitHub provider for the lifetime of this plugin. */
export function apply(ctx: Context): void {
  const provider = new GitHubVcsProvider({
    resolveCredential: async ref => (await ctx.credentials.resolve(credentialRef(ref)))?.value,
    fetch: (input, init) => fetch(input, init),
  })
  ctx.effect(() => ctx.teamVcs.registerProvider(provider), 'team-vcs-github: provider')
}
