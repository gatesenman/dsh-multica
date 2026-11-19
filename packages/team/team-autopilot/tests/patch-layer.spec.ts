/** The WS-D team profile layer mounts exactly the WS-D plugins, each in its documented plugin form. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'
import * as TeamVcs from '@deepseek-ai/dsh-team-vcs'
import * as Gitea from '@deepseek-ai/dsh-team-vcs-gitea'
import * as GitHub from '@deepseek-ai/dsh-team-vcs-github'
import * as GitLab from '@deepseek-ai/dsh-team-vcs-gitlab'
import * as Autopilot from '../src/index.ts'

const patchPath = join(import.meta.dirname, '../../../bundle/team-app/patches/ws-d.patch.yml')

describe('ws-d.patch.yml', () => {
  it('inserts the autopilot, vcs, and three provider rows', () => {
    const layer = load(readFileSync(patchPath, 'utf8')) as { insert: { id: string; name: string; config?: unknown }[] }[]
    expect(layer).toHaveLength(1)
    expect(layer[0]!.insert.map(row => [row.id, row.name])).toEqual([
      ['team-autopilot', '@deepseek-ai/dsh-team-autopilot'],
      ['team-vcs', '@deepseek-ai/dsh-team-vcs'],
      ['team-vcs-github', '@deepseek-ai/dsh-team-vcs-github'],
      ['team-vcs-gitlab', '@deepseek-ai/dsh-team-vcs-gitlab'],
      ['team-vcs-gitea', '@deepseek-ai/dsh-team-vcs-gitea'],
    ])
    expect(Autopilot.TeamAutopilotServiceImpl.Config(layer[0]!.insert[0]!.config as Autopilot.Config)).toEqual({ scheduler: true })
  })

  it('service packages default-export their Service; provider packages are function plugins without a default', () => {
    expect(Autopilot.default.inject).toEqual(['storageDomain', 'webServer', 'credentials'])
    expect(TeamVcs.default.inject).toEqual(['storageDomain', 'webServer', 'credentials'])
    for (const provider of [GitHub, GitLab, Gitea]) {
      expect(provider).not.toHaveProperty('default')
      expect(provider.inject).toEqual(['teamVcs', 'credentials'])
      expect(typeof provider.apply).toBe('function')
    }
  })
})
