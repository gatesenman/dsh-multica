// @vitest-environment jsdom
/**
 * Agent chat page over the real `/api/team/v1` handler with the live event
 * stream: start a chat with project context (and change it afterwards), send a message, watch the run's
 * transcript stream in (text and tool calls) until the reply lands, `/clear`
 * the context and see the boundary, `/new` into a fresh chat, and archive.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { liveClient, startWebHarness, teamHook, type WebHarness } from '../../ui-team-client/tests/harness.client.ts'
import { ChatPage, type ChatPageProps } from '../src/client/ChatPage.tsx'
import { en } from '../src/client/locales.ts'
import { parseComposer, pendingRunIds, streamedReply } from '../src/client/format.ts'

let h: WebHarness
let token: string
let wsId: string
let agentId: string
let projectId: string
const at = '2026-10-10T01:00:00.000Z'

beforeAll(async () => {
  h = await startWebHarness()
  const ada = h.team.addUser('Ada')
  token = ada.token
  wsId = h.team.addWorkspace(ada.user, 'acme', 'ACME').id
  agentId = (await h.call(token, 'POST', `/workspaces/${wsId}/agents`, { name: 'Builder', provider: 'dsh', access: { mode: 'workspace' } })).json.id
  projectId = (await h.call(token, 'POST', `/workspaces/${wsId}/projects`, { name: 'Website' })).json.id
})
afterAll(async () => { await h.close() })
afterEach(() => { cleanup() })

describe('chat format helpers', () => {
  it('parses composer commands and folds a run transcript', () => {
    expect(parseComposer(' /clear ')).toEqual({ kind: 'clear' })
    expect(parseComposer('/new  ship it')).toEqual({ kind: 'new', text: 'ship it' })
    expect(parseComposer('/issue no')).toEqual({ kind: 'message', text: '/issue no' })
    const reply = streamedReply([
      { type: 'assistant-text', text: 'a', at }, { type: 'tool-call', callId: 'c', name: 'grep', input: {}, at },
      { type: 'tool-result', callId: 'c', ok: false, output: '', at }, { type: 'error', message: 'boom', at }, { type: 'assistant-text', text: 'b', at },
    ])
    expect(reply).toEqual({ text: 'ab', tools: [{ callId: 'c', name: 'grep', ok: false }], error: 'boom' })
    const msg = (runId: string | null, kind: 'member' | 'agent') => ({ runId, author: { kind } }) as never
    expect(pendingRunIds([msg('r1', 'member'), msg('r2', 'member'), msg('r1', 'agent'), msg(null, 'member')])).toEqual(['r2'])
  })
})

describe('team chat page', () => {
  it('chats with an agent over a live stream, clears context, and starts a new chat', async () => {
    const client = liveClient(h.base, token)
    const props = { useTeam: teamHook(client), client, t: makeTranslate(en) } as unknown as ChatPageProps
    render(<ChatPage {...props} />)
    await act(async () => { await client.start() })
    await screen.findByText('Live')
    expect(screen.getByText('No chats yet.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    const form = screen.getByRole('form', { name: 'New chat' })
    expect((within(form).getByRole('combobox', { name: 'Agent' }) as HTMLSelectElement).value).toBe(agentId)
    fireEvent.change(within(form).getByRole('combobox', { name: 'Project context' }), { target: { value: projectId } })
    fireEvent.click(within(form).getByRole('button', { name: 'Start chat' }))
    const thread = await screen.findByRole('region', { name: 'Chat with Builder' })
    const projectSelect = within(thread).getByRole('combobox', { name: 'Project context' }) as HTMLSelectElement
    expect(projectSelect.value).toBe(projectId)
    expect(projectSelect.selectedOptions[0]?.textContent).toBe('Website')
    const chatId = client.state.getSnapshot().chats[0]?.id ?? ''
    expect((await h.call(token, 'GET', `/workspaces/${wsId}/chats/${chatId}`)).json.projectId).toBe(projectId)

    // ── the project context can be changed after creation (contracts v3) ──
    fireEvent.change(projectSelect, { target: { value: '' } })
    await waitFor(async () => { expect((await h.call(token, 'GET', `/workspaces/${wsId}/chats/${chatId}`)).json.projectId).toBeNull() })
    await waitFor(() => { expect(projectSelect.value).toBe('') })
    fireEvent.change(projectSelect, { target: { value: projectId } })
    await waitFor(async () => { expect((await h.call(token, 'GET', `/workspaces/${wsId}/chats/${chatId}`)).json.projectId).toBe(projectId) })
    await waitFor(() => { expect(projectSelect.value).toBe(projectId) })

    // ── send with Enter; the reply streams from the run transcript ──
    const composer = within(thread).getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'Hello' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    await waitFor(() => { expect(within(thread).getAllByTestId('chat-message').map(m => m.textContent)).toEqual(['YouHello']) })
    const pending = await within(thread).findByTestId('pending-reply')
    expect(pending.textContent).toContain('Waiting for the agent (queued)')
    const runId = client.state.getSnapshot().chatMessages[chatId]?.[0]?.runId ?? ''
    expect(runId).not.toBe('')

    const { teamRuns, teamChat } = h.team.services
    await teamRuns.markRunning(runId, { workdir: '/tmp/w', backendSessionRef: null })
    await teamRuns.appendEvents(runId, [{ type: 'assistant-text', text: 'Hi **there**', at }, { type: 'tool-call', callId: 'c1', name: 'read_file', input: {}, at }])
    await waitFor(() => { expect(within(pending).getByText('there').tagName).toBe('STRONG') })
    expect(within(pending).getByText('read_file · running')).toBeTruthy()
    expect(pending.getAttribute('aria-busy')).toBe('true')
    await teamRuns.appendEvents(runId, [{ type: 'tool-result', callId: 'c1', ok: true, output: '', at }, { type: 'assistant-text', text: ' — how can I help?', at }])
    await waitFor(() => { expect(within(pending).getByText('read_file · done')).toBeTruthy() })
    await waitFor(() => { expect(pending.textContent).toContain('— how can I help?') })

    await teamChat.appendReply(chatId, { kind: 'agent', agentId, runId }, 'Hi **there** — how can I help?', runId)
    await teamRuns.complete(runId, { resultSummary: null, usage: null, backendSessionRef: null })
    await waitFor(() => { expect(within(thread).queryByTestId('pending-reply')).toBeNull() })
    const reply = within(thread).getAllByTestId('chat-message')[1]
    expect(reply?.getAttribute('data-author')).toBe('agent')
    expect(reply === undefined ? null : within(reply).getByText('there').tagName).toBe('STRONG')

    // ── /clear sets the boundary; later messages sit below it ──
    fireEvent.change(composer, { target: { value: '/clear' } })
    fireEvent.click(within(thread).getByRole('button', { name: 'Send' }))
    await within(thread).findByRole('separator')
    expect((await h.call(token, 'GET', `/workspaces/${wsId}/chats/${chatId}`)).json.contextStartIndex).toBe(2)
    expect(client.state.getSnapshot().chatMessages[chatId]).toHaveLength(2)
    fireEvent.change(composer, { target: { value: 'Second topic' } })
    fireEvent.click(within(thread).getByRole('button', { name: 'Send' }))
    await waitFor(() => { expect(within(thread).getAllByTestId('chat-message')).toHaveLength(3) })
    const order = [...(within(thread).getByRole('list', { name: 'Messages' }).children)].map(el => el.getAttribute('role') ?? el.getAttribute('data-testid'))
    expect(order).toEqual(['chat-message', 'chat-message', 'separator', 'chat-message', 'pending-reply'])

    // ── /new opens a fresh chat with the same agent and project, and sends the rest ──
    fireEvent.change(composer, { target: { value: '/new Fresh start' } })
    fireEvent.click(within(thread).getByRole('button', { name: 'Send' }))
    await waitFor(() => { expect(screen.getAllByTestId('chat-row')).toHaveLength(2) })
    const fresh = client.state.getSnapshot().chats[0]
    expect(fresh?.id).not.toBe(chatId)
    expect(fresh?.projectId).toBe(projectId)
    const freshThread = await screen.findByRole('region', { name: 'Chat with Builder' })
    await waitFor(() => { expect(within(freshThread).getAllByTestId('chat-message').map(m => m.textContent)).toEqual(['YouFresh start']) })
    expect(within(freshThread).queryByRole('separator')).toBeNull()

    fireEvent.click(within(freshThread).getByRole('button', { name: 'Archive' }))
    await waitFor(() => { expect(screen.getAllByTestId('chat-row')).toHaveLength(1) })
    expect(screen.getByText('Pick a chat or start a new one.')).toBeTruthy()
    client.dispose()
  })
})
