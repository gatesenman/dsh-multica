/**
 * `ctx.teamAuth`: users, password and magic-link login, browser sessions,
 * personal access tokens, daemon tokens, and run-scoped agent tokens over the
 * `team_identity` storage domain.
 * @module @deepseek-ai/dsh-team-auth/src/auth
 */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Domain, DomainGlobal, KvTable } from '@deepseek-ai/dsh-storage-domain'
import {
  TeamError, User as UserSchema,
  type AgentId, type Principal, type Run, type RunId, type TeamAuthService, type User, type UserId, type WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import { hashPassword, hashSecret, newSecret, SerialQueue, verifyPassword } from './crypto.ts'
import { identityDomainSpec, type MagicLinkRecord, type TokenRecord } from './spec.ts'
import type { IssuedSession, TeamAuthExtension } from './types.ts'

/** Name of the HTTP-only browser session cookie. */
export const TEAM_SESSION_COOKIE = 'dsh_team_session'

/** Hard ceiling for run-token lifetime (24 h). */
export const MAX_RUN_TOKEN_TTL_MS = 24 * 60 * 60 * 1000

/** Resolved auth options (see the package plugin `Config`). */
export interface TeamAuthOptions {
  readonly sessionTtlMs: number
  readonly runTokenTtlMs: number
  readonly magicLinkTtlMs: number
  readonly localOwnerEmail: string
  readonly localOwnerName: string
  /** Base URL used when logging magic links. */
  readonly publicUrl: string
}

export const DEFAULT_AUTH_OPTIONS: TeamAuthOptions = {
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
  runTokenTtlMs: MAX_RUN_TOKEN_TTL_MS,
  magicLinkTtlMs: 15 * 60 * 1000,
  localOwnerEmail: 'owner@local.dsh.dev',
  localOwnerName: 'Local Owner',
  publicUrl: 'http://127.0.0.1:3080',
}

type Headers = Readonly<Record<string, string | string[] | undefined>>

function headerValue(headers: Headers, name: string): string | undefined {
  const raw = headers[name] ?? headers[name.toLowerCase()]
  return Array.isArray(raw) ? raw[0] : raw
}

/**
 * Read one cookie from a `Cookie` header.
 * @param header - Raw header text.
 * @param name - Cookie name.
 * @returns the decoded value, or undefined.
 */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at === -1) continue
    if (part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim())
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

const normalizeEmail = (email: string): string => email.trim().toLowerCase()

/** The team-plane authentication service (`ctx.teamAuth`). */
export class TeamAuth extends Service implements TeamAuthService, TeamAuthExtension {
  static inject = ['storageDomain']

  private domain?: Domain<typeof identityDomainSpec>
  private readonly serial = new SerialQueue()
  private readonly options: TeamAuthOptions

  constructor(ctx: Context, options: Partial<TeamAuthOptions> = {}) {
    super(ctx, 'teamAuth')
    this.options = { ...DEFAULT_AUTH_OPTIONS, ...options }
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(identityDomainSpec)
    this.ctx.effect(() => () => domain.close(), 'teamAuth.domainClose')
    this.domain = domain
    await this.pruneExpired()
  }

  private get users(): KvTable<string, User> { return this.requireDomain().table('users') }
  private get tokens(): KvTable<string, TokenRecord> { return this.requireDomain().table('tokens') }
  private get magicLinks(): KvTable<string, MagicLinkRecord> { return this.requireDomain().table('magic_links') }
  private get global(): DomainGlobal<{ localOwnerId?: string | undefined }> { return this.requireDomain().global }

  private requireDomain(): Domain<typeof identityDomainSpec> {
    if (this.domain === undefined) throw new TeamError('unavailable', 'team auth storage is not open')
    return this.domain
  }

  private now(): Date { return new Date() }

  private async pruneExpired(): Promise<void> {
    const now = this.now().getTime()
    for (const [hash, record] of this.tokens.entries()) {
      if ((record.kind === 'session' || record.kind === 'run') && Date.parse(record.expiresAt) <= now) {
        await this.tokens.delete(hash)
      }
    }
    for (const [hash, record] of this.magicLinks.entries()) {
      if (Date.parse(record.expiresAt) <= now) await this.magicLinks.delete(hash)
    }
  }

  // ── principals ────────────────────────────────────────────────────────────

