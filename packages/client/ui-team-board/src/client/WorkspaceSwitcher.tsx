/** Workspace switcher: the selected workspace scopes every team page. */
import type { BoardProps } from './props.ts'
import css from './Board.module.css'

export function WorkspaceSwitcher({ useTeam, client, t }: Pick<BoardProps, 'useTeam' | 'client' | 't'>) {
  const workspaces = useTeam(s => s.workspaces)
  const workspaceId = useTeam(s => s.workspaceId)
  return (
    <label className={css.switcher}>
      <span className={css.visuallyHidden}>{t('workspace.label')}</span>
      <select
        aria-label={t('workspace.label')}
        value={workspaceId ?? ''}
        onChange={(event) => { void client.selectWorkspace(event.target.value) }}
      >
        {workspaces.map(ws => <option key={ws.id} value={ws.id}>{ws.name}</option>)}
      </select>
    </label>
  )
}
