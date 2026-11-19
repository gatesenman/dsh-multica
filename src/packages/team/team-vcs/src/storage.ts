/** Durable VCS state: connections, pull/merge requests, and the repositories each connection has seen. */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { PullRequest, VcsConnection, VcsRepository } from '@deepseek-ai/dsh-team-contracts'
import type { PullRequestId, VcsConnectionId } from '@deepseek-ai/dsh-team-contracts'
import type { z } from 'zod'

/** Stored repository row (counts are derived on read). Key: hash(connectionId, lower-cased repo). */
export const VcsRepositoryRecord = VcsRepository.omit({ pullRequestCount: true, openPullRequestCount: true })
export type VcsRepositoryRecord = z.infer<typeof VcsRepositoryRecord>

/** Storage unit `team_vcs` (storage unit names allow `[a-z0-9_]` only). */
export const vcsDomain = defineDomain({
  name: 'team_vcs',
  version: 1,
  tables: {
    connections: domainTable<VcsConnectionId, VcsConnection>(VcsConnection),
    pulls: domainTable<PullRequestId, PullRequest>(PullRequest),
    // Added after v1 without a version bump: a new table starts empty and older stored units simply lack it.
    repos: domainTable<string, VcsRepositoryRecord>(VcsRepositoryRecord),
  },
})
