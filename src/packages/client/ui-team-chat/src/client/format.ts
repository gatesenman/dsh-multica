/** Pure helpers of the chat page: composer commands and the streamed reply of a run. */
import type { ChatMessage, RunEvent } from '@deepseek-ai/dsh-client-ui-team-client/client'

/** Composer input: `/clear` starts a context boundary, `/new [text]` opens a fresh chat, anything else is a message. */
export type ComposerCommand =
  | { readonly kind: 'clear' }
  | { readonly kind: 'new'; readonly text: string }
  | { readonly kind: 'message'; readonly text: string }

export function parseComposer(input: string): ComposerCommand {
  const m = /^\s*\/(clear|new)(?:\s+([\s\S]*))?$/.exec(input)
  if (m === null) return { kind: 'message', text: input.trim() }
  return m[1] === 'clear' ? { kind: 'clear' } : { kind: 'new', text: (m[2] ?? '').trim() }
}

/** What a run has streamed so far: concatenated assistant text, tool calls, and the last error. */
export interface StreamedReply {
  readonly text: string
  readonly tools: readonly { readonly callId: string; readonly name: string; readonly ok: boolean | null }[]
  readonly error: string | null
}

export function streamedReply(events: readonly RunEvent[]): StreamedReply {
  let text = ''
  let error: string | null = null
  const tools = new Map<string, { callId: string; name: string; ok: boolean | null }>()
  for (const event of events) {
    if (event.type === 'assistant-text') text += event.text
    else if (event.type === 'error') error = event.message
    else if (event.type === 'tool-call') tools.set(event.callId, { callId: event.callId, name: event.name, ok: null })
    else if (event.type === 'tool-result') {
      const call = tools.get(event.callId)
      if (call !== undefined) call.ok = event.ok
    }
  }
  return { text, tools: [...tools.values()], error }
}

/** Run ids of messages whose reply has not landed as a chat message yet. */
export function pendingRunIds(messages: readonly ChatMessage[]): string[] {
  const answered = new Set(messages.filter(m => m.author.kind === 'agent').map(m => m.runId))
  return messages.filter(m => m.author.kind !== 'agent' && m.runId !== null && !answered.has(m.runId)).map(m => m.runId ?? '')
}
