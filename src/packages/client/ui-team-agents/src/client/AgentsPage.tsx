/** Agents main panel: agents (with editor), squads, skills, and runtimes of the selected workspace. */
import { useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { AgentDefinition, SquadMember } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { AgentEditor } from './AgentEditor.tsx'
import { message, type AgentsProps } from './props.ts'
import css from './Agents.module.css'

export type AgentsPageProps = PropsRuntime<'main'> & AgentsProps

type Tab = 'agents' | 'squads' | 'skills' | 'runtimes'
const toggled = (list: readonly string[], value: string): readonly string[] =>
  (list.includes(value) ? list.filter(v => v !== value) : [...list, value])
const ACTIVE = new Set(['queued', 'dispatched', 'waiting_local_directory', 'running'])

function AgentsTab({ useTeam, client, t }: Pick<AgentsProps, 'useTeam' | 'client' | 't'>) {
  const agents = useTeam(s => s.agents)
  const runs = useTeam(s => s.runs)
  const [editing, setEditing] = useState<AgentDefinition | 'new' | null>(null)
  return (
    <div className={css.split}>
      <div className={css.list}>
        <Button variant="primary" size="sm" onClick={() => { setEditing('new') }}>{t('new.agent')}</Button>
        {agents.length === 0 ? <p className={css.muted}>{t('empty')}</p> : null}
        <ul className={css.plain}>
          {agents.map((agent) => {
            const active = runs.filter(r => r.agentId === agent.id && ACTIVE.has(r.status)).length
            return (
              <li key={agent.id} className={css.item} data-testid="agent-row">
                <button type="button" className={css.itemButton} onClick={() => { setEditing(agent) }}
                  aria-current={editing !== 'new' && editing?.id === agent.id}>
                  <strong>{agent.name}</strong>
                  <span className={css.muted}>{agent.provider}{agent.model === null ? '' : ` · ${agent.model}`} · {t(`access.${agent.access.mode}`)}</span>
                  {active > 0 ? <span className={css.muted}>{t('agent.runs', { n: active })}</span> : null}
                  {agent.archived ? <span className={css.muted}>{t('archived')}</span> : null}
                </button>
                <Button size="sm" onClick={() => { void client.archiveAgent(agent.id, !agent.archived) }}>
                  {agent.archived ? t('unarchive') : t('archive')}
                </Button>
              </li>
            )
          })}
        </ul>
      </div>
      {editing === null
        ? null
        : <AgentEditor key={editing === 'new' ? 'new' : editing.id} agent={editing === 'new' ? null : editing}
          useTeam={useTeam} client={client} t={t}
          onDone={(saved) => { setEditing(saved) }} />}
    </div>
  )
}

function SquadsTab({ useTeam, client, t }: Pick<AgentsProps, 'useTeam' | 'client' | 't'>) {
  const squads = useTeam(s => s.squads)
  const agents = useTeam(s => s.agents)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [leader, setLeader] = useState('')
  const [memberIds, setMemberIds] = useState<readonly string[]>([])
  const [error, setError] = useState<string | null>(null)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const members: SquadMember[] = memberIds.map(agentId => ({ kind: 'agent', agentId: agentId as never, role: '' }))
    client.createSquad({ name, leaderAgentId: leader, members })
      .then(() => {
        setCreating(false)
        setName('')
        setMemberIds([])
      })
      .catch((err: unknown) => { setError(message(err)) })
  }
  const agentName = (id: string) => agents.find(a => a.id === id)?.name ?? id
  return (
    <div className={css.list}>
      <Button variant="primary" size="sm" onClick={() => { setCreating(!creating) }}>{t('new.squad')}</Button>
      {creating
        ? (
          <form className={css.editor} onSubmit={submit}>
            <label>{t('field.name')}<input value={name} required onChange={(e) => { setName(e.target.value) }} /></label>
            <label>{t('field.leader')}
              <select value={leader} required onChange={(e) => { setLeader(e.target.value) }}>
                <option value="" disabled>—</option>
                {agents.filter(a => !a.archived).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <fieldset>
              <legend>{t('field.members')}</legend>
              {agents.filter(a => !a.archived && a.id !== leader).map(a => (
                <label key={a.id} className={css.inline}>
                  <input type="checkbox" checked={memberIds.includes(a.id)}
                    onChange={() => { setMemberIds(toggled(memberIds, a.id)) }} /> {a.name}
                </label>
              ))}
            </fieldset>
            {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
            <div className={css.row}><Button type="submit" variant="primary" size="sm">{t('create')}</Button></div>
          </form>
        )
        : null}
      {squads.length === 0 ? <p className={css.muted}>{t('empty')}</p> : null}
      <ul className={css.plain}>
        {squads.map(squad => (
          <li key={squad.id} className={css.item}>
            <strong>{squad.name}</strong>
            <span className={css.muted}>
              {t('field.leader')}: {agentName(squad.leaderAgentId)} · {squad.members.map(m => (m.kind === 'agent' ? agentName(m.agentId) : m.userId)).join(', ')}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function SkillsTab({ useTeam, client, t }: Pick<AgentsProps, 'useTeam' | 'client' | 't'>) {
  const skills = useTeam(s => s.skills)
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    client.importSkill(url).then(() => { setUrl('') }).catch((err: unknown) => { setError(message(err)) })
  }
  return (
    <div className={css.list}>
      <form className={css.row} onSubmit={submit}>
        <input className={css.grow} type="url" required aria-label={t('skill.url')} placeholder={t('skill.url')} value={url}
          onChange={(e) => { setUrl(e.target.value) }} />
        <Button type="submit" size="sm" variant="primary">{t('skill.import')}</Button>
      </form>
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      {skills.length === 0 ? <p className={css.muted}>{t('empty')}</p> : null}
      <ul className={css.plain}>
        {skills.map(skill => (
          <li key={skill.id} className={css.item}>
            <strong>{skill.name}</strong>
            <span className={css.muted}>{skill.description} · {skill.source.kind}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function RuntimesTab({ useTeam, client, t }: Pick<AgentsProps, 'useTeam' | 'client' | 't'>) {
  const runtimes = useTeam(s => s.runtimes)
  return (
    <div className={css.list}>
      {runtimes.length === 0 ? <p className={css.muted}>{t('empty')}</p> : null}
      <ul className={css.plain}>
        {runtimes.map(runtime => (
          <li key={runtime.id} className={css.item} data-availability={runtime.availability}>
            <strong>{runtime.machineLabel}</strong>
            <span className={css.muted}>
              {runtime.provider}{runtime.cliVersion === null ? '' : ` ${runtime.cliVersion}`} · {runtime.availability}
              {' · '}{t('runtime.models', { n: runtime.models.length })}
              {runtime.lastHeartbeatAt === null ? '' : ` · ${t('runtime.heartbeat', { at: new Date(runtime.lastHeartbeatAt).toLocaleString() })}`}
            </span>
            <label className={css.inline}>{t('runtime.visibility')}
              <select value={runtime.visibility}
                onChange={(e) => { void client.setRuntimeVisibility(runtime.id, e.target.value === 'public' ? 'public' : 'private') }}>
                <option value="private">{t('runtime.private')}</option>
                <option value="public">{t('runtime.public')}</option>
              </select>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function AgentsPage(props: AgentsPageProps) {
  const { useTeam, client, t } = props
  const status = useTeam(s => s.status)
  const [tab, setTab] = useState<Tab>('agents')
  const shared = { useTeam, client, t }
  return (
    <div className={css.page}>
      <header className={css.row}>
        <h1 className={css.title}>{t('panel')}</h1>
        <div role="tablist" aria-label={t('tabs.label')} className={css.tabs}>
          {(['agents', 'squads', 'skills', 'runtimes'] as const).map(id => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { setTab(id) }}>{t(`tab.${id}`)}</button>
          ))}
        </div>
      </header>
      {status === 'loading' || status === 'idle' ? <p className={css.muted}>{t('loading')}</p> : null}
      <div role="tabpanel" className={css.body}>
        {tab === 'agents' ? <AgentsTab {...shared} /> : null}
        {tab === 'squads' ? <SquadsTab {...shared} /> : null}
        {tab === 'skills' ? <SkillsTab {...shared} /> : null}
        {tab === 'runtimes' ? <RuntimesTab {...shared} /> : null}
      </div>
    </div>
  )
}
