import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RunAssignment } from '@deepseek-ai/dsh-team-contracts'
import { classifyAgentError, materializeSkills, SKILL_MARKER, WorkdirManager } from '../src/index.ts'

function assignment(workdir: RunAssignment['workdir'], runId = 'run_1'): RunAssignment {
  return { run: { id: runId, workspaceId: 'ws_1' }, workdir } as unknown as RunAssignment
}

describe('WorkdirManager', () => {
  it('creates fresh per-run directories and serializes a shared local directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wsc-wd-'))
    const manager = new WorkdirManager({ root: join(root, 'w'), lockDir: join(root, 'locks'), lockPollMs: 10 })
    const fresh = await manager.prepare(assignment({ kind: 'fresh' }), async () => {}, new AbortController().signal)
    expect(fresh.path).toBe(join(root, 'w', 'ws_1', 'run_1'))
    expect(existsSync(fresh.path)).toBe(true)
    await fresh.release()

    const shared = join(root, 'shared')
    mkdirSync(shared)
    const first = await manager.prepare(assignment({ kind: 'local-directory', path: shared }, 'run_a'), async () => {}, new AbortController().signal)
    const waits: string[] = []
    const second = manager.prepare(assignment({ kind: 'local-directory', path: shared }, 'run_b'), async (path) => { waits.push(path) }, new AbortController().signal)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(waits).toEqual([shared])
    await first.release()
    const lease = await second
    expect(lease.path).toBe(shared)
    await lease.release()

    await expect(manager.prepare(assignment({ kind: 'local-directory', path: 'relative' }), async () => {}, new AbortController().signal))
      .rejects.toThrow()
  })

  it('aborts a lock wait on cancellation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wsc-wd-'))
    const manager = new WorkdirManager({ root: join(root, 'w'), lockDir: join(root, 'locks'), lockPollMs: 10 })
    const held = await manager.prepare(assignment({ kind: 'local-directory', path: root }, 'a'), async () => {}, new AbortController().signal)
    const controller = new AbortController()
    const waiting = manager.prepare(assignment({ kind: 'local-directory', path: root }, 'b'), async () => { controller.abort() }, controller.signal)
    await expect(waiting).rejects.toThrow()
    await held.release()
  })
})

describe('materializeSkills', () => {
  it('writes text and base64 files under the backend skill directory and leaves foreign skills alone', async () => {
    const workdir = mkdtempSync(join(tmpdir(), 'wsc-skill-'))
    mkdirSync(join(workdir, '.dsh/skills/mine'), { recursive: true })
    writeFileSync(join(workdir, '.dsh/skills/mine/SKILL.md'), 'user-owned')
    const skills = [
      { id: 'sk1', name: 'review', files: { 'SKILL.md': '# Review', 'bin/tool.b64': Buffer.from([1, 2, 3]).toString('base64') } },
      { id: 'sk2', name: 'mine', files: { 'SKILL.md': 'overwrite?' } },
    ]
    const result = await materializeSkills(workdir, '.dsh/skills', skills as never)
    expect(readFileSync(join(workdir, '.dsh/skills/review/SKILL.md'), 'utf8')).toBe('# Review')
    expect([...readFileSync(join(workdir, '.dsh/skills/review/bin/tool'))]).toEqual([1, 2, 3])
    expect(existsSync(join(workdir, '.dsh/skills/review', SKILL_MARKER))).toBe(true)
    expect(readFileSync(join(workdir, '.dsh/skills/mine/SKILL.md'), 'utf8')).toBe('user-owned')
    await expect(materializeSkills(workdir, '.dsh/skills', [{ id: 'e', name: 'evil', files: { 'SKILL.md': '', '../../escape.md': 'x' } }] as never))
      .rejects.toThrow()
    expect(existsSync(join(workdir, 'escape.md'))).toBe(false)
    expect(result.skipped).toEqual(expect.arrayContaining(['mine']))
  })
})

describe('classifyAgentError', () => {
  it.each([
    ['Error: 401 Unauthorized - invalid api key', 'agent_error.provider_auth_or_access'],
    ['429 Too Many Requests: rate limit exceeded', 'agent_error.provider_capacity_or_rate_limit'],
    ['You exceeded your current quota', 'agent_error.provider_quota_limit'],
    ['prompt is too long: 250000 tokens > 200000 maximum', 'agent_error.context_overflow'],
    ['model "gpt-9" not found', 'agent_error.model_not_found_or_unavailable'],
    ['502 Bad Gateway', 'agent_error.provider_server_error'],
    ['fetch failed: ECONNRESET', 'agent_error.provider_network'],
    ['something odd', 'agent_error.unknown'],
  ])('%s → %s', (text, reason) => {
    expect(classifyAgentError(text)).toBe(reason)
  })
})
