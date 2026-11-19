// @vitest-environment jsdom
/**
 * Inbox page over the real `/api/team/v1` handler with the live event stream:
 * items another member's activity produces are merged per issue, filtered,
 * marked read, archived and restored, and open their issue on the board.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { liveClient, startWebHarness, teamHook, type WebHarness } from '../../ui-team-client/tests/harness.client.ts'
import { InboxPage, type InboxPageProps } from '../src/client/InboxPage.tsx'
import { en } from '../src/client/locales.ts'
import { groupInbox } from '../src/client/format.ts'

let h: WebHarness
let ada: string
let bob: string
let wsId: string
let issueA: string
let issueB: string

beforeAll(async () => {
  h = await startWebHarness()
  const a = h.team.addUser('Ada')
  const b = h.team.addUser('Bob')
  ada = a.token
  bob = b.token
  wsId = h.team.addWorkspace(a.user, 'acme', 'ACME', [{ user: b.user, role: 'member' }]).id
  issueA = (await h.call(ada, 'POST', `/workspaces/${wsId}/issues`, { title: 'Login bug' })).json.id
  issueB = (await h.call(ada, 'POST', `/workspaces/${wsId}/issues`, { title: 'Pricing page' })).json.id
  await h.call(bob, 'POST', `/workspaces/${wsId}/issues/${issueA}/comments`, { body: 'Repro attached' })
  await h.call(bob, 'POST', `/workspaces/${wsId}/issues/${issueA}/comments`, { body: 'Also on Safari' })
  await h.call(bob, 'PATCH', `/workspaces/${wsId}/issues/${issueB}`, { status: 'in_progress' })
})
afterAll(async () => { await h.close() })
afterEach(() => { cleanup() })

describe('groupInbox', () => {
  it('keeps issue-less items apart and newest groups first', () => {
    const item = (id: string, issueId: string | null, at: string) =>
      ({ id, issueId, at, read: false, reason: 'autopilot_paused', summary: id }) as never
    const groups = groupInbox([item('1', null, '2026-01-01'), item('2', null, '2026-01-03'), item('3', 'iss', '2026-01-02')], [],
      { unreadOnly: false, reason: null, text: '' })
    expect(groups.map(g => g.key)).toEqual(['item:2', 'iss', 'item:1'])
  })
})

describe('team inbox page', () => {
  it('merges per issue, streams new items, filters, marks read, archives, and opens the issue', async () => {
    const client = liveClient(h.base, ada)
    const openIssue = vi.fn()
    const props = { useTeam: teamHook(client), client, t: makeTranslate(en), openIssue } as unknown as InboxPageProps
    render(<InboxPage {...props} />)
    await act(async () => { await client.start() })
    await screen.findByText('Live')

    const groupA = () => screen.getByRole('listitem', { name: 'ACME-1 Login bug' })
    const groupB = () => screen.getByRole('listitem', { name: 'ACME-2 Pricing page' })
    expect(screen.getAllByTestId('inbox-group')).toHaveLength(2)
    expect(within(groupA()).getByText('2 updates')).toBeTruthy()
    expect(within(groupA()).getByText('Also on Safari')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Unread (3)' })).toBeTruthy()

    // A new item for issue B arrives live and merges into its group.
    await h.call(bob, 'POST', `/workspaces/${wsId}/issues/${issueB}/comments`, { body: 'Draft copy ready' })
    await waitFor(() => { expect(within(groupB()).getByText('2 updates')).toBeTruthy() })
    expect(within(groupB()).getByText('Draft copy ready')).toBeTruthy()

    fireEvent.click(within(groupA()).getByRole('button', { name: 'Show updates' }))
    expect(within(groupA()).getByText('Repro attached')).toBeTruthy()

    fireEvent.change(screen.getByRole('combobox', { name: 'Reason' }), { target: { value: 'status' } })
    expect(screen.getAllByTestId('inbox-group').map(g => g.getAttribute('aria-label'))).toEqual(['ACME-2 Pricing page'])
    fireEvent.change(screen.getByRole('combobox', { name: 'Reason' }), { target: { value: '' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter inbox' }), { target: { value: 'login' } })
    expect(screen.getAllByTestId('inbox-group')).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter inbox' }), { target: { value: '' } })

    fireEvent.click(within(groupA()).getByRole('button', { name: 'Mark read' }))
    await waitFor(() => { expect(screen.getAllByTestId('inbox-group')).toHaveLength(1) })
    const server = await h.call(ada, 'GET', `/workspaces/${wsId}/inbox`)
    const itemsOfA = (server.json.items as { issueId: string; read: boolean }[]).filter(i => i.issueId === issueA)
    expect(itemsOfA.map(i => i.read)).toEqual([true, true])

    fireEvent.click(screen.getByRole('tab', { name: 'All' }))
    expect(screen.getAllByTestId('inbox-group')).toHaveLength(2)
    expect(within(groupA()).getByRole('button', { name: 'Mark unread' })).toBeTruthy()

    fireEvent.click(within(groupB()).getByRole('button', { name: 'Archive' }))
    await waitFor(() => { expect(screen.getAllByTestId('inbox-group')).toHaveLength(1) })
    fireEvent.click(screen.getByRole('tab', { name: 'Archived' }))
    await waitFor(() => { expect(screen.getAllByTestId('inbox-group')).toHaveLength(1) })
    fireEvent.click(within(groupB()).getByRole('button', { name: 'Move to inbox' }))
    await waitFor(() => { expect(screen.getByText('No archived items.')).toBeTruthy() })
    fireEvent.click(screen.getByRole('tab', { name: 'All' }))
    expect(screen.getAllByTestId('inbox-group')).toHaveLength(2)

    fireEvent.click(within(groupA()).getByRole('button', { name: 'Open on board' }))
    expect(openIssue).toHaveBeenCalledWith(issueA)
    client.dispose()
  })
})
