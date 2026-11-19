/** Workspace, user, membership, roles, and actor identity. */
import { z } from 'zod'
import { AgentId, UserId, WorkspaceId } from './ids.ts'

/** Workspace roles. Roles govern settings and membership only, never agent Access. */
export const WorkspaceRole = z.enum(['owner', 'admin', 'member'])
export type WorkspaceRole = z.infer<typeof WorkspaceRole>

export const User = z.object({
  id: UserId,
  email: z.email(),
  displayName: z.string().min(1).max(128),
  avatarUrl: z.url().optional(),
  createdAt: z.iso.datetime(),
})
export type User = z.infer<typeof User>

export const Workspace = z.object({
  id: WorkspaceId,
  /** Immutable URL slug: lowercase letters, digits, hyphens. */
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  name: z.string().min(1).max(128),
  /** Issue-number prefix, uppercase letters and digits, <= 10 chars, e.g. `DSH` → `DSH-12`. */
  issuePrefix: z.string().regex(/^[A-Z0-9]{1,10}$/),
  description: z.string().max(4000).default(''),
  /** Shared context injected into every agent run in this workspace. */
  context: z.string().max(64_000).default(''),
  createdAt: z.iso.datetime(),
  archived: z.boolean().default(false),
})
export type Workspace = z.infer<typeof Workspace>

export const Membership = z.object({
  workspaceId: WorkspaceId,
  userId: UserId,
  role: WorkspaceRole,
  joinedAt: z.iso.datetime(),
})
export type Membership = z.infer<typeof Membership>

/** A pending workspace invitation (the accept side checks the invitee's email). */
export const Invitation = z.object({
  id: z.string().min(1),
  workspaceId: WorkspaceId,
  email: z.email(),
  role: z.enum(['admin', 'member']),
  invitedBy: UserId,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  acceptedAt: z.iso.datetime().nullable(),
  revoked: z.boolean(),
})
export type Invitation = z.infer<typeof Invitation>

/** A freshly issued browser session. `token` is shown once; only its hash is stored. */
export interface IssuedSession {
  readonly token: string
  readonly user: User
  /** ISO timestamp after which the session no longer authenticates. */
  readonly expiresAt: string
}

/** Who performed an action. `system` covers autopilots, integrations, and the dispatcher. */
export const Actor = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('member'), userId: UserId }),
  z.object({ kind: z.literal('agent'), agentId: AgentId, runId: z.string().optional() }),
  z.object({ kind: z.literal('system'), source: z.string().min(1) }),
])
export type Actor = z.infer<typeof Actor>

/** Authenticated principal attached to an HTTP request, CLI token, daemon, or agent run token. */
export type Principal =
  | { readonly kind: 'user'; readonly userId: UserId }
  | { readonly kind: 'agent-run'; readonly agentId: AgentId; readonly runId: string; readonly workspaceId: WorkspaceId }
  | { readonly kind: 'daemon'; readonly userId: UserId; readonly machineId: string }
