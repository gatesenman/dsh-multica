/**
 * HMR safety: disposing the board fiber unregisters `ctx.teamBoard`, removes
 * its `team/run-changed` listener, and closes its domain; a re-mount reopens
 * the same domain with the data intact.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Run } from '@deepseek-ai/dsh-team-contracts'
import TeamBoard from '../src/index.ts'
import { bootBoard, removeDir, waitFor, type BoardHarness } from './harness.ts'

let h: BoardHarness | undefined
afterEach(async () => {
  await h?.dispose()
  if (h) await removeDir(h.dir)
  h = undefined
})

describe('team-board HMR disposal', () => {
  it('removes the service and listener on dispose and re-mounts over the same data', async () => {
    h = await bootBoard()
    const owner = await h.user('o@example.com')
    const ws = await h.workspace(owner, 'hmr', 'HMR')
    const issue = await h.board.createIssue(owner.principal, ws.id, { title: 'Survives reload' })

    await h.boardFiber.dispose()
    expect(h.ctx.get('teamBoard')).toBeUndefined()
    // The run-failure listener left with the fiber: emitting is a no-op and cannot touch the closed domain.
    const run = {
      id: 'r', workspaceId: ws.id, agentId: 'a', trigger: { kind: 'assignment', issueId: issue.id }, status: 'failed',
    } as unknown as Run
    expect(() => h!.ctx.emit('team/run-changed', run, undefined)).not.toThrow()

    // The domain was closed: a fresh mount can open it again and sees the data.
    h.ctx.plugin(TeamBoard)
    const board = await waitFor(() => h!.ctx.get('teamBoard')) as TeamBoard
    expect(board.getIssue(issue.id)?.title).toBe('Survives reload')
    expect(board.inbox(owner.user.id, ws.id).items).toHaveLength(0)
    expect((await board.createIssue(owner.principal, ws.id, { title: 'next' })).number).toBe(2)
  })
})
