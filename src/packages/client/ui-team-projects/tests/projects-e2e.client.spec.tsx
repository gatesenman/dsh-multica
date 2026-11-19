// @vitest-environment jsdom
/**
 * Projects page over the real `/api/team/v1` handler (in-memory fakes) with the
 * live event stream: create a project with a Git resource, link an existing
 * issue, watch progress follow a server-side status change, edit the project,
 * and open a linked issue on the board.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { liveClient, startWebHarness, teamHook, type WebHarness } from '../../ui-team-client/tests/harness.client.ts'
import { ProjectsPage, type ProjectsPageProps } from '../src/client/ProjectsPage.tsx'
import { en } from '../src/client/locales.ts'
import { progressOf } from '../src/client/format.ts'

let h: WebHarness
let token: string
let wsId: string
let issueId: string

beforeAll(async () => {
  h = await startWebHarness()
  const ada = h.team.addUser('Ada')
  token = ada.token
  wsId = h.team.addWorkspace(ada.user, 'acme', 'ACME').id
  h.team.addRuntime(wsId, ada.user.id)
  const issue = await h.call(token, 'POST', `/workspaces/${wsId}/issues`, { title: 'Ship the landing page' })
  issueId = issue.json.id
})
afterAll(async () => { await h.close() })
afterEach(() => { cleanup() })

describe('progressOf', () => {
  it('uses done / (total − closed)', () => {
    const issue = (status: string) => ({ status }) as never
    expect(progressOf([issue('done'), issue('todo'), issue('cancelled')])).toEqual({
      total: 3, byCategory: { unstarted: 1, started: 0, done: 1, closed: 1 }, ratio: 0.5,
    })
    expect(progressOf([issue('cancelled')]).ratio).toBe(0)
  })
})

describe('team projects page', () => {
  it('create with a repo → link an issue → live progress → edit → open issue', async () => {
    const client = liveClient(h.base, token)
    const openIssue = vi.fn()
    const props = { useTeam: teamHook(client), client, t: makeTranslate(en), openIssue } as unknown as ProjectsPageProps
    render(<ProjectsPage {...props} />)
    await act(async () => { await client.start() })
    await screen.findByText('Live')

    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    const form = screen.getByRole('form', { name: 'New project' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Launch' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Add repository' }))
    fireEvent.change(within(form).getByRole('textbox', { name: 'Git URL' }), { target: { value: 'https://github.com/acme/site.git' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Branch or ref (optional)' }), { target: { value: 'main' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }))

    const detail = await screen.findByRole('region', { name: 'Launch' })
    expect(screen.getAllByTestId('project-row')).toHaveLength(1)
    expect(within(detail).getByTestId('resource').textContent).toContain('https://github.com/acme/site.git')
    const projects = await h.call(token, 'GET', `/workspaces/${wsId}/projects`)
    expect(projects.json.items[0]).toMatchObject({ name: 'Launch', resources: [{ kind: 'git', url: 'https://github.com/acme/site.git', ref: 'main' }] })
    const projectId: string = projects.json.items[0].id

    fireEvent.change(within(detail).getByRole('combobox', { name: 'Link an existing issue' }), { target: { value: issueId } })
    fireEvent.click(within(detail).getByRole('button', { name: 'Link' }))
    await waitFor(() => { expect(within(detail).getAllByTestId('project-issue')).toHaveLength(1) })
    expect(within(detail).getByTestId('progress-summary').textContent).toBe('0 of 1 done (0%)')

    // A status change made elsewhere arrives over the event stream.
    await h.call(token, 'PATCH', `/workspaces/${wsId}/issues/${issueId}`, { status: 'done' })
    await waitFor(() => { expect(within(detail).getByTestId('progress-summary').textContent).toBe('1 of 1 done (100%)') })
    expect(within(detail).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')

    // A new issue created from the project is linked to it.
    fireEvent.change(within(detail).getByRole('textbox', { name: 'New issue title' }), { target: { value: 'Write the copy' } })
    fireEvent.click(within(detail).getByRole('button', { name: 'Add issue' }))
    await waitFor(() => { expect(within(detail).getAllByTestId('project-issue')).toHaveLength(2) })
    expect(within(detail).getByTestId('progress-summary').textContent).toBe('1 of 2 done (50%)')

    fireEvent.click(within(detail).getByRole('button', { name: 'Open ACME-1 on the board' }))
    expect(openIssue).toHaveBeenCalledWith(issueId)

    fireEvent.click(within(detail).getByRole('button', { name: 'Edit' }))
    const edit = screen.getByRole('form', { name: 'Edit' })
    fireEvent.change(within(edit).getByRole('combobox', { name: 'Status' }), { target: { value: 'in_progress' } })
    fireEvent.change(within(edit).getByLabelText('Target date'), { target: { value: '2026-12-01' } })
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }))
    const updated = await screen.findByRole('region', { name: 'Launch' })
    expect(within(updated).getByText('In progress')).toBeTruthy()
    const saved = await h.call(token, 'GET', `/workspaces/${wsId}/projects/${projectId}`)
    expect(saved.json).toMatchObject({ status: 'in_progress', targetDate: '2026-12-01', resources: [{ kind: 'git', ref: 'main' }] })

    // Unlinking moves the issue out of the project.
    fireEvent.click(within(updated).getAllByRole('button', { name: 'Remove from project' })[0]!)
    await waitFor(() => { expect(within(updated).getAllByTestId('project-issue')).toHaveLength(1) })
    client.dispose()
  })
})
