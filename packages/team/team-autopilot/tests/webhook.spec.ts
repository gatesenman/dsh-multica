import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { AutopilotId } from '@deepseek-ai/dsh-team-contracts'
import { filtersMatch, idempotencyKey, inferEvent, verifyHmacSha256 } from '../src/webhook.ts'
import { AGENT, OWNER, autopilotInput, boot, user, webhookTrigger } from './harness.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const enc = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))

async function withWebhook(trigger: Record<string, unknown> = {}, patch: Parameters<typeof autopilotInput>[0] = {}) {
  const env = await boot()
  contexts.push(env.ctx)
  const { autopilot, webhookTokens } = await env.service.create(user(OWNER), 'ws1' as never, autopilotInput({
    triggers: [webhookTrigger('hook', trigger)], ...patch,
  }))
  return { ...env, autopilot, token: webhookTokens['hook']! }
}

describe('event/action inference and filters', () => {
  it('prefers provider headers, then generic header, then payload fields', () => {
    expect(inferEvent({ 'x-github-event': 'pull_request', 'x-event-type': 'other' }, { action: 'opened' }))
      .toEqual({ event: 'pull_request', action: 'opened' })
    expect(inferEvent({ 'X-Gitlab-Event': 'Merge Request Hook' }, { object_attributes: { action: 'merge' } }))
      .toEqual({ event: 'Merge Request Hook', action: 'merge' })
    expect(inferEvent({ 'x-gitea-event': 'push' }, {})).toEqual({ event: 'push', action: null })
    expect(inferEvent({ 'x-event-type': 'deploy' }, { event: 'ignored' })).toEqual({ event: 'deploy', action: null })
    expect(inferEvent({}, { event: 'alert', type: 'x', action: 'fired' })).toEqual({ event: 'alert', action: 'fired' })
    expect(inferEvent({}, { type: 'incident' })).toEqual({ event: 'incident', action: null })
    expect(inferEvent({}, [1, 2])).toEqual({ event: 'webhook', action: null })
  })

  it('matches filter rows on event and (empty or listed) actions', () => {
    const filters = [{ event: 'pull_request', actions: ['opened', 'reopened'] }, { event: 'push', actions: [] }]
    expect(filtersMatch([], 'anything', null)).toBe(true)
    expect(filtersMatch(filters, 'pull_request', 'opened')).toBe(true)
    expect(filtersMatch(filters, 'pull_request', 'closed')).toBe(false)
    expect(filtersMatch(filters, 'pull_request', null)).toBe(false)
    expect(filtersMatch(filters, 'push', null)).toBe(true)
    expect(filtersMatch(filters, 'issues', 'opened')).toBe(false)
  })

  it('reads Idempotency-Key before X-GitHub-Delivery', () => {
    expect(idempotencyKey({ 'idempotency-key': 'a', 'x-github-delivery': 'b' })).toBe('a')
    expect(idempotencyKey({ 'X-GitHub-Delivery': 'b' })).toBe('b')
    expect(idempotencyKey({ 'idempotency-key': '  ' })).toBeNull()
  })

  it('verifies GitHub-style sha256= signatures in constant time', () => {
    const body = enc({ a: 1 })
    const good = `sha256=${createHmac('sha256', 's3cret-key').update(body).digest('hex')}`
    expect(verifyHmacSha256('s3cret-key', body, good)).toBe(true)
    expect(verifyHmacSha256('other-key', body, good)).toBe(false)
    expect(verifyHmacSha256('s3cret-key', body, good.replace('sha256=', 'sha1='))).toBe(false)
    expect(verifyHmacSha256('s3cret-key', body, undefined)).toBe(false)
  })
})

