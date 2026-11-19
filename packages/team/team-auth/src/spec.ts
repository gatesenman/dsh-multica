/**
 * Storage domains owned by team-auth. Domain names use underscores because
 * storage unit names must match `^[a-z][a-z0-9_]*$`.
 * @module @deepseek-ai/dsh-team-auth/src/spec
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { Membership, User, WorkspaceRole, Workspace } from '@deepseek-ai/dsh-team-contracts'

const iso = z.iso.datetime()

/** Stored token record, keyed by the secret's SHA-256 hash. */
export const tokenRecord = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), id: z.string(), userId: z.string(), createdAt: iso, expiresAt: iso }),
  z.object({ kind: z.literal('pat'), id: z.string(), userId: z.string(), label: z.string().max(128), createdAt: iso, lastUsedAt: iso.nullable() }),
  z.object({
    kind: z.literal('daemon'), id: z.string(), userId: z.string(), machineId: z.string(), machineLabel: z.string().max(128), createdAt: iso,
  }),
  z.object({
    kind: z.literal('run'), id: z.string(), agentId: z.string(), runId: z.string(), workspaceId: z.string(), createdAt: iso, expiresAt: iso,
  }),
])
export type TokenRecord = z.infer<typeof tokenRecord>

/** One-time login link, keyed by the secret's hash. */
export const magicLinkRecord = z.object({ email: z.string(), createdAt: iso, expiresAt: iso })
export type MagicLinkRecord = z.infer<typeof magicLinkRecord>

/** Password hash per user (kept out of the public `User` record). */
export const passwordRecord = z.object({ hash: z.string().min(1), updatedAt: iso })

/** Identity domain: users, credentials, and every token family. */
export const identityDomainSpec = defineDomain({
  name: 'team_identity',
  version: 1,
  global: {
    schema: z.object({ localOwnerId: z.string().optional() }),
    initial: {},
  },
  tables: {
    users: domainTable<string, User>(User),
    passwords: domainTable<string, z.infer<typeof passwordRecord>>(passwordRecord),
    tokens: domainTable<string, TokenRecord>(tokenRecord),
    magic_links: domainTable<string, MagicLinkRecord>(magicLinkRecord),
  },
})

/** Stored invitation. */
export const invitationRecord = z.object({
  id: z.string(),
  workspaceId: z.string(),
  email: z.string(),
  role: WorkspaceRole.exclude(['owner']),
  invitedBy: z.string(),
  createdAt: iso,
  expiresAt: iso,
  acceptedAt: iso.nullable(),
  revoked: z.boolean(),
})

/** Workspace domain: tenants, memberships (key `<workspaceId>/<userId>`), and invitations. */
export const workspaceDomainSpec = defineDomain({
  name: 'team_workspaces',
  version: 1,
  tables: {
    workspaces: domainTable<string, Workspace>(Workspace),
    memberships: domainTable<string, Membership>(Membership),
    invitations: domainTable<string, z.infer<typeof invitationRecord>>(invitationRecord),
  },
})

/**
 * Membership table key.
 * @param workspaceId - Workspace id.
 * @param userId - User id.
 * @returns the composite key.
 */
export function membershipKey(workspaceId: string, userId: string): string {
  return `${workspaceId}/${userId}`
}
