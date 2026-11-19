/**
 * Comment composer: `@` opens a mention picker that inserts canonical mention
 * links, and a debounced server preview lists the agents the draft would wake
 * (with the reason a trigger is blocked) before it is posted.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TriggerPreview } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { agentName, mentionCandidates, mentionQueryAt, type MentionCandidate } from './format.ts'
import type { BoardProps } from './props.ts'
import css from './Board.module.css'

export interface ComposerProps extends Pick<BoardProps, 'useTeam' | 'client' | 't'> {
  readonly issueId: string
}

export function Composer({ useTeam, client, t, issueId }: ComposerProps) {
  const agents = useTeam(s => s.agents)
  const squads = useTeam(s => s.squads)
  const members = useTeam(s => s.members)
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [highlight, setHighlight] = useState(0)
  const [preview, setPreview] = useState<readonly TriggerPreview[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)

  const query = mentionQueryAt(text, caret)
  const candidates = query === null ? [] : mentionCandidates({ agents, squads, members }, query.query)

  useEffect(() => {
    if (text.trim() === '') {
      setPreview(null)
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      client.previewComment(issueId, text)
        .then((triggers) => { if (!stale) setPreview(triggers) })
        .catch(() => { if (!stale) setPreview(null) })
    }, 300)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [client, issueId, text])

  const pick = (candidate: MentionCandidate) => {
    if (query === null) return
    const next = `${text.slice(0, query.start)}${candidate.insert} ${text.slice(caret)}`
    const at = query.start + candidate.insert.length + 1
    setText(next)
    setCaret(at)
    setHighlight(0)
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(at, at)
    })
  }

  const send = () => {
    if (text.trim() === '' || busy) return
    setBusy(true)
    setError(null)
    client.addComment(issueId, text)
      .then(() => {
        setText('')
        setPreview(null)
      })
      .catch((err: unknown) => { setError(err instanceof Error ? err.message : String(err)) })
      .finally(() => { setBusy(false) })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (candidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlight(h => (h + 1) % candidates.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlight(h => (h - 1 + candidates.length) % candidates.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const candidate = candidates[Math.min(highlight, candidates.length - 1)]
        if (candidate !== undefined) pick(candidate)
        return
      }
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      send()
    }
  }

  return (
    <div className={css.composer}>
      <textarea
        ref={area}
        rows={3}
        aria-label={t('composer.placeholder')}
        placeholder={t('composer.placeholder')}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setCaret(e.target.selectionStart)
        }}
        onSelect={(e) => { setCaret(e.currentTarget.selectionStart) }}
        onKeyDown={onKeyDown}
      />
      {candidates.length === 0 ? null : (
        <ul className={css.mentions} role="listbox" aria-label="mentions">
          {candidates.map((c, i) => (
            <li key={`${c.kind}:${c.insert}`} role="option" aria-selected={i === highlight}>
              <button type="button" onMouseDown={(e) => { e.preventDefault() }} onClick={() => { pick(c) }}>
                <span className={css.mentionKind}>{c.kind}</span> {c.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      {preview === null ? null : (
        <p className={css.preview} data-testid="trigger-preview">
          {preview.length === 0
            ? t('composer.noTrigger')
            : (
              <>
                {t('composer.wakes')}{' '}
                {preview.map(p => (
                  <span key={p.agentId} className={p.blockedReason === null ? css.wake : css.blocked}>
                    {agentName({ agents, squads, members }, p.agentId)}
                    {p.blockedReason === null ? '' : ` (${t('composer.blocked', { reason: p.blockedReason })})`}
                  </span>
                ))}
              </>
            )}
        </p>
      )}
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      <div className={css.row}>
        <Button variant="primary" size="sm" disabled={busy || text.trim() === ''} onClick={send}>{t('composer.send')}</Button>
      </div>
    </div>
  )
}
