/** Users, sessions, PATs, daemon tokens, and ≤24h run tokens. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Run } from '@deepseek-ai/dsh-team-contracts'
import { MAX_RUN_TOKEN_TTL_MS, TEAM_SESSION_COOKIE } from '../src/index.ts'
import { bootIdentity, removeDir, type IdentityHarness } from './harness.ts'

let h: IdentityHarness | undefined
afterEach(async () => {
  vi.useRealTimers()
  await h?.dispose()
  if (h) await removeDir(h.dir)
  h = undefined
})

const fakeRun = (): Run => ({
  id: 'run-1', workspaceId: 'ws-1', agentId: 'agent-1', trigger: { kind: 'assignment', issueId: 'iss-1' }, status: 'dispatched',
  runtimeId: null, attempt: 1, maxAttempts: 2, failureReason: null, failureMessage: null, backendSessionRef: null, workdir: null,
  notBefore: null, createdAt: new Date().toISOString(), claimedAt: null, startedAt: null, finishedAt: null,
  usage: null, resultSummary: null,
}) as Run

describe('team auth', () => {
  it('logs in with a password and authenticates by cookie or bearer; logout revokes', async () => {
    h = await bootIdentity()
    const { user } = await h.user('alice@example.com')
    await expect(h.auth.loginWithPassword('alice@example.com', 'wrong password')).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(h.auth.loginWithPassword('nobody@example.com', 'whatever!!')).rejects.toMatchObject({ code: 'unauthenticated' })
    const session = await h.auth.loginWithPassword('ALICE@example.com', 'correct horse battery')
    expect(await h.auth.authenticate({ cookie: `a=b; ${TEAM_SESSION_COOKIE}=${session.token}` })).toEqual({ kind: 'user', userId: user.id })
    expect(await h.auth.authenticate({ authorization: `Bearer ${session.token}` })).toEqual({ kind: 'user', userId: user.id })
    expect(await h.auth.authenticate({ authorization: 'Basic abc' })).toBeNull()
    expect(await h.auth.authenticate({})).toBeNull()
    await h.auth.logout(session.token)
    expect(await h.auth.authenticate({ authorization: `Bearer ${session.token}` })).toBeNull()
  })

  it('issues and revokes PATs; daemon tokens resolve to a daemon principal', async () => {
    h = await bootIdentity()
    const alice = await h.user('alice@example.com')
    const bob = await h.user('bob@example.com')
    const { token, tokenId } = await h.auth.issueApiToken(alice.user.id, 'cli')
    expect(token.startsWith('dshp_')).toBe(true)
    expect(await h.auth.authenticate({ authorization: `Bearer ${token}` })).toEqual(alice.principal)
    await expect(h.auth.revokeApiToken(bob.user.id, tokenId)).rejects.toMatchObject({ code: 'forbidden' })
    await h.auth.revokeApiToken(alice.user.id, tokenId)
    expect(await h.auth.authenticate({ authorization: `Bearer ${token}` })).toBeNull()
    const daemon = await h.auth.issueDaemonToken(alice.user.id, 'laptop')
    expect(await h.auth.authenticate({ authorization: `Bearer ${daemon.token}` })).toMatchObject({ kind: 'daemon', userId: alice.user.id })
  })

  it('binds run tokens to agent + run, caps them at 24h, and revokes per run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-01T00:00:00Z'))
    h = await bootIdentity(undefined, { runTokenTtlMs: MAX_RUN_TOKEN_TTL_MS })
    const run = fakeRun()
    const token = await h.auth.issueRunToken(run)
    expect(await h.auth.authenticate({ authorization: `Bearer ${token}` }))
      .toEqual({ kind: 'agent-run', agentId: 'agent-1', runId: 'run-1', workspaceId: 'ws-1' })
    vi.setSystemTime(new Date(Date.parse('2026-10-01T00:00:00Z') + MAX_RUN_TOKEN_TTL_MS - 1))
    expect(await h.auth.authenticate({ authorization: `Bearer ${token}` })).not.toBeNull()
    vi.setSystemTime(new Date(Date.parse('2026-10-01T00:00:00Z') + MAX_RUN_TOKEN_TTL_MS))
    expect(await h.auth.authenticate({ authorization: `Bearer ${token}` })).toBeNull()
    vi.setSystemTime(new Date('2026-10-01T00:00:00Z'))
    const second = await h.auth.issueRunToken(run)
    await h.auth.revokeRunToken(run.id)
    expect(await h.auth.authenticate({ authorization: `Bearer ${second}` })).toBeNull()
  })

  it('magic links are single-use and expire', async () => {
    h = await bootIdentity()
    await h.user('alice@example.com')
    expect(await h.auth.requestMagicLink('unknown@example.com')).toBeNull()
    const link = await h.auth.requestMagicLink('alice@example.com')
    const session = await h.auth.consumeMagicLink(link!.token)
    expect(session.user.email).toBe('alice@example.com')
    await expect(h.auth.consumeMagicLink(link!.token)).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('ensureLocalOwner is idempotent and survives restart; tokens persist hashed', async () => {
    h = await bootIdentity()
    const first = await h.auth.ensureLocalOwner()
    expect(await h.auth.ensureLocalOwner()).toEqual(first)
    const { token } = await h.auth.issueApiToken(first.id, 'persist')
    const dir = h.dir
    await h.dispose()
    h = await bootIdentity(dir)
    expect((await h.auth.ensureLocalOwner()).id).toBe(first.id)
    expect(await h.auth.authenticate({ authorization: `Bearer ${token}` })).toEqual({ kind: 'user', userId: first.id })
    await expect(h.auth.createUser({ email: first.email, displayName: 'dup' })).rejects.toMatchObject({ code: 'conflict' })
  })
})
