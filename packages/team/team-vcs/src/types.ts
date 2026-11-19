/**
 * Types of `@deepseek-ai/dsh-team-vcs`. The connection `createdBy` field, the
 * webhook result, and the service/provider methods this package offered beyond
 * the Phase 1 contract are now part of `@deepseek-ai/dsh-team-contracts` (v2);
 * they are re-exported or aliased here for existing imports.
 */
import type { TeamVcsProvider, TeamVcsService, VcsConnection } from '@deepseek-ai/dsh-team-contracts'

export type { ParsedPullRequest, VcsWebhookResult } from '@deepseek-ai/dsh-team-contracts'

/** @deprecated `fetchPullRequest` is part of `TeamVcsProvider` (contracts v2). */
export type TeamVcsProviderExtension = TeamVcsProvider

/** @deprecated `VcsConnection.createdBy` is part of the contract (v2). */
export type StoredVcsConnection = VcsConnection

/** Header bag as seen by providers. */
export type VcsHeaders = Readonly<Record<string, string | undefined>>

/**
 * @deprecated Merged into `TeamVcsService` (contracts v2), except the `linkedIssues` convenience the implementation keeps.
 */
export type TeamVcsServiceExtension = TeamVcsService