describe('webhook response matrix', () => {
  it('404 for an unknown or rotated token, 200 accepted for the live one', async () => {
    const env = await withWebhook()
    expect((await env.service.receiveWebhook('nope', {}, enc({}))).httpStatus).toBe(404)
    const ok = await env.service.receiveWebhook(env.token, {}, enc({ hello: 'world' }))
    expect(ok).toMatchObject({ httpStatus: 200, body: { status: 'accepted', event: 'webhook', reason: null } })
    const { token } = await env.service.rotateWebhookToken(user(OWNER), env.autopilot.id, 'hook')
    expect((await env.service.receiveWebhook(env.token, {}, enc({}))).httpStatus).toBe(404)
    expect((await env.service.receiveWebhook(token, {}, enc({}))).httpStatus).toBe(200)
    // Only the hash is stored.
    expect(JSON.stringify(env.service.get(env.autopilot.id))).not.toContain(token)
  })

  it('413 above 256 KiB, 200 at exactly 256 KiB', async () => {
    const env = await withWebhook()
    const exact = `{"p":"${'a'.repeat(256 * 1024 - 8)}"}`
    expect(Buffer.byteLength(exact)).toBe(256 * 1024)
    expect((await env.service.receiveWebhook(env.token, {}, enc(exact))).httpStatus).toBe(200)
    expect((await env.service.receiveWebhook(env.token, {}, enc(`${exact} `))).httpStatus).toBe(413)
  })

  it('400 for a non-JSON body and records it as rejected', async () => {
    const env = await withWebhook()
    expect((await env.service.receiveWebhook(env.token, {}, enc('not json'))).httpStatus).toBe(400)
    expect(env.service.deliveries(env.autopilot.id)[0]?.response).toBe('rejected')
  })

  it('401 for a missing or wrong HMAC when a signing secret is set; 200 when right', async () => {
    const env = await withWebhook()
    await env.service.setSigningSecret(user(OWNER), env.autopilot.id, 'hook', 'hmac-secret-1')
    const body = enc({ action: 'opened' })
    expect((await env.service.receiveWebhook(env.token, {}, body)).httpStatus).toBe(401)
    expect((await env.service.receiveWebhook(env.token, { 'x-hub-signature-256': 'sha256=00' }, body)).httpStatus).toBe(401)
    const signature = `sha256=${createHmac('sha256', 'hmac-secret-1').update(body).digest('hex')}`
    expect((await env.service.receiveWebhook(env.token, { 'x-hub-signature-256': signature }, body)).body)
      .toMatchObject({ status: 'accepted', action: 'opened' })
    // The secret lives in credentials, the autopilot only names it.
    const trigger = env.service.get(env.autopilot.id)!.triggers[0]!
    expect(trigger.kind === 'webhook' && trigger.signingSecretRef).toMatch(/^TEAM_AUTOPILOT_HMAC_/)
    expect([...env.fakes.secrets.values()]).toEqual(['hmac-secret-1'])
    expect(env.service.deliveries(env.autopilot.id).map(d => d.response)).toEqual(['accepted', 'rejected', 'rejected'])
  })

  it('200 ignored when filters do not match', async () => {
    const env = await withWebhook({ filters: [{ event: 'pull_request', actions: ['opened'] }] })
    const ignored = await env.service.receiveWebhook(env.token, { 'x-github-event': 'pull_request' }, enc({ action: 'closed' }))
    expect(ignored).toMatchObject({ httpStatus: 200, body: { status: 'ignored', reason: 'filtered', autopilotRunId: null } })
    const accepted = await env.service.receiveWebhook(env.token, { 'x-github-event': 'pull_request' }, enc({ action: 'opened' }))
    expect(accepted.body).toMatchObject({ status: 'accepted' })
    expect(env.fakes.createIssueCalls).toHaveLength(1)
  })

  it('200 skipped when paused, when the trigger is disabled, or when run_only has no online runtime', async () => {
    const env = await withWebhook()
    await env.service.update(user(OWNER), env.autopilot.id, { status: 'paused' })
    expect((await env.service.receiveWebhook(env.token, {}, enc({}))).body).toMatchObject({ status: 'skipped', reason: 'paused' })
    await env.service.update(user(OWNER), env.autopilot.id, { status: 'active', triggers: [webhookTrigger('hook', { enabled: false })] })
    expect((await env.service.receiveWebhook(env.token, {}, enc({}))).body).toMatchObject({ status: 'skipped', reason: 'trigger_disabled' })
    await env.service.update(user(OWNER), env.autopilot.id, { mode: 'run_only', triggers: [webhookTrigger('hook')] })
    env.fakes.runtimes[0]!.availability = 'offline'
    expect((await env.service.receiveWebhook(env.token, {}, enc({}))).body).toMatchObject({ status: 'skipped', reason: 'runtime_offline' })
    expect(env.fakes.enqueued).toEqual([])
    env.fakes.runtimes[0]!.availability = 'online'
    const accepted = await env.service.receiveWebhook(env.token, {}, enc({}))
    expect(accepted.body).toMatchObject({ status: 'accepted' })
    expect(env.fakes.enqueued).toHaveLength(1)
    expect(env.fakes.enqueued[0]).toMatchObject({ agentId: AGENT, trigger: { kind: 'autopilot', issueId: null } })
  })

  it('archived autopilots no longer answer (404)', async () => {
    const env = await withWebhook()
    await env.service.archive(user(OWNER), env.autopilot.id)
    expect((await env.service.receiveWebhook(env.token, {}, enc({}))).httpStatus).toBe(404)
  })
})

