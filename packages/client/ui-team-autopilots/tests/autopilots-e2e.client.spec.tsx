// @vitest-environment jsdom
/**
 * Autopilots page over the real `/api/team/v1` handler (in-memory fakes) with
 * the live event stream: create a squad-assigned autopilot with a cron schedule
 * (preset, IANA zone, server next-run preview) and a filtered webhook, see the
 * webhook URL once, replay a delivery, run now, pause/resume, surface an
 * auto-pause, rotate the URL, set the signing secret, edit, and archive.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { liveClient, startWebHarness, teamHook, type WebHarness } from '../../ui-team-client/tests/harness.client.ts'
import { AutopilotsPage, type AutopilotsPageProps } from '../src/client/AutopilotsPage.tsx'
import { en } from '../src/client/locales.ts'
import { assigneeFromKey, cronLooksValid, filtersFromText, filtersToText, formatInstant } from '../src/client/format.ts'

let h: WebHarness
let token: string
let userId: string
let wsId: string
let squadId: string

beforeAll(async () => {
  h = await startWebHarness()
  const ada = h.team.addUser('Ada')
  token = ada.token
  userId = ada.user.id
  wsId = h.team.addWorkspace(ada.user, 'acme', 'ACME').id
  const agent = await h.call(token, 'POST', `/workspaces/${wsId}/agents`, { name: 'Builder', provider: 'dsh', access: { mode: 'workspace' } })
  const squad = await h.call(token, 'POST', `/workspaces/${wsId}/squads`, { name: 'Night shift', leaderAgentId: agent.json.id, members: [] })
  squadId = squad.json.id
  await h.call(token, 'POST', `/workspaces/${wsId}/projects`, { name: 'Website' })
})
afterAll(async () => { await h.close() })
afterEach(() => { cleanup() })

describe('autopilot format helpers', () => {
  it('round-trips filters, checks cron shape, and renders instants in a zone', () => {
    const filters = filtersFromText('pull_request: opened, reopened\n\npush')
    expect(filters).toEqual([{ event: 'pull_request', actions: ['opened', 'reopened'] }, { event: 'push', actions: [] }])
    expect(filtersToText(filters)).toBe('pull_request: opened, reopened\npush')
    expect(cronLooksValid('0 9 * * 1-5')).toBe(true)
    expect(cronLooksValid('0 9 * *')).toBe(false)
    expect(formatInstant('2026-10-10T01:00:00.000Z', 'Asia/Shanghai')).toBe('2026-10-10 09:00 (Asia/Shanghai)')
    expect(formatInstant('nope', 'UTC')).toBe('nope')
    expect(assigneeFromKey('member:u1')).toBeNull()
  })
})

describe('team autopilots page', () => {
  it('creates, runs, pauses, rotates, edits, and archives an autopilot', async () => {
    const client = liveClient(h.base, token)
    const props = { useTeam: teamHook(client), client, t: makeTranslate(en), openIssue: vi.fn() } as unknown as AutopilotsPageProps
    const view = render(<AutopilotsPage {...props} />)
    await act(async () => { await client.start() })
    await screen.findByText('Live')
    expect(screen.getByText('No autopilots yet.')).toBeTruthy()

    // ── create ──
    fireEvent.click(screen.getByRole('button', { name: 'New autopilot' }))
    const form = screen.getByRole('form', { name: 'New autopilot' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Nightly triage' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Runbook' }), { target: { value: 'Triage new bugs.' } })
    fireEvent.change(within(form).getByRole('combobox', { name: 'Assignee' }), { target: { value: `squad:${squadId}` } })
    fireEvent.change(within(form).getByRole('combobox', { name: 'Project' }), { target: { value: client.state.getSnapshot().projects[0]?.id } })
    fireEvent.click(within(form).getByRole('radio', { name: 'Run only (no issue)' }))

    fireEvent.click(within(form).getByRole('button', { name: 'Add schedule' }))
    const schedule = within(form).getByRole('listitem', { name: 'Schedule' })
    expect((within(schedule).getByRole('textbox', { name: /Cron/ }) as HTMLInputElement).value).toBe('0 9 * * *')
    fireEvent.change(within(schedule).getByRole('combobox', { name: 'Preset' }), { target: { value: 'hourly' } })
    expect((within(schedule).getByRole('textbox', { name: /Cron/ }) as HTMLInputElement).value).toBe('0 * * * *')
    fireEvent.change(within(schedule).getByRole('combobox', { name: 'Time zone' }), { target: { value: 'Asia/Shanghai' } })
    await waitFor(() => {
      expect(within(schedule).getAllByRole('listitem').map(li => li.textContent)[0]).toBe('2026-10-10 09:00 (Asia/Shanghai)')
    })
    expect(within(schedule).getAllByRole('listitem')).toHaveLength(5)

    fireEvent.change(within(schedule).getByRole('textbox', { name: /Cron/ }), { target: { value: '0 * *' } })
    expect(within(schedule).getByRole('alert').textContent).toBe('A cron expression has five fields.')
    expect((within(form).getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(schedule).getByRole('textbox', { name: /Cron/ }), { target: { value: '0 * * * *' } })

    fireEvent.click(within(form).getByRole('button', { name: 'Add webhook' }))
    const hook = within(form).getByRole('listitem', { name: 'Webhook' })
    fireEvent.change(within(hook).getByRole('textbox', { name: /Event filters/ }), { target: { value: 'pull_request: opened, reopened' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }))

    const detail = await screen.findByRole('region', { name: 'Nightly triage' })
    const url = within(detail).getByTestId('webhook-url').textContent ?? ''
    expect(url).toMatch(new RegExp(`^${h.base.replace(/\/v1$/, '')}/hooks/autopilot/[0-9a-f]{32}$`))
    expect(within(detail).getByText('Copy it now: the URL is not shown again.')).toBeTruthy()
    const autopilotId = client.state.getSnapshot().autopilots[0]?.id ?? ''
    const stored = (await h.call(token, 'GET', `/workspaces/${wsId}/autopilots/${autopilotId}`)).json
    expect(stored.assignee).toEqual({ kind: 'squad', squadId })
    expect(stored.mode).toBe('run_only')
    expect(stored.triggers.map((tr: { kind: string; cron?: string; timeZone?: string }) => [tr.kind, tr.cron, tr.timeZone]))
      .toEqual([['schedule', '0 * * * *', 'Asia/Shanghai'], ['webhook', undefined, undefined]])
    expect(stored.triggers[1].filters).toEqual([{ event: 'pull_request', actions: ['opened', 'reopened'] }])
    expect(within(detail).getByText('Night shift')).toBeTruthy()
    expect(within(detail).getByText('Website')).toBeTruthy()
    await waitFor(() => { expect(within(detail).getByText('Next run: 2026-10-12 09:00 (Asia/Shanghai)')).toBeTruthy() })

    // ── deliveries, replay, run now ──
    const deliveries = await within(detail).findByRole('table', { name: 'Webhook deliveries' })
    expect(within(deliveries).getByText('ping')).toBeTruthy()
    fireEvent.click(within(deliveries).getByRole('button', { name: 'Replay' }))
    await within(detail).findByText('Replayed.')
    fireEvent.click(within(detail).getByRole('button', { name: 'Run now' }))
    await waitFor(() => { expect(within(detail).getAllByTestId('autopilot-run')).toHaveLength(2) })
    expect(within(detail).getAllByTestId('autopilot-run').map(r => r.children[1]?.textContent)).toEqual(['Manual', 'Replay'])

    // ── pause / resume / auto-pause ──
    fireEvent.click(within(detail).getByRole('button', { name: 'Pause' }))
    await waitFor(() => { expect(within(detail).getByTestId('autopilot-status').textContent).toBe('Paused') })
    expect(within(detail).getByText('Paused by hand. Resume to fire again.')).toBeTruthy()
    expect((await h.call(token, 'GET', `/workspaces/${wsId}/autopilots/${autopilotId}`)).json.status).toBe('paused')
    fireEvent.click(within(detail).getByRole('button', { name: 'Resume' }))
    await waitFor(() => { expect(within(detail).getByTestId('autopilot-status').textContent).toBe('Active') })

    await h.team.services.teamAutopilots.update({ kind: 'user', userId }, autopilotId, { status: 'paused', pausedReason: '3 consecutive failures' })
    await waitFor(() => { expect(within(detail).getByRole('status').textContent).toBe('Auto-paused: 3 consecutive failures') })
    expect(within(screen.getByRole('navigation')).getByText('Auto-paused: 3 consecutive failures')).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: 'Resume' }))
    await waitFor(() => { expect(within(detail).queryByText(/Auto-paused/)).toBeNull() })

    // ── rotate the URL, set the signing secret ──
    const webhook = within(detail).getByRole('listitem', { name: 'Webhook' })
    fireEvent.click(within(webhook).getByRole('button', { name: 'Rotate URL' }))
    fireEvent.click(within(within(webhook).getByRole('alertdialog')).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => { expect(within(webhook).getByTestId('webhook-url').textContent).not.toBe(url) })
    const rotated = within(webhook).getByTestId('webhook-url').textContent ?? ''
    const hint = client.state.getSnapshot().autopilots[0]?.triggers.find(tr => tr.kind === 'webhook')
    expect(hint?.kind === 'webhook' && rotated.endsWith(hint.tokenHint)).toBe(true)

    expect(within(webhook).getByText('No signing secret: requests are not verified.')).toBeTruthy()
    fireEvent.change(within(webhook).getByLabelText(/Signing secret/), { target: { value: 'supersecret' } })
    fireEvent.click(within(webhook).getByRole('button', { name: 'Set secret' }))
    await within(webhook).findByText('A signing secret is set.')

    // ── edit keeps the webhook trigger (and its token) ──
    const triggerIds = stored.triggers.map((tr: { id: string }) => tr.id)
    fireEvent.click(within(detail).getByRole('button', { name: 'Edit' }))
    const editor = screen.getByRole('form', { name: 'Edit' })
    expect((within(editor).getByRole('textbox', { name: /Event filters/ }) as HTMLTextAreaElement).value).toBe('pull_request: opened, reopened')
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Name' }), { target: { value: 'Nightly bug triage' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }))
    const edited = await screen.findByRole('region', { name: 'Nightly bug triage' })
    const after = (await h.call(token, 'GET', `/workspaces/${wsId}/autopilots/${autopilotId}`)).json
    expect(after.triggers.map((tr: { id: string }) => tr.id)).toEqual(triggerIds)
    expect(after.triggers[1].signingSecretRef).not.toBeNull()

    // A fresh page session no longer shows the clear URL, only its hint.
    view.unmount()
    render(<AutopilotsPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /Nightly bug triage/ }))
    const fresh = await screen.findByRole('region', { name: 'Nightly bug triage' })
    expect(within(fresh).queryByTestId('webhook-url')).toBeNull()
    expect(within(fresh).getByText(/^Hidden \(ends in …/)).toBeTruthy()
    expect(edited.isConnected).toBe(false)

    // ── archive ──
    fireEvent.click(within(fresh).getByRole('button', { name: 'Archive' }))
    fireEvent.click(within(within(fresh).getByRole('alertdialog')).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => { expect(within(fresh).getByTestId('autopilot-status').textContent).toBe('Archived') })
    expect(screen.queryAllByTestId('autopilot-row')).toHaveLength(0)
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'all' } })
    expect(screen.getAllByTestId('autopilot-row')).toHaveLength(1)
    client.dispose()
  })
})
