import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  ISSUE_STATUS_CATEGORY, RUN_TRANSITIONS, TERMINAL_RUN_STATUSES, Issue, AgentDefinition, AutopilotTriggerDraft, TEAM_API_ROUTES,
  VcsConnection,
  extractLinkedIssueKeys, repositoryUrlOf, ChannelBinding, VcsRepository, isNoteComment, parseChannelCommand, parseMentions, renderMention,
} from '../src/index.ts'

describe('team contracts', () => {
  it('round-trips mentions and ignores fenced code', () => {
    const body = `${renderMention('Rev', { kind: 'agent', agentId: 'a1' as never })} and [@all](mention://all)\n\`\`\`\n[@x](mention://agent/zz)\n\`\`\``
    expect(parseMentions(body)).toEqual([{ kind: 'agent', agentId: 'a1' }, { kind: 'all' }])
  })
  it('detects /note', () => {
    expect(isNoteComment('/note hi')).toBe(true)
    expect(isNoteComment('note hi')).toBe(false)
  })
  it('terminal run states have no outgoing transitions', () => {
    for (const s of TERMINAL_RUN_STATUSES) expect(RUN_TRANSITIONS[s]).toEqual([])
    expect(ISSUE_STATUS_CATEGORY.in_review).toBe('started')
  })
  it('links PRs by branch/title or closing keyword only', () => {
    expect(extractLinkedIssueKeys('DSH', { branch: 'dsh-12-fix', title: 'DSH-13 x', body: 'Related to DSH-14\nCloses DSH-15' }).sort())
      .toEqual(['DSH-12', 'DSH-13', 'DSH-15'])
  })
  it('derives repository web URLs from GitHub, Gitea, and GitLab PR URLs (v3)', () => {
    expect(repositoryUrlOf('https://github.com/acme/web/pull/7', 'acme/web')).toBe('https://github.com/acme/web')
    expect(repositoryUrlOf('https://git.example.com/acme/web/pulls/7#issuecomment-1', 'acme/web')).toBe('https://git.example.com/acme/web')
    expect(repositoryUrlOf('https://gitlab.com/g/sub/proj/-/merge_requests/12', 'g/sub/proj')).toBe('https://gitlab.com/g/sub/proj')
    expect(repositoryUrlOf('https://host.example/odd/path', 'acme/web')).toBe('https://host.example/acme/web')
  })
  it('validates the v3 binding and repository rows', () => {
    expect(ChannelBinding.safeParse({ installationId: 'chi_1', externalUserId: 'ou_1', userId: 'usr_1', boundAt: '2026-10-10T00:00:00.000Z' }).success).toBe(true)
    expect(VcsRepository.safeParse({
      connectionId: 'vcs_1', repo: 'acme/web', url: 'https://github.com/acme/web', firstSeenAt: '2026-10-10T00:00:00.000Z', lastEventAt: null,
      pullRequestCount: 0, openPullRequestCount: 0,
    }).success).toBe(true)
  })
  it('parses channel commands', () => {
    expect(parseChannelCommand('/issue Login broken')).toEqual({ kind: 'issue', text: 'Login broken' })
    expect(parseChannelCommand('hello')).toEqual({ kind: 'message', text: 'hello' })
  })
  it('applies schema defaults', () => {
    const now = new Date().toISOString()
    const issue = Issue.parse({ id: 'i', workspaceId: 'w', number: 1, title: 't', status: 'todo', createdBy: { kind: 'system', source: 'test' }, createdAt: now, updatedAt: now, position: 'a0' })
    expect(issue.assignee).toBeNull()
    const agent = AgentDefinition.parse({ id: 'a', workspaceId: 'w', ownerId: 'u', name: 'Rev', provider: 'dsh', createdAt: now, updatedAt: now })
    expect(agent.access).toEqual({ mode: 'owner-only' })
    expect(agent.maxConcurrentRuns).toBe(6)
  })
  it('accepts autopilot trigger drafts without ids or token material (v2)', () => {
    expect(AutopilotTriggerDraft.parse({ kind: 'webhook' })).toEqual({ kind: 'webhook', filters: [], enabled: true })
    expect(AutopilotTriggerDraft.parse({ kind: 'schedule', cron: '0 9 * * 1', timeZone: 'UTC' })).toMatchObject({ enabled: true })
    expect(AutopilotTriggerDraft.safeParse({ kind: 'schedule', cron: 'x', timeZone: 'UTC' }).success).toBe(false)
  })
  it('requires VcsConnection.createdBy (v2) and routes daemon notifications', () => {
    const base = {
      id: 'c', workspaceId: 'w', provider: 'github', baseUrl: 'https://api.github.com', tokenRef: 't', webhookSecretRef: 's', settings: {},
      createdAt: new Date().toISOString(),
    }
    expect(VcsConnection.safeParse(base).success).toBe(false)
    expect(VcsConnection.parse({ ...base, createdBy: 'u' }).createdBy).toBe('u')
    expect(TEAM_API_ROUTES.daemonNotifications).toBe(`${TEAM_API_ROUTES.daemonHttp}/notifications`)
  })
  it.each(['context.ts', 'events.ts'])('%s keeps its @deepseek-ai/cordis import in emitted declarations', (file) => {
    // Without a surviving import the augmentation can shadow cordis' `export *`-re-exported Context/Events in
    // consumers whose program reaches the contracts before cordis (CONTRACT-REQUESTS C-4 / WS-D-6 / WS-F #3).
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    const { outputText } = ts.transpileDeclaration(source, { fileName: file, compilerOptions: { allowImportingTsExtensions: true } })
    expect(outputText).toMatch(/^import type \{ \w+(?: as \w+)? \} from '@deepseek-ai\/cordis';$/m)
    expect(outputText).toContain("declare module '@deepseek-ai/cordis'")
  })
})