describe('webhook idempotency', () => {
  it('answers duplicate for a repeated Idempotency-Key and fires once', async () => {
    const env = await withWebhook()
    const first = await env.service.receiveWebhook(env.token, { 'idempotency-key': 'k1' }, enc({ n: 1 }))
    const again = await env.service.receiveWebhook(env.token, { 'idempotency-key': 'k1' }, enc({ n: 1 }))
    expect(first.body).toMatchObject({ status: 'accepted' })
    if (first.httpStatus !== 200 || again.httpStatus !== 200) throw new Error('expected 200')
    expect(again.body).toMatchObject({ status: 'duplicate', deliveryId: first.body.deliveryId, autopilotRunId: first.body.autopilotRunId })
    expect(env.fakes.createIssueCalls).toHaveLength(1)
    expect(env.service.runs(env.autopilot.id)).toHaveLength(1)
  })

  it('dedups X-GitHub-Delivery, including concurrent redeliveries', async () => {
    const env = await withWebhook()
    const results = await Promise.all([1, 2, 3].map(() =>
      env.service.receiveWebhook(env.token, { 'x-github-delivery': 'gh-1', 'x-github-event': 'ping' }, enc({}))))
    expect(results.map(r => r.httpStatus === 200 && r.body.status).sort()).toEqual(['accepted', 'duplicate', 'duplicate'])
    expect(env.fakes.createIssueCalls).toHaveLength(1)
  })

  it('a skipped or ignored delivery also claims its key; a rejected one does not', async () => {
    const env = await withWebhook({ filters: [{ event: 'push', actions: [] }] })
    expect((await env.service.receiveWebhook(env.token, { 'idempotency-key': 'k' }, enc({ event: 'tag' }))).body)
      .toMatchObject({ status: 'ignored' })
    expect((await env.service.receiveWebhook(env.token, { 'idempotency-key': 'k' }, enc({ event: 'push' }))).body)
      .toMatchObject({ status: 'duplicate' })
    expect((await env.service.receiveWebhook(env.token, { 'idempotency-key': 'r' }, enc('{bad'))).httpStatus).toBe(400)
    expect((await env.service.receiveWebhook(env.token, { 'idempotency-key': 'r' }, enc({ event: 'push' }))).body)
      .toMatchObject({ status: 'accepted' })
  })

  it('keys are scoped per trigger', async () => {
    const env = await boot()
    contexts.push(env.ctx)
    const { webhookTokens } = await env.service.create(user(OWNER), 'ws1' as never, autopilotInput({
      triggers: [webhookTrigger('a'), webhookTrigger('b')],
    }))
    for (const id of ['a', 'b']) {
      expect((await env.service.receiveWebhook(webhookTokens[id]!, { 'idempotency-key': 'same' }, enc({}))).body)
        .toMatchObject({ status: 'accepted' })
    }
  })
})

describe('delivery records and replay', () => {
  it('records every delivery and replays a stored payload without dedup or filters', async () => {
    const env = await withWebhook({ filters: [{ event: 'push', actions: [] }] })
    await env.service.receiveWebhook(env.token, { 'x-github-event': 'push', 'idempotency-key': 'p' }, enc({ ref: 'main' }))
    const [delivery] = env.service.deliveries(env.autopilot.id)
    expect(delivery).toMatchObject({ event: 'push', idempotencyKey: 'p', response: 'accepted', payload: { ref: 'main' } })
    const replayed = await env.service.replay(user(OWNER), delivery!.id)
    expect(replayed).toMatchObject({ source: 'replay', status: 'accepted', triggerId: 'hook' })
    expect(env.fakes.createIssueCalls).toHaveLength(2)
    expect(String(env.fakes.createIssueCalls[1]!.input['description'])).toContain('"ref": "main"')
    const ctxt = env.service.triggerContext(replayed.id)
    expect(ctxt?.delivery?.payload).toEqual({ ref: 'main' })
    await expect(env.service.replay(user('u-outsider' as never), delivery!.id)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses to replay a rejected delivery', async () => {
    const env = await withWebhook()
    await env.service.receiveWebhook(env.token, {}, enc('x'))
    const [rejected] = env.service.deliveries(env.autopilot.id)
    await expect(env.service.replay(user(OWNER), rejected!.id)).rejects.toMatchObject({ code: 'conflict' })
    await expect(env.service.replay(user(OWNER), 'missing' as never)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('exposes nothing for an unknown autopilot', async () => {
    const env = await withWebhook()
    expect(env.service.deliveries('none' as AutopilotId)).toEqual([])
  })
})
