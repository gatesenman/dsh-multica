/** Test helpers shared by the provider packages: recorded fixtures, a fake credential store, a fake fetch. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { VcsConnection } from '@deepseek-ai/dsh-team-contracts'
import type { FetchLike, ProviderEnv } from '../src/provider-kit.ts'

/** Secret every recorded fixture was signed with. */
export const FIXTURE_SECRET = 'fixture-webhook-secret'

/** Load `<name>.body.json` (exact bytes) and `<name>.headers.json`. */
export function fixture(dir: string, name: string): { body: Uint8Array; headers: Record<string, string> } {
  return {
    body: new Uint8Array(readFileSync(join(dir, `${name}.body.json`))),
    headers: JSON.parse(readFileSync(join(dir, `${name}.headers.json`), 'utf8')) as Record<string, string>,
  }
}

export function connection(provider: VcsConnection['provider'], baseUrl: string): VcsConnection {
  return {
    id: 'vcs_test' as never, workspaceId: 'ws1' as never, provider, baseUrl, tokenRef: 'TEAM_VCS_TEST_TOKEN',
    webhookSecretRef: 'TEAM_VCS_TEST_WEBHOOK_SECRET',
    settings: { autoLinkPrs: true, showPrSidebar: true, mirrorCiAndMergeability: true, coAuthoredBy: false, statusOnAllMerged: 'done' },
    createdBy: 'user_admin' as never, createdAt: '2026-10-01T00:00:00.000Z',
  }
}

/** A fake host: canned JSON per URL; every request is recorded. No network. */
export class FakeHost {
  readonly requests: { url: string; headers: Record<string, string> }[] = []
  readonly routes = new Map<string, { status: number; body: unknown }>()

  on(url: string, body: unknown, status = 200): this {
    this.routes.set(url, { status, body })
    return this
  }

  readonly fetch: FetchLike = async (input, init) => {
    this.requests.push({ url: input, headers: { ...(init.headers as Record<string, string>) } })
    const route = this.routes.get(input)
    if (route === undefined) return new Response('{"message":"Not Found"}', { status: 404 })
    return new Response(JSON.stringify(route.body), { status: route.status, headers: { 'content-type': 'application/json' } })
  }

  env(secrets: Record<string, string> = { TEAM_VCS_TEST_TOKEN: 'tok-123', TEAM_VCS_TEST_WEBHOOK_SECRET: FIXTURE_SECRET }): ProviderEnv {
    return { resolveCredential: async ref => secrets[ref], fetch: this.fetch }
  }
}