  async authenticate(headers: Headers): Promise<Principal | null> {
    const authorization = headerValue(headers, 'authorization')
    let secret: string | undefined
    if (authorization !== undefined) {
      const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization)
      if (match === null) return null
      secret = match[1]
    } else {
      secret = readCookie(headerValue(headers, 'cookie'), TEAM_SESSION_COOKIE)
    }
    if (secret === undefined || secret.length === 0) return null
    return this.principalForSecret(secret)
  }

  /**
   * Resolve a presented secret to its principal.
   * @param secret - Session, PAT, daemon, or run token.
   * @returns the principal, or null when unknown, expired, or its user is gone.
   */
  principalForSecret(secret: string): Principal | null {
    const record = this.tokens.get(hashSecret(secret))
    if (record === undefined) return null
    const now = this.now().getTime()
    switch (record.kind) {
      case 'session':
        if (Date.parse(record.expiresAt) <= now || !this.users.get(record.userId)) return null
        return { kind: 'user', userId: record.userId as UserId }
      case 'pat':
        if (!this.users.get(record.userId)) return null
        return { kind: 'user', userId: record.userId as UserId }
      case 'daemon':
        if (!this.users.get(record.userId)) return null
        return { kind: 'daemon', userId: record.userId as UserId, machineId: record.machineId }
      case 'run':
        if (Date.parse(record.expiresAt) <= now) return null
        return {
          kind: 'agent-run', agentId: record.agentId as AgentId, runId: record.runId, workspaceId: record.workspaceId as WorkspaceId,
        }
    }
  }

  // ── users ─────────────────────────────────────────────────────────────────

  getUser(userId: UserId): User | undefined {
    return this.users.get(userId)
  }

  findUserByEmail(email: string): User | undefined {
    const wanted = normalizeEmail(email)
    for (const [, user] of this.users.entries()) if (user.email === wanted) return user
    return undefined
  }

  createUser(input: { email: string; displayName: string; password?: string }): Promise<User> {
    return this.serial.run(() => this.createUserLocked(input))
  }

  private async createUserLocked(input: { email: string; displayName: string; password?: string }): Promise<User> {
    const email = normalizeEmail(input.email)
    if (this.findUserByEmail(email)) throw new TeamError('conflict', `a user with email ${email} already exists`)
    const parsed = UserSchema.safeParse({
      id: `usr_${randomUUID()}`, email, displayName: input.displayName.trim(), createdAt: this.now().toISOString(),
    })
    if (!parsed.success) throw new TeamError('invalid', `invalid user: ${parsed.error.issues[0]?.message ?? 'unknown'}`)
    if (input.password !== undefined) {
      assertPassword(input.password)
      await this.requireDomain().table('passwords').put(parsed.data.id, {
        hash: await hashPassword(input.password), updatedAt: parsed.data.createdAt,
      })
    }
    await this.users.put(parsed.data.id, parsed.data)
    return parsed.data
  }

  async setPassword(userId: UserId, password: string): Promise<void> {
    assertPassword(password)
    if (!this.users.get(userId)) throw new TeamError('not_found', 'unknown user')
    await this.requireDomain().table('passwords').put(userId, {
      hash: await hashPassword(password), updatedAt: this.now().toISOString(),
    })
  }

  ensureLocalOwner(): Promise<User> {
    return this.serial.run(async () => {
      const existingId = this.global.get().localOwnerId
      const existing = existingId === undefined ? undefined : this.users.get(existingId)
      if (existing) return existing
      const user = this.findUserByEmail(this.options.localOwnerEmail)
        ?? await this.createUserLocked({ email: this.options.localOwnerEmail, displayName: this.options.localOwnerName })
      await this.global.set({ localOwnerId: user.id })
      return user
    })
  }

  // ── sessions ──────────────────────────────────────────────────────────────

  async loginWithPassword(email: string, password: string): Promise<IssuedSession> {
    const user = this.findUserByEmail(email)
    const stored = user ? this.requireDomain().table('passwords').get(user.id) : undefined
    // Run the hash even for unknown users so timing does not reveal accounts.
    const ok = await verifyPassword(password, stored?.hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAA')
    if (!user || !stored || !ok) throw new TeamError('unauthenticated', 'invalid email or password')
    return this.issueSession(user)
  }

  /**
   * Issue a browser session for a user (cookie value).
   * @param user - The authenticated user.
   * @returns the session secret and expiry.
   */
  async issueSession(user: User): Promise<IssuedSession> {
    const token = newSecret('session')
    const createdAt = this.now()
    const expiresAt = new Date(createdAt.getTime() + this.options.sessionTtlMs).toISOString()
    await this.tokens.put(hashSecret(token), {
      kind: 'session', id: `ses_${randomUUID()}`, userId: user.id, createdAt: createdAt.toISOString(), expiresAt,
    })
    return { token, user, expiresAt }
  }

  async logout(sessionToken: string): Promise<void> {
    const hash = hashSecret(sessionToken)
    if (this.tokens.get(hash)?.kind === 'session') await this.tokens.delete(hash)
  }

  async requestMagicLink(email: string): Promise<{ token: string; expiresAt: string } | null> {
    const user = this.findUserByEmail(email)
    if (!user) return null
    const token = newSecret('magic')
    const createdAt = this.now()
    const expiresAt = new Date(createdAt.getTime() + this.options.magicLinkTtlMs).toISOString()
    await this.magicLinks.put(hashSecret(token), { email: user.email, createdAt: createdAt.toISOString(), expiresAt })
    // No mail transport: the link is logged for the operator (magic-link-ready).
    this.ctx.logger.info('team login link for %s: %s/api/team/auth/magic-link/consume?token=%s', user.email, this.options.publicUrl, token)
    return { token, expiresAt }
  }

  async consumeMagicLink(token: string): Promise<IssuedSession> {
    const hash = hashSecret(token)
    const record = this.magicLinks.get(hash)
    if (!record) throw new TeamError('unauthenticated', 'invalid or used login link')
    await this.magicLinks.delete(hash)
    const user = this.findUserByEmail(record.email)
    if (!user || Date.parse(record.expiresAt) <= this.now().getTime()) {
      throw new TeamError('unauthenticated', 'expired login link')
    }
    return this.issueSession(user)
  }

  // ── API, daemon, and run tokens ───────────────────────────────────────────

  async issueApiToken(userId: UserId, label: string): Promise<{ token: string; tokenId: string }> {
    if (!this.users.get(userId)) throw new TeamError('not_found', 'unknown user')
    const token = newSecret('pat')
    const tokenId = `pat_${randomUUID()}`
    await this.tokens.put(hashSecret(token), {
      kind: 'pat', id: tokenId, userId, label: label.slice(0, 128), createdAt: this.now().toISOString(), lastUsedAt: null,
    })
    return { token, tokenId }
  }

  async revokeApiToken(userId: UserId, tokenId: string): Promise<void> {
    for (const [hash, record] of this.tokens.entries()) {
      if (record.id !== tokenId) continue
      if ((record.kind !== 'pat' && record.kind !== 'daemon') || record.userId !== userId) {
        throw new TeamError('forbidden', 'token belongs to another user')
      }
      await this.tokens.delete(hash)
      return
    }
    throw new TeamError('not_found', 'unknown token')
  }

  /**
   * List a user's long-lived tokens (no secrets).
   * @param userId - Token owner.
   * @returns PAT and daemon token metadata.
   */
  listApiTokens(userId: UserId): readonly { id: string; kind: 'pat' | 'daemon'; label: string; createdAt: string }[] {
    const out: { id: string; kind: 'pat' | 'daemon'; label: string; createdAt: string }[] = []
    for (const [, record] of this.tokens.entries()) {
      if (record.kind === 'pat' && record.userId === userId) out.push({ id: record.id, kind: 'pat', label: record.label, createdAt: record.createdAt })
      if (record.kind === 'daemon' && record.userId === userId) {
        out.push({ id: record.id, kind: 'daemon', label: record.machineLabel, createdAt: record.createdAt })
      }
    }
    return out
  }

  async issueDaemonToken(userId: UserId, machineLabel: string): Promise<{ token: string }> {
    if (!this.users.get(userId)) throw new TeamError('not_found', 'unknown user')
    const token = newSecret('daemon')
    await this.tokens.put(hashSecret(token), {
      kind: 'daemon', id: `dmn_${randomUUID()}`, userId, machineId: `mch_${randomUUID()}`,
      machineLabel: machineLabel.slice(0, 128), createdAt: this.now().toISOString(),
    })
    return { token }
  }

  async issueRunToken(run: Run): Promise<string> {
    const token = newSecret('run')
    const createdAt = this.now()
    const ttl = Math.min(Math.max(this.options.runTokenTtlMs, 1), MAX_RUN_TOKEN_TTL_MS)
    await this.tokens.put(hashSecret(token), {
      kind: 'run', id: `run_${randomUUID()}`, agentId: run.agentId, runId: run.id, workspaceId: run.workspaceId,
      createdAt: createdAt.toISOString(), expiresAt: new Date(createdAt.getTime() + ttl).toISOString(),
    })
    return token
  }

  async revokeRunToken(runId: RunId): Promise<void> {
    for (const [hash, record] of this.tokens.entries()) {
      if (record.kind === 'run' && record.runId === runId) await this.tokens.delete(hash)
    }
  }
}

function assertPassword(password: string): void {
  if (password.length < 8 || password.length > 1024) throw new TeamError('invalid', 'password must be 8–1024 characters')
}
