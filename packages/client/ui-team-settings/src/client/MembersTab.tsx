/** Members and roles: role changes and removal (owner/admin), invitations with revoke. */
import { useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkspaceRole } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { canSetRole, ROLES } from './format.ts'
import { message, type SettingsProps } from './props.ts'
import css from './Settings.module.css'

export interface TabProps extends SettingsProps {
  readonly myRole: WorkspaceRole | undefined
}

export function MembersTab({ useTeam, client, t, myRole }: TabProps) {
  const members = useTeam(s => s.members)
  const me = useTeam(s => s.me)
  const invitations = useTeam(s => s.invitations)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'admin' | 'member'>('member')
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const manage = myRole === 'owner' || myRole === 'admin'
  const pending = invitations.filter(i => !i.revoked && i.acceptedAt === null)
  const sorted = members.toSorted((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role)
    || (a.user?.displayName ?? a.userId).localeCompare(b.user?.displayName ?? b.userId))

  const act = (work: () => Promise<unknown>) => {
    setError(null)
    work().catch((err: unknown) => { setError(message(err)) })
  }
  const invite = (event: FormEvent) => {
    event.preventDefault()
    if (email.trim() === '') return
    act(async () => {
      await client.inviteMember(email.trim(), role)
      setEmail('')
    })
  }

  return (
    <div className={css.panel} role="tabpanel" aria-label={t('tab.members')}>
      {manage ? null : <p className={css.muted}>{t('adminOnly')}</p>}
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      <section className={css.card} aria-label={t('members')}>
        <h2>{t('members')}</h2>
        <table className={css.table}>
          <thead><tr><th>{t('members.name')}</th><th>{t('members.email')}</th><th>{t('members.role')}</th><th /></tr></thead>
          <tbody>
            {sorted.map((member) => {
              const name = member.user?.displayName ?? member.userId
              const self = member.userId === me?.userId
              return (
                <tr key={member.userId} data-testid="member-row">
                  <td>{name}{self ? <> <span className={css.muted}>{t('members.you')}</span></> : null}</td>
                  <td>{member.user?.email ?? ''}</td>
                  <td>
                    <select aria-label={t('members.roleOf', { name })} value={member.role}
                      disabled={!manage || !canSetRole(myRole, member.role, member.role)}
                      onChange={(e) => { act(() => client.setMemberRole(member.userId, e.target.value as WorkspaceRole)) }}>
                      {ROLES.map(r => <option key={r} value={r} disabled={!canSetRole(myRole, member.role, r)}>{t(`role.${r}`)}</option>)}
                    </select>
                  </td>
                  <td>
                    {!manage || self || !canSetRole(myRole, member.role, member.role)
                      ? null
                      : confirmRemove === member.userId
                        ? (
                          <span className={css.row} role="alertdialog" aria-label={t('members.remove.confirm', { name })}>
                            {t('members.remove.confirm', { name })}
                            <Button size="sm" variant="primary" onClick={() => {
                              setConfirmRemove(null)
                              act(() => client.removeMember(member.userId))
                            }}>{t('confirm')}</Button>
                            <Button size="sm" onClick={() => { setConfirmRemove(null) }}>{t('cancel')}</Button>
                          </span>
                        )
                        : <Button size="sm" onClick={() => { setConfirmRemove(member.userId) }}>{t('members.remove')}</Button>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>
      {manage
        ? (
          <>
            <form className={`${css.card} ${css.row}`} onSubmit={invite} aria-label={t('invite')}>
              <h2>{t('invite')}</h2>
              <label className={css.row}>{t('invite.email')}
                <input type="email" required value={email} onChange={(e) => { setEmail(e.target.value) }} />
              </label>
              <label className={css.row}>{t('invite.role')}
                <select value={role} onChange={(e) => { setRole(e.target.value as 'admin' | 'member') }}>
                  <option value="member">{t('role.member')}</option>
                  <option value="admin">{t('role.admin')}</option>
                </select>
              </label>
              <Button type="submit" size="sm" variant="primary" disabled={email.trim() === ''}>{t('invite.send')}</Button>
            </form>
            <section className={css.card} aria-label={t('invitations')}>
              <h2>{t('invitations')}</h2>
              {pending.length === 0 ? <p className={css.muted}>{t('invitations.empty')}</p> : null}
              <ul className={css.plain}>
                {pending.map(invitation => (
                  <li key={invitation.id} className={css.row} data-testid="invitation-row">
                    <strong>{invitation.email}</strong>
                    <span className={css.badge}>{t(`role.${invitation.role}`)}</span>
                    <span className={css.muted}>{t('invitations.expires', { date: invitation.expiresAt.slice(0, 10) })}</span>
                    <Button size="sm" onClick={() => { act(() => client.revokeInvitation(invitation.id)) }}>{t('invitations.revoke')}</Button>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )
        : null}
    </div>
  )
}
