/**
 * GitLab provider for `ctx.teamVcs`: verifies a `read_api` token, checks the
 * `X-Gitlab-Token` webhook secret, normalizes Merge Request Hook events, and
 * mirrors pipeline status and detailed merge status.
 * @module @deepseek-ai/dsh-team-vcs-gitlab
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { TEAM_CONTRACTS_VERSION } from '@deepseek-ai/dsh-team-contracts'
import { GitLabVcsProvider } from './provider.ts'

export * from './provider.ts'

export const name = 'team-vcs-gitlab'
export const inject = ['teamVcs', 'credentials']

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** Register the GitLab provider for the lifetime of this plugin. */
export function apply(ctx: Context): void {
  const provider = new GitLabVcsProvider({
    resolveCredential: async ref => (await ctx.credentials.resolve(credentialRef(ref)))?.value,
    fetch: (input, init) => fetch(input, init),
  })
  ctx.effect(() => ctx.teamVcs.registerProvider(provider), 'team-vcs-gitlab: provider')
}
