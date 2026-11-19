// @vitest-environment jsdom
/**
 * Team settings page over the real `/api/team/v1` handler (in-memory fakes):
 * members and roles with owner/admin rules and invitations; connecting a Git
 * host (webhook URL and secret shown once), its settings, webhook URL reveal,
 * webhook secret rotation, its repositories, and disconnect; installing an IM
 * bot bound to an agent, switching the agent, enable/disable, the member
 * binding list with bind/unbind, binding-code redemption, and uninstall.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { liveClient, startWebHarness, teamHook, type WebHarness } from '../../ui-team-client/tests/harness.client.ts'
import { SettingsPage, type SettingsPageProps } from '../src/client/SettingsPage.tsx'
import { en } from '../src/client/locales.ts'
import { canSetRole, formatAt } from '../src/client/format.ts'

let h: WebHarness
let ada: string
let lee: string
let wsId: string
let bobId: string
let miaId: string
let leeId: string
let builderId: string

beforeAll(async () => {
  h = await startWebHarness()
  const a = h.team.addUser('Ada')
  const bob = h.team.addUser('Bob')
  const mia = h.team.addUser('Mia')
  const l = h.team.addUser('Lee')
  ada = a.token
  lee = l.token
  leeId = l.user.id
  bobId = bob.user.id
  miaId = mia.user.id
  wsId = h.team.addWorkspace(a.user, 'acme', 'ACME', [
    { user: bob.user, role: 'admin' }, { user: mia.user, role: 'member' }, { user: l.user, role: 'member' },
  ]).id
  builderId = (await h.call(ada, 'POST', `/workspaces/${wsId}/agents`, { name: 'Builder', provider: 'dsh', access: { mode: 'workspace' } })).json.id
})
afterAll(async () => { await h.close() })
afterEach(() => { cleanup() })

async function mount(token: string) {
  const client = liveClient(h.base, token)
  const props = { useTeam: teamHook(client), client, t: makeTranslate(en) } as unknown as SettingsPageProps
  render(<SettingsPage {...props} />)
  await act(async () => { await client.start() })
  await screen.findByText('Live')
  return client
}

const roleOf = async (userId: string) =>
  ((await h.call(ada, 'GET', `/workspaces/${wsId}/members`)).json.items as { userId: string; role: string }[]).find(m => m.userId === userId)?.role

describe('settings helpers', () => {
  it('applies owner/admin role rules and formats timestamps', () => {
    expect(canSetRole('owner', 'owner', 'member')).toBe(true)
    expect(canSetRole('admin', 'owner', 'owner')).toBe(false)
    expect(canSetRole('admin', 'member', 'owner')).toBe(false)
    expect(canSetRole('admin', 'member', 'admin')).toBe(true)
    expect(canSetRole('member', 'member', 'admin')).toBe(false)
    expect(formatAt('2026-10-10T02:31:45.123Z')).toBe('2026-10-10 02:31 UTC')
    expect(formatAt('not a date')).toBe('not a date')
  })
})

describe('team settings page', () => {
  it('manages members, roles, and invitations as the owner', async () => {
    const client = await mount(ada)
    const panel = screen.getByRole('tabpanel', { name: 'Members' })
    await waitFor(() => { expect(within(panel).getAllByTestId('member-row')).toHaveLength(4) })
    expect(within(panel).getAllByTestId('member-row').map(r => r.children[0]?.textContent)).toEqual(['Ada (you)', 'Bob', 'Lee', 'Mia'])

    fireEvent.change(within(panel).getByRole('combobox', { name: 'Role of Mia' }), { target: { value: 'admin' } })
    await waitFor(async () => { expect(await roleOf(miaId)).toBe('admin') })
    await waitFor(() => { expect((within(panel).getByRole('combobox', { name: 'Role of Mia' }) as HTMLSelectElement).value).toBe('admin') })

    // The last owner cannot be demoted: the server refuses and the page says why.
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Role of Ada' }), { target: { value: 'member' } })
    expect((await within(panel).findByRole('alert')).textContent).toMatch(/owner/)

    const invite = within(panel).getByRole('form', { name: 'Invite a member' })
    fireEvent.change(within(invite).getByRole('textbox', { name: 'Email' }), { target: { value: 'zoe@example.com' } })
    fireEvent.change(within(invite).getByRole('combobox', { name: 'Role' }), { target: { value: 'admin' } })
    fireEvent.click(within(invite).getByRole('button', { name: 'Invite' }))
    const row = await within(panel).findByTestId('invitation-row')
    expect(row.textContent).toContain('zoe@example.com')
    expect(row.textContent).toContain('Admin')
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke' }))
    await within(panel).findByText('No pending invitations.')
    expect((await h.call(ada, 'GET', `/workspaces/${wsId}/invitations`)).json.items.filter((i: { revoked: boolean }) => !i.revoked)).toHaveLength(0)

    // Roles sort the table: Mia moved up next to Bob.
    expect(within(panel).getAllByTestId('member-row').map(r => r.children[0]?.textContent)).toEqual(['Ada (you)', 'Bob', 'Mia', 'Lee'])
    const mia = within(panel).getAllByTestId('member-row').find(r => r.children[0]?.textContent === 'Mia')
    if (mia === undefined) throw new Error('no Mia row')
    fireEvent.click(within(mia).getByRole('button', { name: 'Remove' }))
    fireEvent.click(within(within(mia).getByRole('alertdialog')).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => { expect(within(panel).getAllByTestId('member-row')).toHaveLength(3) })
    expect(await roleOf(miaId)).toBeUndefined()
    client.dispose()
  })

  it('shows members read-only to a plain member', async () => {
    const client = await mount(lee)
    const panel = screen.getByRole('tabpanel', { name: 'Members' })
    expect(within(panel).getByText('Only owners and admins can change these settings.')).toBeTruthy()
    expect((within(panel).getByRole('combobox', { name: 'Role of Bob' }) as HTMLSelectElement).disabled).toBe(true)
    expect(within(panel).queryByRole('form', { name: 'Invite a member' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: 'Remove' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Code integrations' }))
    expect(screen.queryByRole('form', { name: 'Connect a Git host' })).toBeNull()
    client.dispose()
  })

  it('connects a Git host, edits its settings, lists repositories, and disconnects', async () => {
    const client = await mount(ada)
    fireEvent.click(screen.getByRole('tab', { name: 'Code integrations' }))
    const panel = screen.getByRole('tabpanel', { name: 'Code integrations' })
    expect(within(panel).getByText('No Git host connected yet.')).toBeTruthy()
    const form = within(panel).getByRole('form', { name: 'Connect a Git host' })
    expect((within(form).getByRole('textbox', { name: 'API base URL' }) as HTMLInputElement).value).toBe('https://api.github.com')
    fireEvent.change(within(form).getByRole('combobox', { name: 'Provider' }), { target: { value: 'gitea' } })
    expect((within(form).getByRole('textbox', { name: 'API base URL' }) as HTMLInputElement).value).toBe('')
    fireEvent.change(within(form).getByRole('combobox', { name: 'Provider' }), { target: { value: 'github' } })
    fireEvent.change(within(form).getByLabelText(/Access token/), { target: { value: 'ghp_secret' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Connect' }))

    const once = await within(panel).findByRole('region', { name: /shown only once/ })
    const connectionId = client.state.getSnapshot().vcsConnections[0]?.id ?? ''
    expect(within(once).getByTestId('vcs-webhook-url').textContent).toBe(`https://team.example/api/team/hooks/vcs/${connectionId}`)
    expect(within(once).getByTestId('vcs-webhook-secret').textContent).toMatch(/^[0-9a-f-]{36}$/)
    fireEvent.click(within(once).getByRole('button', { name: 'Done' }))
    expect(within(panel).queryByTestId('vcs-webhook-secret')).toBeNull()

    const card = within(panel).getByTestId('vcs-connection')
    fireEvent.click(within(card).getByRole('checkbox', { name: 'Add Co-authored-by trailers for agents' }))
    fireEvent.change(within(card).getByRole('combobox', { name: /move the issue to/ }), { target: { value: '' } })
    await waitFor(async () => {
      const stored = (await h.call(ada, 'GET', `/workspaces/${wsId}/vcs/connections`)).json.items[0]
      expect(stored.settings).toMatchObject({ coAuthoredBy: true, statusOnAllMerged: null })
    })
    await waitFor(() => { expect((within(card).getByRole('checkbox', { name: /Co-authored-by/ }) as HTMLInputElement).checked).toBe(true) })

    fireEvent.click(within(card).getByRole('button', { name: 'Show webhook URL' }))
    expect((await within(card).findByTestId('vcs-webhook-url')).textContent).toBe(`https://team.example/api/team/hooks/vcs/${connectionId}`)

    // Rotation asks first, then shows the new secret once.
    fireEvent.click(within(card).getByRole('button', { name: 'Rotate webhook secret' }))
    const confirmRotate = within(card).getByRole('alertdialog', { name: /current secret stops working/ })
    fireEvent.click(within(confirmRotate).getByRole('button', { name: 'Cancel' }))
    expect(within(card).queryByRole('alertdialog')).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Rotate webhook secret' }))
    fireEvent.click(within(within(card).getByRole('alertdialog')).getByRole('button', { name: 'Confirm' }))
    const rotated = await within(card).findByRole('region', { name: /New webhook secret/ })
    expect(within(rotated).getByTestId('vcs-rotated-url').textContent).toBe(`https://team.example/api/team/hooks/vcs/${connectionId}`)
    expect(within(rotated).getByTestId('vcs-rotated-secret').textContent).toMatch(/^[0-9a-f-]{36}$/)
    expect(within(card).queryByRole('button', { name: 'Rotate webhook secret' })).toBeNull()
    fireEvent.click(within(rotated).getByRole('button', { name: 'Done' }))
    expect(within(card).queryByTestId('vcs-rotated-secret')).toBeNull()
    expect(within(card).getByRole('button', { name: 'Rotate webhook secret' })).toBeTruthy()

    fireEvent.click(within(card).getByRole('button', { name: 'Load repositories' }))
    await within(card).findByText('No repository seen from this host yet.')
    const issue = (await h.call(ada, 'POST', `/workspaces/${wsId}/issues`, { title: 'Wire CI' })).json
    await h.call(ada, 'POST', `/workspaces/${wsId}/issues/${issue.id}/pull-requests`, { url: 'https://github.com/acme/web/pull/7' })
    fireEvent.click(within(card).getByRole('button', { name: 'Load repositories' }))
    const repo = await within(card).findByTestId('vcs-repo')
    expect(within(repo).getByRole('link', { name: 'acme/web' }).getAttribute('href')).toBe('https://github.com/acme/web')
    expect(repo.textContent).toMatch(/^acme\/web1 pull requests, 1 openlast event \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/)

    fireEvent.click(within(card).getByRole('button', { name: 'Disconnect' }))
    fireEvent.click(within(within(card).getByRole('alertdialog')).getByRole('button', { name: 'Confirm' }))
    await within(panel).findByText('No Git host connected yet.')
    expect((await h.call(ada, 'GET', `/workspaces/${wsId}/vcs/connections`)).json.items).toHaveLength(0)
    client.dispose()
  })

  it('installs an IM bot, toggles it, binds accounts, redeems a code, and uninstalls', async () => {
    const client = await mount(ada)
    fireEvent.click(screen.getByRole('tab', { name: 'Channels' }))
    const panel = screen.getByRole('tabpanel', { name: 'Channels' })
    const form = within(panel).getByRole('form', { name: 'Install a bot' })
    fireEvent.change(within(form).getByRole('combobox', { name: 'Provider' }), { target: { value: 'lark' } })
    const install = within(form).getByRole('button', { name: 'Install' }) as HTMLButtonElement
    fireEvent.change(within(form).getByRole('textbox', { name: 'App ID' }), { target: { value: 'cli_1' } })
    expect(install.disabled).toBe(true)
    fireEvent.change(within(form).getByLabelText('App secret'), { target: { value: 'lark-secret' } })
    expect(install.disabled).toBe(false)
    fireEvent.click(install)

    const card = await within(panel).findByRole('listitem', { name: 'Lark / Feishu · Builder' })
    expect(within(card).getByText('appId=cli_1')).toBeTruthy()
    const stored = (await h.call(ada, 'GET', `/workspaces/${wsId}/channels`)).json.items[0]
    expect(stored.settings).toEqual({ appId: 'cli_1' })
    expect(Object.keys(stored.credentialRefs)).toEqual(['appSecret'])
    expect(JSON.stringify(stored)).not.toContain('lark-secret')

    fireEvent.click(within(card).getByRole('checkbox', { name: 'Enabled' }))
    await waitFor(async () => { expect((await h.call(ada, 'GET', `/workspaces/${wsId}/channels`)).json.items[0].enabled).toBe(false) })

    // Switch the bot to another agent.
    await h.call(ada, 'POST', `/workspaces/${wsId}/agents`, { name: 'Reviewer', provider: 'dsh', access: { mode: 'workspace' } })
    await act(async () => { await client.refresh() })
    const agentSelect = within(card).getByRole('combobox', { name: 'Answer as agent' }) as HTMLSelectElement
    const reviewerId = client.state.getSnapshot().agents.find(a => a.name === 'Reviewer')?.id ?? ''
    fireEvent.change(agentSelect, { target: { value: reviewerId } })
    expect((await within(panel).findByRole('status')).textContent).toMatch(/^Now answering as Reviewer\./)
    expect((await h.call(ada, 'GET', `/workspaces/${wsId}/channels`)).json.items[0].agentId).toBe(reviewerId)
    const switched = await within(panel).findByRole('listitem', { name: 'Lark / Feishu · Reviewer' })

    // The binding list starts empty, then shows each bound account with its member.
    const list = within(switched).getByRole('region', { name: 'Bound IM accounts' })
    await within(list).findByText('No IM account bound yet.')
    const bind = within(switched).getByRole('form', { name: 'Bind an IM account to a member' })
    fireEvent.change(within(bind).getByRole('textbox', { name: 'IM user id' }), { target: { value: 'ou_123' } })
    fireEvent.change(within(bind).getByRole('combobox', { name: 'Member' }), { target: { value: bobId } })
    fireEvent.click(within(bind).getByRole('button', { name: 'Bind' }))
    expect((await within(panel).findByRole('status')).textContent).toBe('Bound ou_123 to Bob.')
    const row = await within(list).findByRole('listitem', { name: 'ou_123' })
    expect(row.textContent).toMatch(/^ou_123 → Bobsince \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTCUnbind$/)
    fireEvent.change(within(bind).getByRole('textbox', { name: 'IM user id' }), { target: { value: 'ou_456' } })
    fireEvent.change(within(bind).getByRole('combobox', { name: 'Member' }), { target: { value: leeId } })
    fireEvent.click(within(bind).getByRole('button', { name: 'Bind' }))
    await waitFor(() => { expect(within(list).getAllByTestId('channel-binding').map(r => r.getAttribute('aria-label'))).toEqual(['ou_123', 'ou_456']) })
    fireEvent.click(within(within(list).getByRole('listitem', { name: 'ou_123' })).getByRole('button', { name: 'Unbind' }))
    await waitFor(() => { expect(within(panel).getByRole('status').textContent).toBe('Unbound ou_123.') })
    expect(within(list).getAllByTestId('channel-binding').map(r => r.getAttribute('aria-label'))).toEqual(['ou_456'])
    expect((await h.call(ada, 'GET', `/workspaces/${wsId}/channels/${stored.id}/bindings`)).json.items.map((b: { externalUserId: string }) => b.externalUserId))
      .toEqual(['ou_456'])

    const redeem = within(panel).getByRole('form', { name: 'Link your IM account' })
    fireEvent.change(within(redeem).getByRole('textbox', { name: 'Binding code' }), { target: { value: 'WXYZ-0000' } })
    fireEvent.click(within(redeem).getByRole('button', { name: 'Link account' }))
    expect((await within(panel).findByRole('alert')).textContent).toMatch(/binding code/)
    fireEvent.change(within(redeem).getByRole('textbox', { name: 'Binding code' }), { target: { value: 'ABCD-EFGH' } })
    fireEvent.click(within(redeem).getByRole('button', { name: 'Link account' }))
    await waitFor(() => { expect(within(panel).getByRole('status').textContent).toBe('Linked IM account ext_1.') })

    fireEvent.click(within(switched).getByRole('button', { name: 'Uninstall' }))
    fireEvent.click(within(within(switched).getByRole('alertdialog')).getByRole('button', { name: 'Confirm' }))
    await within(panel).findByText('No IM bot installed yet.')
    client.dispose()
  })

  it('shows a plain member only their own IM bindings, read-only agent, and own unbind', async () => {
    const bot = (await h.call(ada, 'POST', `/workspaces/${wsId}/channels`, {
      provider: 'telegram', agentId: builderId, secrets: { botToken: '1:x' },
    })).json
    await h.call(ada, 'POST', `/workspaces/${wsId}/channels/${bot.id}/bindings`, { externalUserId: 'tg_lee', userId: leeId })
    await h.call(ada, 'POST', `/workspaces/${wsId}/channels/${bot.id}/bindings`, { externalUserId: 'tg_bob', userId: bobId })
    const client = await mount(lee)
    fireEvent.click(screen.getByRole('tab', { name: 'Channels' }))
    const panel = screen.getByRole('tabpanel', { name: 'Channels' })
    const card = await within(panel).findByTestId('channel-installation')
    expect(within(card).queryByRole('combobox', { name: 'Answer as agent' })).toBeNull()
    expect(within(card).queryByRole('form', { name: 'Bind an IM account to a member' })).toBeNull()
    const list = within(card).getByRole('region', { name: 'Your linked IM accounts' })
    const row = await within(list).findByRole('listitem', { name: 'tg_lee' })
    expect(within(list).getAllByTestId('channel-binding')).toHaveLength(1)
    fireEvent.click(within(row).getByRole('button', { name: 'Unbind' }))
    await within(list).findByText('No IM account bound yet.')
    expect((await h.call(ada, 'GET', `/workspaces/${wsId}/channels/${bot.id}/bindings`)).json.items.map((b: { externalUserId: string }) => b.externalUserId))
      .toEqual(['tg_bob'])
    await h.call(ada, 'DELETE', `/workspaces/${wsId}/channels/${bot.id}`)
    client.dispose()
  })
})
