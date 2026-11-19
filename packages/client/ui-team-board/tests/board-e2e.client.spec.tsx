// @vitest-environment jsdom
/**
 * Web e2e over the real `/api/team/v1` handler (ephemeral HTTP server on the
 * in-memory fakes): create an issue on the board, assign an agent in the issue
 * detail, and the agent's run appears in the execution log.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { bearerClient, startWebHarness, teamHook, type WebHarness } from '../../ui-team-client/tests/harness.client.ts'
import { BoardPage, type BoardPageProps } from '../src/client/BoardPage.tsx'
import { en } from '../src/client/locales.ts'

let h: WebHarness
let token: string
let agentId: string

beforeAll(async () => {
  h = await startWebHarness()
  const ada = h.team.addUser('Ada')
  token = ada.token
  const ws = h.team.addWorkspace(ada.user, 'acme', 'ACME')
  h.team.addRuntime(ws.id, ada.user.id, ['deepseek/deepseek-chat'])
  const agent = await h.call(token, 'POST', `/workspaces/${ws.id}/agents`, { name: 'Builder', provider: 'dsh', access: { mode: 'workspace' } })
  expect(agent.status).toBe(201)
  agentId = agent.json.id
})

afterAll(async () => { await h.close() })
afterEach(() => { cleanup() })

function mount(client: ReturnType<typeof bearerClient>) {
  const props = { useTeam: teamHook(client), client, t: makeTranslate(en) } as unknown as BoardPageProps
  return render(<BoardPage {...props} />)
}

describe('team board web e2e', () => {
  it('create issue → assign agent → run appears', async () => {
    const client = bearerClient(h.base, token)
    mount(client)
    await act(async () => { await client.start() })

    fireEvent.click(await screen.findByRole('button', { name: 'New issue' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Issue title' }), { target: { value: 'Fix the login bug' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    // The new issue lands on the board and opens in the detail pane.
    const detail = await screen.findByRole('complementary', { name: 'ACME-1' })
    expect(screen.getAllByTestId('issue-card')).toHaveLength(1)
    expect(within(detail).getByText('No agent has run on this issue yet.')).toBeTruthy()

    fireEvent.change(within(detail).getByRole('combobox', { name: 'Assignee' }), { target: { value: `agent:${agentId}` } })

    const row = await within(detail).findByTestId('run-row')
    expect(row.textContent).toContain('Builder')
    expect(row.getAttribute('data-status')).toBe('queued')
    await waitFor(() => { expect(client.state.getSnapshot().runs.some(r => r.agentId === agentId)).toBe(true) })

    // The server agrees: the issue is assigned and its run is queued.
    const issues = await h.call(token, 'GET', `/workspaces/${client.state.getSnapshot().workspaceId}/issues`)
    expect(issues.json.items[0].assignee).toEqual({ kind: 'agent', agentId })
    client.dispose()
  })
})
