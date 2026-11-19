/** Create or edit one agent: identity, runtime + model picker, thinking level, Access, concurrency, and skills. */
import { useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentDefinition } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { message, type AgentsProps } from './props.ts'
import css from './Agents.module.css'

export const PROVIDERS = [
  'dsh', 'claude-code', 'codex', 'cursor-agent', 'copilot', 'gemini', 'opencode', 'kimi', 'qwen', 'grok', 'acp',
] as const satisfies readonly AgentDefinition['provider'][]
const THINKING = ['off', 'low', 'medium', 'high', 'max'] as const

type AccessMode = AgentDefinition['access']['mode']

export interface AgentEditorProps extends Pick<AgentsProps, 'useTeam' | 'client' | 't'> {
  /** `null` creates a new agent. */
  readonly agent: AgentDefinition | null
  readonly onDone: (agent: AgentDefinition | null) => void
}

export function AgentEditor({ agent, onDone, useTeam, client, t }: AgentEditorProps) {
  const runtimes = useTeam(s => s.runtimes)
  const members = useTeam(s => s.members)
  const skills = useTeam(s => s.skills)
  const [name, setName] = useState(agent?.name ?? '')
  const [description, setDescription] = useState(agent?.description ?? '')
  const [instructions, setInstructions] = useState(agent?.instructions ?? '')
  const [provider, setProvider] = useState<AgentDefinition['provider']>(agent?.provider ?? 'dsh')
  const [runtimeId, setRuntimeId] = useState<string>(agent?.runtimeId ?? '')
  const [model, setModel] = useState(agent?.model ?? '')
  const [thinking, setThinking] = useState<string>(agent?.thinkingLevel ?? '')
  const [accessMode, setAccessMode] = useState<AccessMode>(agent?.access.mode ?? 'owner-only')
  const [accessUsers, setAccessUsers] = useState<readonly string[]>(agent?.access.mode === 'members' ? agent.access.userIds : [])
  const [maxRuns, setMaxRuns] = useState(agent?.maxConcurrentRuns ?? 6)
  const [skillIds, setSkillIds] = useState<readonly string[]>(agent?.skillIds ?? [])
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const eligible = runtimes.filter(r => r.provider === provider)
  const runtime = runtimes.find(r => r.id === runtimeId)
  // The model picker offers what the bound runtime reports, else every model of the provider's runtimes.
  const models = [...new Set((runtime === undefined ? eligible : [runtime]).flatMap(r => r.models))].toSorted()

  const toggle = (list: readonly string[], value: string): readonly string[] =>
    (list.includes(value) ? list.filter(v => v !== value) : [...list, value])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (busy || name.trim() === '') return
    setBusy(true)
    setStatus(null)
    const body = {
      name: name.trim(),
      description,
      instructions,
      provider,
      runtimeId: runtimeId === '' ? null : runtimeId,
      model: model.trim() === '' ? null : model.trim(),
      thinkingLevel: thinking === '' ? null : thinking,
      access: accessMode === 'members' ? { mode: accessMode, userIds: accessUsers } : { mode: accessMode },
      maxConcurrentRuns: maxRuns,
      skillIds,
    }
    const done = agent === null ? client.createAgent(body) : client.updateAgent(agent.id, body)
    done
      .then((saved) => {
        setStatus(t('saved'))
        onDone(saved)
      })
      .catch((err: unknown) => { setStatus(message(err)) })
      .finally(() => { setBusy(false) })
  }

  return (
    <form className={css.editor} onSubmit={submit} aria-label={agent?.name ?? t('new.agent')}>
      <label>{t('field.name')}<input value={name} onChange={(e) => { setName(e.target.value) }} required maxLength={64} /></label>
      <label>{t('field.description')}<input value={description} onChange={(e) => { setDescription(e.target.value) }} /></label>
      <label>{t('field.instructions')}
        <textarea rows={6} value={instructions} onChange={(e) => { setInstructions(e.target.value) }} />
      </label>
      <div className={css.grid}>
        <label>{t('field.provider')}
          <select value={provider} onChange={(e) => {
            setProvider(e.target.value as AgentDefinition['provider'])
            setRuntimeId('')
          }}>
            {PROVIDERS.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label>{t('field.runtime')}
          <select value={runtimeId} onChange={(e) => { setRuntimeId(e.target.value) }}>
            <option value="">{t('field.runtime.any')}</option>
            {eligible.map(r => <option key={r.id} value={r.id}>{r.machineLabel} ({r.availability})</option>)}
          </select>
        </label>
        <label>{t('field.model')}
          <input list="team-agent-models" value={model} placeholder={t('field.model.default')} onChange={(e) => { setModel(e.target.value) }} />
          <datalist id="team-agent-models">{models.map(m => <option key={m} value={m} />)}</datalist>
        </label>
        <label>{t('field.thinking')}
          <select value={thinking} onChange={(e) => { setThinking(e.target.value) }}>
            <option value="">{t('field.thinking.default')}</option>
            {THINKING.map(l => <option key={l} value={l}>{l}</option>)}
          </select>
        </label>
        <label>{t('field.maxConcurrent')}
          <input type="number" min={1} max={64} value={maxRuns} onChange={(e) => { setMaxRuns(Number(e.target.value)) }} />
        </label>
      </div>
      <fieldset>
        <legend>{t('field.access')}</legend>
        {(['owner-only', 'workspace', 'members'] as const).map(mode => (
          <label key={mode} className={css.inline}>
            <input type="radio" name="access" checked={accessMode === mode} onChange={() => { setAccessMode(mode) }} /> {t(`access.${mode}`)}
          </label>
        ))}
        {accessMode === 'members'
          ? (
            <div className={css.checks}>
              {members.map(m => (
                <label key={m.userId} className={css.inline}>
                  <input type="checkbox" checked={accessUsers.includes(m.userId)}
                    onChange={() => { setAccessUsers(toggle(accessUsers, m.userId)) }} /> {m.user?.displayName ?? m.userId}
                </label>
              ))}
            </div>
          )
          : null}
      </fieldset>
      {skills.length === 0
        ? null
        : (
          <fieldset>
            <legend>{t('field.skills')}</legend>
            <div className={css.checks}>
              {skills.map(s => (
                <label key={s.id} className={css.inline}>
                  <input type="checkbox" checked={skillIds.includes(s.id)} onChange={() => { setSkillIds(toggle(skillIds, s.id)) }} /> {s.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      {status === null ? null : <p role="status">{status}</p>}
      <div className={css.row}>
        <Button type="submit" variant="primary" size="sm" disabled={busy}>{agent === null ? t('create') : t('save')}</Button>
        <Button size="sm" onClick={() => { onDone(null) }}>{t('cancel')}</Button>
      </div>
    </form>
  )
}
