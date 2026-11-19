// @vitest-environment jsdom
/** Agents page over the real `/api/team/v1` handler: create an agent with Access and a model from the runtime picker. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { bearerClient, startWebHarness, teamHook, type WebHarness } from '../../ui-team-client/tests/harness.client.ts'
import { AgentsPage, type AgentsPageProps } from '../src/client/AgentsPage.tsx'
import { en } from '../src/client/locales.ts'

let h: WebHarness
let token: string
let wsId: string

beforeAll(async () => {
  h = await startWebHarness()
  const ada = h.team.addUser('Ada')
  token = ada.token
  const ws = h.team.addWorkspace(ada.user, 'acme', 'ACME')
  wsId = ws.id
  h.team.addRuntime(ws.id, ada.user.id, ['deepseek/deepseek-chat'])
})
afterAll(async () => { await h.close() })
afterEach(() => { cleanup() })

describe('team agents page', () => {
  it('creates an agent with workspace Access and a picked model', async () => {
    const client = bearerClient(h.base, token)
    const props = { useTeam: teamHook(client), client, t: makeTranslate(en) } as unknown as AgentsPageProps
    render(<AgentsPage {...props} />)
    await act(async () => { await client.start() })

    fireEvent.click(screen.getByRole('button', { name: 'New agent' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Reviewer' } })
    expect(document.querySelector('#team-agent-models option')?.getAttribute('value')).toBe('deepseek/deepseek-chat')
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'deepseek/deepseek-chat' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Everyone in the workspace' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => { expect(screen.getAllByTestId('agent-row')).toHaveLength(1) })
    const agents = await h.call(token, 'GET', `/workspaces/${wsId}/agents`)
    expect(agents.json.items[0]).toMatchObject({ name: 'Reviewer', model: 'deepseek/deepseek-chat', access: { mode: 'workspace' }, provider: 'dsh' })

    fireEvent.click(screen.getByRole('tab', { name: 'Runtimes' }))
    expect(screen.getByText(/1 models/)).toBeTruthy()
    client.dispose()
  })
})
