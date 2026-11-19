/**
 * Agent chat main panel: the viewer's chats, a new-chat form (agent + optional
 * project context), and the selected thread with its `/clear` boundary, the
 * live streamed reply of each pending run, and the composer.
 */
import { Fragment, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Button, MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ChatMessage, ChatSession } from '@deepseek-ai/dsh-client-ui-team-client/client'
import { parseComposer, pendingRunIds, streamedReply } from './format.ts'
import { message, type ChatProps, type T } from './props.ts'
import css from './Chat.module.css'

export type ChatPageProps = PropsRuntime<'main'> & ChatProps

const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

export function ChatPage(props: ChatPageProps) {
  const { useTeam, client, t } = props
  const status = useTeam(s => s.status)
  const error = useTeam(s => s.error)
  const live = useTeam(s => s.live)
  const chats = useTeam(s => s.chats)
  const agents = useTeam(s => s.agents)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const visible = useMemo(() => chats.filter(c => !c.archived && c.channelBinding === null), [chats])
  const selected = chats.find(c => c.id === selectedId)
  const labels = useMemo((): MarkdownLabels => ({
    code: {
      copyLabel: t('copy'), copiedLabel: t('copied'),
      toolbarLabels: { codeLabel: t('codeBlock.title'), wrapLabel: t('codeBlock.wrap'), unwrapLabel: t('codeBlock.unwrap') },
    },
    footnotes: t('markdown.footnotes'),
  }), [t])
  const titleOf = (chat: ChatSession) => (chat.title === ''
    ? t('untitled', { agent: agents.find(a => a.id === chat.agentId)?.name ?? t('agent.unknown') })
    : chat.title)

  if (status === 'error') {
    return (
      <div className={css.page}>
        <p role="alert" className={css.error}>{t('error')} {error}</p>
        <Button onClick={() => { void client.start() }}>{t('retry')}</Button>
      </div>
    )
  }

  return (
    <div className={css.page}>
      <header className={css.toolbar}>
        <h1 className={css.title}>{t('panel')}</h1>
        <span className={css.spacer} />
        <span className={css.muted} aria-live="polite">{live ? t('live') : t('offline')}</span>
        <Button variant="primary" size="sm" onClick={() => { setCreating(true) }}>{t('new')}</Button>
      </header>
      {status === 'loading' || status === 'idle' ? <p className={css.muted}>{t('loading')}</p> : null}
      <div className={css.body}>
        <nav className={css.list} aria-label={t('chats')}>
          {visible.length === 0 ? <p className={css.muted}>{t('empty')}</p> : null}
          <ul className={css.plain}>
            {visible.map(chat => (
              <li key={chat.id} className={css.item} data-testid="chat-row">
                <button type="button" className={css.itemButton} aria-current={chat.id === selectedId}
                  onClick={() => {
                    setSelectedId(chat.id)
                    setCreating(false)
                  }}>
                  <strong>{titleOf(chat)}</strong>
                  <span className={css.muted}>{agents.find(a => a.id === chat.agentId)?.name ?? t('agent.unknown')}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        {creating
          ? (
            <NewChatForm {...props} onDone={(chat) => {
              setCreating(false)
              if (chat !== null) setSelectedId(chat.id)
            }} />
          )
          : null}
        {!creating && selected !== undefined
          ? (
            <ChatThread key={selected.id} {...props} chat={selected} title={titleOf(selected)} labels={labels}
              onOpen={(chat) => { setSelectedId(chat.id) }} onArchived={() => { setSelectedId(null) }} />
          )
          : null}
        {!creating && selected === undefined ? <p className={css.muted}>{t('select')}</p> : null}
      </div>
    </div>
  )
}

function NewChatForm({ useTeam, client, t, onDone }: ChatProps & { readonly onDone: (chat: ChatSession | null) => void }) {
  const agents = useTeam(s => s.agents).filter(a => !a.archived)
  const projects = useTeam(s => s.projects).filter(p => p.status !== 'cancelled' && p.status !== 'completed')
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '')
  const [projectId, setProjectId] = useState('')
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (agentId === '' || busy) return
    setBusy(true)
    setError(null)
    const options = { projectId: projectId === '' ? null : projectId, ...(title.trim() === '' ? {} : { title: title.trim() }) }
    client.createChat(agentId, options).then(onDone).catch((err: unknown) => { setError(message(err)) }).finally(() => { setBusy(false) })
  }

  return (
    <form className={css.editor} onSubmit={submit} aria-label={t('new')}>
      {agents.length === 0 ? <p className={css.muted}>{t('new.noAgents')}</p> : null}
      <label>{t('new.agent')}
        <select value={agentId} required onChange={(e) => { setAgentId(e.target.value) }}>
          {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label>{t('new.project')}
        <select value={projectId} onChange={(e) => { setProjectId(e.target.value) }}>
          <option value="">{t('new.project.none')}</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label>{t('new.title')}<input value={title} onChange={(e) => { setTitle(e.target.value) }} /></label>
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      <div className={css.row}>
        <Button type="submit" variant="primary" size="sm" disabled={busy || agentId === ''}>{t('new.start')}</Button>
        <Button size="sm" onClick={() => { onDone(null) }}>{t('cancel')}</Button>
      </div>
    </form>
  )
}

interface ChatThreadProps extends ChatProps {
  readonly chat: ChatSession
  readonly title: string
  readonly labels: MarkdownLabels
  readonly onOpen: (chat: ChatSession) => void
  readonly onArchived: () => void
}

function ChatThread({ useTeam, client, t, chat, title, labels, onOpen, onArchived }: ChatThreadProps) {
  const messages = useTeam(s => s.chatMessages[chat.id])
  const agents = useTeam(s => s.agents)
  const projects = useTeam(s => s.projects)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const agentName = agents.find(a => a.id === chat.agentId)?.name ?? t('agent.unknown')
  // Active projects plus the chat's current one (it may have been completed or cancelled since).
  const projectChoices = projects.filter(p => (p.status !== 'cancelled' && p.status !== 'completed') || p.id === chat.projectId)

  useEffect(() => {
    client.loadChat(chat.id).catch((err: unknown) => { setError(message(err)) })
  }, [client, chat.id])

  // Follow the transcript of every run still owed a reply (reload, or a reply that is still streaming).
  const pending = useMemo(() => pendingRunIds(messages ?? []), [messages])
  useEffect(() => {
    for (const runId of pending) void client.watchRun(runId)
  }, [client, pending])

  const run = (work: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    work().catch((err: unknown) => { setError(message(err)) }).finally(() => { setBusy(false) })
  }

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    const command = parseComposer(draft)
    if (busy || (command.kind === 'message' && command.text === '')) return
    setDraft('')
    if (command.kind === 'clear') run(() => client.clearChat(chat.id))
    else if (command.kind === 'new') {
      run(async () => {
        const next = await client.createChat(chat.agentId, { projectId: chat.projectId })
        onOpen(next)
        if (command.text !== '') await client.sendChat(next.id, command.text)
      })
    } else run(() => client.sendChat(chat.id, command.text))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  const list = messages ?? []
  const boundary = chat.contextStartIndex
  return (
    <section className={css.thread} aria-label={title}>
      <div className={css.row}>
        <h2 className={css.title}>{title}</h2>
        <span className={css.badge}>{agentName}</span>
        <label className={`${css.row} ${css.muted}`}>{t('new.project')}
          <select value={chat.projectId ?? ''} disabled={busy}
            onChange={(e) => { const next = e.target.value; run(() => client.updateChat(chat.id, { projectId: next === '' ? null : next })) }}>
            <option value="">{t('new.project.none')}</option>
            {projectChoices.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <span className={css.spacer} />
        <Button size="sm" disabled={busy} onClick={() => { run(() => client.clearChat(chat.id)) }}>{t('clear')}</Button>
        <Button size="sm" disabled={busy} onClick={() => { run(async () => { await client.updateChat(chat.id, { archived: true }); onArchived() }) }}>
          {t('archive')}
        </Button>
      </div>
      {messages === undefined ? <p className={css.muted}>{t('loading')}</p> : null}
      {messages !== undefined && list.length === 0 && boundary === 0 ? <p className={css.muted}>{t('messages.empty')}</p> : null}
      <ol className={css.messages} aria-label={t('messages')}>
        {list.map(m => (
          <Fragment key={m.id}>
            {boundary > 0 && m.index === boundary ? <Boundary t={t} /> : null}
            <MessageRow message={m} t={t} agentName={agentName} labels={labels} />
            {m.author.kind !== 'agent' && m.runId !== null && pending.includes(m.runId)
              ? <PendingReply useTeam={useTeam} t={t} runId={m.runId} agentName={agentName} labels={labels} />
              : null}
          </Fragment>
        ))}
        {boundary > 0 && boundary >= list.length && messages !== undefined ? <Boundary t={t} /> : null}
      </ol>
      {error === null ? null : <p role="alert" className={css.error}>{error}</p>}
      <form className={css.composer} onSubmit={submit} aria-label={t('composer')}>
        <textarea rows={2} aria-label={t('composer')} placeholder={t('composer.placeholder')} value={draft}
          onChange={(e) => { setDraft(e.target.value) }} onKeyDown={onKeyDown} />
        <Button type="submit" variant="primary" size="sm" disabled={busy || draft.trim() === ''}>{t('send')}</Button>
      </form>
    </section>
  )
}

function Boundary({ t }: { readonly t: T }) {
  return <li className={css.boundary} role="separator" aria-label={t('clear.boundary')}>{t('clear.boundary')}</li>
}

function MessageRow({ message: m, t, agentName, labels }: { message: ChatMessage; t: T; agentName: string; labels: MarkdownLabels }) {
  const mine = m.author.kind !== 'agent'
  return (
    <li className={`${css.message} ${mine ? css.mine : css.agent}`} data-testid="chat-message" data-author={m.author.kind}>
      <div className={css.author}>{mine ? t('you') : agentName}</div>
      {mine ? m.text : <MarkdownText text={m.text} labels={labels} />}
    </li>
  )
}

interface PendingReplyProps extends Pick<ChatProps, 'useTeam' | 't'> {
  readonly runId: string
  readonly agentName: string
  readonly labels: MarkdownLabels
}

/** The reply a run is streaming before it lands as a chat message. */
function PendingReply({ useTeam, t, runId, agentName, labels }: PendingReplyProps) {
  const events = useTeam(s => s.runEvents[runId])
  const runStatus = useTeam(s => s.runs.find(r => r.id === runId)?.status)
  const reply = useMemo(() => streamedReply(events ?? []), [events])
  const done = runStatus !== undefined && TERMINAL.has(runStatus)
  return (
    <li className={`${css.message} ${css.agent}`} data-testid="pending-reply" aria-busy={!done} aria-live="polite">
      <div className={css.author}>{agentName}</div>
      {reply.tools.map(tool => (
        <div key={tool.callId} className={css.tool}>
          {tool.name} · {tool.ok === null ? t('tool.running') : tool.ok ? t('tool.ok') : t('tool.failed')}
        </div>
      ))}
      {reply.text === ''
        ? (
          <span className={css.muted}>
            {done ? t('reply.failed', { status: runStatus }) : t('reply.waiting', { status: runStatus ?? 'queued' })}
          </span>
        )
        : <MarkdownText text={reply.text} streaming={!done} labels={labels} />}
      {reply.error === null ? null : <p role="alert" className={css.error}>{t('reply.error', { message: reply.error })}</p>}
    </li>
  )
}
