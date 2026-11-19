import { afterEach, describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import type { RuntimeId, SkillId } from '@deepseek-ai/dsh-team-contracts'
import { agentInput, ALICE, asUser, bootTeam, OUTSIDER, OWNER, WS } from '../../team-dispatch/tests/fakes.ts'
import { classifyUrl, readFrontMatter } from '../src/index.ts'
import type { FetchLike, TeamAgentDirectoryService } from '../src/index.ts'

type Team = Awaited<ReturnType<typeof bootTeam>>
let team: Team | undefined
afterEach(async () => {
  await team?.dispose()
  team = undefined
})

async function boot() {
  team = await bootTeam({ withoutDispatch: true })
  return team
}

const dir = (t: Team) => t.agents as TeamAgentDirectoryService

const skillMd = (name: string, body = 'Do the thing.') => `---\nname: ${name}\ndescription: "${name} helper"\n---\n\n${body}\n`

function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])))
}

function fakeFetch(routes: Record<string, Uint8Array | string>): FetchLike & { calls: string[] } {
  const calls: string[] = []
  const fn = (async (url: string) => {
    calls.push(url)
    const body = routes[url]
    if (body === undefined) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
    const bytes = typeof body === 'string' ? strToU8(body) : body
    return { ok: true, status: 200, arrayBuffer: async () => bytes.slice().buffer }
  }) as FetchLike & { calls: string[] }
  fn.calls = calls
  return fn
}

