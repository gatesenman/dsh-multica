/** `<select>` over agents, squads, and members of the workspace. */
import type { Assignee, TeamSnapshot } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { assigneeValue, parseAssigneeValue, type T } from './format.ts'

export interface AssigneeSelectProps {
  readonly dir: Pick<TeamSnapshot, 'agents' | 'squads' | 'members'>
  readonly value: Assignee | null
  readonly onChange: (assignee: Assignee | null) => void
  readonly label: string
  readonly t: T
}

export function AssigneeSelect({ dir, value, onChange, label, t }: AssigneeSelectProps) {
  return (
    <select aria-label={label} value={assigneeValue(value)} onChange={(event) => { onChange(parseAssigneeValue(event.target.value)) }}>
      <option value="">{t('assignee.none')}</option>
      <optgroup label={t('assignee.agents')}>
        {dir.agents.filter(a => !a.archived).map(a => <option key={a.id} value={`agent:${a.id}`}>{a.name}</option>)}
      </optgroup>
      <optgroup label={t('assignee.squads')}>
        {dir.squads.filter(s => !s.archived).map(s => <option key={s.id} value={`squad:${s.id}`}>{s.name}</option>)}
      </optgroup>
      <optgroup label={t('assignee.members')}>
        {dir.members.map(m => <option key={m.userId} value={`member:${m.userId}`}>{m.user?.displayName ?? m.userId}</option>)}
      </optgroup>
    </select>
  )
}
