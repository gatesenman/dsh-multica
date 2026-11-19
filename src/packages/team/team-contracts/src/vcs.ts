/** Git host integrations: PR/MR linking, CI and mergeability mirroring. */
import { z } from 'zod'
import { IssueId, PullRequestId, UserId, VcsConnectionId, WorkspaceId } from './ids.ts'

export const VcsProviderKind = z.enum(['github', 'gitlab', 'gitea', 'forgejo'])
export type VcsProviderKind = z.infer<typeof VcsProviderKind>

export const VcsConnection = z.object({
  id: VcsConnectionId,
  workspaceId: WorkspaceId,
  provider: VcsProviderKind,
  /** API base URL (e.g. https://api.github.com or https://gitea.example.com). */
  baseUrl: z.url(),
  /** Credential reference names; never values. */
  tokenRef: z.string().min(1),
  webhookSecretRef: z.string().min(1),
  settings: z.object({
    autoLinkPrs: z.boolean().default(true),
    showPrSidebar: z.boolean().default(true),
    mirrorCiAndMergeability: z.boolean().default(true),
    coAuthoredBy: z.boolean().default(false),
    /** Issue status to move to when every linked PR merged; `null` = leave alone. */
    statusOnAllMerged: z.string().nullable().default('done'),
  }),
  /** The connecting member; status automation acts on their behalf until an integration principal exists. */
  createdBy: UserId,
  createdAt: z.iso.datetime(),
})
export type VcsConnection = z.infer<typeof VcsConnection>

export const CiState = z.enum(['pending', 'success', 'failure', 'neutral', 'unknown'])
export type CiState = z.infer<typeof CiState>

export const PullRequest = z.object({
  id: PullRequestId,
  connectionId: VcsConnectionId,
  provider: VcsProviderKind,
  repo: z.string().min(1),
  number: z.number().int().positive(),
  url: z.url(),
  title: z.string(),
  author: z.string(),
  branch: z.string(),
  state: z.enum(['open', 'draft', 'merged', 'closed']),
  additions: z.number().int().nonnegative().nullable().default(null),
  deletions: z.number().int().nonnegative().nullable().default(null),
  ci: CiState.default('unknown'),
  mergeable: z.enum(['clean', 'conflicting', 'blocked', 'unknown']).default('unknown'),
  linkedIssueIds: z.array(IssueId).default([]),
  /** Issues a human removed; never re-linked automatically. */
  excludedIssueIds: z.array(IssueId).default([]),
  updatedAt: z.iso.datetime(),
})
export type PullRequest = z.infer<typeof PullRequest>

/**
 * A repository a VCS connection has seen (webhook ingress or manual linking). Stored per connection, so it stays
 * listed after its pull requests are gone; the counts are derived from the connection's current pull requests.
 */
export const VcsRepository = z.object({
  connectionId: VcsConnectionId,
  /** `owner/name` (GitLab: full namespace path). */
  repo: z.string().min(1),
  /** Web URL of the repository. */
  url: z.url(),
  /** First time the connection saw this repository. */
  firstSeenAt: z.iso.datetime(),
  /** Last pull-request event (webhook, manual link, or refresh) for this repository; null when only backfilled. */
  lastEventAt: z.iso.datetime().nullable(),
  pullRequestCount: z.number().int().nonnegative(),
  openPullRequestCount: z.number().int().nonnegative(),
})
export type VcsRepository = z.infer<typeof VcsRepository>

/** Web URL of the repository a pull/merge request URL belongs to (strips `/pull/N`, `/pulls/N`, `/-/merge_requests/N`). */
export function repositoryUrlOf(prUrl: string, repo: string): string {
  const stripped = prUrl.replace(/\/(?:-\/)?(?:pull|pulls|merge_requests)\/\d+(?:[/?#].*)?$/, '')
  if (stripped !== prUrl) return stripped
  try {
    return `${new URL(prUrl).origin}/${repo}`
  } catch {
    return prUrl
  }
}

/** A provider-normalized pull/merge request plus its description body (what `TeamVcsProvider.parseWebhook` yields). */
export interface ParsedPullRequest {
  readonly pr: Omit<PullRequest, 'id' | 'connectionId' | 'linkedIssueIds' | 'excludedIssueIds' | 'updatedAt'>
  readonly body: string
}

/** Transport-neutral answer of the VCS webhook ingress. */
export type VcsWebhookResult =
  | { readonly httpStatus: 200; readonly body: { readonly status: 'accepted' | 'ignored'; readonly pullRequestId: PullRequestId | null } }
  | {
    readonly httpStatus: 400 | 401 | 404 | 405 | 413 | 503
    readonly body: { readonly error: { readonly code: string; readonly message: string } }
  }

/**
 * Find issue identifiers a PR links to: identifiers in branch or title (any
 * case), or after a closing keyword in the body. Bare body mentions don't link.
 */
export function extractLinkedIssueKeys(prefix: string, pr: { branch: string; title: string; body: string }): string[] {
  const p = prefix.replace(/[^A-Za-z0-9]/g, '')
  const id = new RegExp(`(?<![A-Za-z0-9])${p}-(\\d+)(?![0-9])`, 'gi')
  const closing = new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s*:?\\s+${p}-(\\d+)\\b`, 'gi')
  const keys = new Set<string>()
  for (const text of [pr.branch, pr.title]) for (const m of text.matchAll(id)) keys.add(`${p.toUpperCase()}-${m[1]}`)
  for (const m of pr.body.matchAll(closing)) keys.add(`${p.toUpperCase()}-${m[1]}`)
  return [...keys]
}