describe('agents', () => {
  it('creates, lists, updates with Access, and keeps immutable fields', async () => {
    const t = await boot()
    const agent = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Reviewer'))
    expect(agent).toMatchObject({ workspaceId: WS, ownerId: OWNER, archived: false, maxConcurrentRuns: 6 })
    expect(t.agents.listAgents(WS, asUser(ALICE)).map(a => a.name)).toEqual(['Reviewer'])
    expect(t.agents.listAgents(WS, asUser(OUTSIDER))).toEqual([])
    await expect(t.agents.updateAgent(asUser(ALICE), agent.id, { name: 'X' })).rejects.toMatchObject({ code: 'forbidden' })
    const updated = await t.agents.updateAgent(asUser(OWNER), agent.id, { name: 'Rev', ownerId: ALICE, id: 'zzz' as never })
    expect(updated).toMatchObject({ id: agent.id, name: 'Rev', ownerId: OWNER })
    await expect(t.agents.updateAgent(asUser(OWNER), agent.id, { maxConcurrentRuns: 0 })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('rejects non-members, agent principals, duplicate names, and unknown skills', async () => {
    const t = await boot()
    await expect(t.agents.createAgent(asUser(OUTSIDER), WS, agentInput('A'))).rejects.toMatchObject({ code: 'forbidden' })
    await expect(t.agents.createAgent({ kind: 'agent-run', agentId: 'a' as never, runId: 'r', workspaceId: WS }, WS, agentInput('A')))
      .rejects.toMatchObject({ code: 'forbidden' })
    await t.agents.createAgent(asUser(OWNER), WS, agentInput('Dup'))
    await expect(t.agents.createAgent(asUser(ALICE), WS, agentInput('dup'))).rejects.toMatchObject({ code: 'conflict' })
    await expect(t.agents.createAgent(asUser(ALICE), WS, agentInput('S', { skillIds: ['nope' as SkillId] }))).rejects.toMatchObject({ code: 'invalid' })
  })

  it('archiving cancels every unfinished run and frees the name', async () => {
    const t = await boot()
    t.fakes.runtimes.add('rt-1')
    const agent = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Worker'))
    const runs = []
    for (let i = 1; i <= 3; i++) {
      runs.push(await t.runs.enqueue({ workspaceId: WS, agentId: agent.id, trigger: { kind: 'assignment', issueId: `i-${i}` as never } }))
    }
    const [claimed] = await t.runs.claim(['rt-1' as RuntimeId], 1)
    await t.runs.markRunning(claimed!.id, { workdir: '/w', backendSessionRef: null })
    await expect(t.agents.setArchived(asUser(ALICE), agent.id, true)).rejects.toMatchObject({ code: 'forbidden' })
    await t.agents.setArchived(asUser(OWNER), agent.id, true)
    expect(runs.map(r => t.runs.get(r.id)!.status)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    expect(t.fakes.runtimes.notifications.some(n => n.notification.method === 'run.cancel')).toBe(true)
    expect(t.agents.getAgent(agent.id)!.archived).toBe(true)
    await t.agents.createAgent(asUser(OWNER), WS, agentInput('Worker'))
    await expect(t.agents.setArchived(asUser(OWNER), agent.id, false)).rejects.toMatchObject({ code: 'conflict' })
  })
})

describe('squads', () => {
  it('validates leader and members and restricts edits', async () => {
    const t = await boot()
    const lead = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Lead'))
    const dev = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Dev'))
    const changed: string[] = []
    t.ctx.on('team/squad-changed', (s) => { changed.push(s.name) })
    const squad = await t.agents.createSquad(asUser(ALICE), WS, {
      name: 'Core', leaderAgentId: lead.id, members: [{ kind: 'agent', agentId: dev.id, role: 'coder' }, { kind: 'member', userId: OWNER, role: 'reviewer' }], instructions: 'Ship small PRs.',
    })
    expect(t.agents.listSquads(WS).map(s => s.id)).toEqual([squad.id])
    await expect(t.agents.createSquad(asUser(OWNER), WS, { name: 'Bad', leaderAgentId: lead.id, members: [{ kind: 'agent', agentId: lead.id, role: '' }], instructions: '' }))
      .rejects.toMatchObject({ code: 'invalid' })
    await expect(t.agents.createSquad(asUser(OWNER), WS, { name: 'Bad', leaderAgentId: 'ghost' as never, members: [], instructions: '' }))
      .rejects.toMatchObject({ code: 'invalid' })
    // Creator and workspace managers may edit; others may not.
    await t.agents.updateSquad(asUser(ALICE), squad.id, { name: 'Core 2' })
    await t.agents.updateSquad(asUser(OWNER), squad.id, { instructions: 'x' })
    const bob = 'u-bob' as never
    t.fakes.workspaces.roles.set(bob, 'member')
    await expect(t.agents.updateSquad(asUser(bob), squad.id, { name: 'Mine' })).rejects.toMatchObject({ code: 'forbidden' })
    await t.agents.archiveSquad(asUser(OWNER), squad.id)
    expect(t.agents.getSquad(squad.id)!.archived).toBe(true)
    expect(changed).toEqual(['Core', 'Core 2', 'Core 2', 'Core 2'])
  })
})

describe('skill store', () => {
  it('upserts manual skills with unique names and detaches deleted skills from agents', async () => {
    const t = await boot()
    const skill = await t.agents.upsertSkill(asUser(OWNER), WS, { name: 'lint', description: '', files: { 'SKILL.md': skillMd('lint') }, source: { kind: 'manual' } })
    await expect(t.agents.upsertSkill(asUser(OWNER), WS, { name: 'lint', description: '', files: { 'SKILL.md': 'x' }, source: { kind: 'manual' } }))
      .rejects.toMatchObject({ code: 'conflict' })
    await expect(t.agents.upsertSkill(asUser(OWNER), WS, { name: 'nomd', description: '', files: { 'a.txt': 'x' }, source: { kind: 'manual' } }))
      .rejects.toMatchObject({ code: 'invalid' })
    const agent = await t.agents.createAgent(asUser(OWNER), WS, agentInput('Linter', { skillIds: [skill.id] }))
    await t.agents.deleteSkill(asUser(OWNER), skill.id)
    expect(t.agents.getSkill(skill.id)).toBeUndefined()
    expect(t.agents.getAgent(agent.id)!.skillIds).toEqual([])
  })

  it('imports .zip/.skill archives with nested roots, binaries, and upsert-by-name', async () => {
    const t = await boot()
    const bytes = zip({
      'pdf-tools/SKILL.md': skillMd('PDF Tools'),
      'pdf-tools/scripts/run.sh': '#!/bin/sh\necho hi\n',
      'pdf-tools/logo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff]),
      '__MACOSX/pdf-tools/._SKILL.md': 'junk',
    })
    const skill = await t.agents.importSkill(asUser(OWNER), WS, { kind: 'archive', bytes })
    expect(skill).toMatchObject({ name: 'pdf-tools', description: 'PDF Tools helper', source: { kind: 'archive' } })
    expect(Object.keys(skill.files).sort()).toEqual(['SKILL.md', 'logo.png.b64', 'scripts/run.sh'])
    const again = await t.agents.importSkill(asUser(OWNER), WS, { kind: 'archive', bytes: zip({ 'SKILL.md': skillMd('pdf-tools', 'v2') }) })
    expect(again.id).toBe(skill.id)
    expect(again.files['SKILL.md']).toContain('v2')
  })

  it('rejects unsafe or invalid archives', async () => {
    const t = await boot()
    const bad = [
      zip({ 'README.md': 'no skill here' }),
      zip({ 'SKILL.md': skillMd('evil'), 'a/../../etc/passwd': 'x' }),
      new Uint8Array([1, 2, 3, 4]),
    ]
    for (const bytes of bad) {
      await expect(t.agents.importSkill(asUser(OWNER), WS, { kind: 'archive', bytes })).rejects.toMatchObject({ code: 'invalid' })
    }
  })

  it('imports from GitHub, skills.sh, raw SKILL.md, and archive URLs, then refreshes', async () => {
    const t = await boot()
    let version = 'v1'
    const repoZip = () => zip({
      'kit-main/README.md': '# kit',
      'kit-main/skills/review/SKILL.md': skillMd('review', version),
      'kit-main/skills/deploy/SKILL.md': skillMd('deploy'),
    })
    const routes: Record<string, Uint8Array | string> = {}
    const fetch = fakeFetch(routes)
    dir(t).skillFetch = fetch
    routes['https://codeload.github.com/acme/kit/zip/main'] = repoZip()
    routes['https://codeload.github.com/acme/kit/zip/HEAD'] = repoZip()
    routes['https://example.com/raw/notes/SKILL.md'] = skillMd('notes')
    routes['https://example.com/dl/fmt.skill'] = zip({ 'SKILL.md': skillMd('fmt') })

    const gh = await t.agents.importSkill(asUser(OWNER), WS, { kind: 'url', url: 'https://github.com/acme/kit/tree/main/skills/review' })
    expect(gh).toMatchObject({ name: 'review', source: { kind: 'url', url: 'https://github.com/acme/kit/tree/main/skills/review' } })
    const sh = await t.agents.importSkill(asUser(OWNER), WS, { kind: 'url', url: 'https://skills.sh/acme/kit/deploy' })
    expect(sh.name).toBe('deploy')
    expect((await t.agents.importSkill(asUser(OWNER), WS, { kind: 'url', url: 'https://example.com/raw/notes/SKILL.md' })).name).toBe('notes')
    expect((await t.agents.importSkill(asUser(OWNER), WS, { kind: 'url', url: 'https://example.com/dl/fmt.skill' })).name).toBe('fmt')
    await expect(t.agents.importSkill(asUser(OWNER), WS, { kind: 'url', url: 'https://skills.sh/acme/kit/missing' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(t.agents.importSkill(asUser(OWNER), WS, { kind: 'url', url: 'https://example.com/nothing' })).rejects.toMatchObject({ code: 'invalid' })

    version = 'v2'
    routes['https://codeload.github.com/acme/kit/zip/main'] = repoZip()
    const refreshed = await dir(t).refreshSkill(asUser(OWNER), gh.id)
    expect(refreshed.id).toBe(gh.id)
    expect(refreshed.files['SKILL.md']).toContain('v2')
    const manual = await t.agents.upsertSkill(asUser(OWNER), WS, { name: 'm', description: '', files: { 'SKILL.md': 'x' }, source: { kind: 'manual' } })
    await expect(dir(t).refreshSkill(asUser(OWNER), manual.id)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('parses front matter and classifies URLs', () => {
    expect(readFrontMatter('---\nname: a\ndescription: \'b c\'\n---\nbody')).toEqual({ name: 'a', description: 'b c' })
    expect(classifyUrl('https://github.com/o/r/blob/v1/x/SKILL.md')).toEqual({ kind: 'github', owner: 'o', repo: 'r', ref: 'v1', path: 'x' })
    expect(classifyUrl('https://github.com/o/r')).toMatchObject({ kind: 'github', ref: 'HEAD', path: '' })
  })
})

describe('lifecycle', () => {
  it('removes ctx.teamAgents when its fiber is disposed (HMR safety)', async () => {
    const t = await boot()
    expect(t.ctx.get('teamAgents')).toBeDefined()
    await t.fibers.agents.dispose()
    expect(t.ctx.get('teamAgents')).toBeUndefined()
    // Dependants that inject teamAgents (the run queue) go inactive with it.
    expect(t.ctx.get('teamRuns')).toBeUndefined()
  })
})
